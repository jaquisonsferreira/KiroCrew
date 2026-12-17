from __future__ import annotations

import asyncio
import math
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from kiro_crew import webhooks
from kiro_crew.acp.types_stop import classify_stop_reason
from kiro_crew.event_flows import Invalid
from kiro_crew.flow_routing import numeric
from kiro_crew.providers.base import (
    EVENT_PERMISSION_REQUEST,
    EVENT_SUBAGENT_ACTIVITY,
    EVENT_TOOL_CALL,
    EVENT_TOOL_CALL_UPDATE,
    EVENT_TOOL_RESULT,
)

if TYPE_CHECKING:
    from kiro_crew.flow_routing import Candidate

_EFFECT_EVENTS = frozenset(
    {
        EVENT_PERMISSION_REQUEST,
        EVENT_TOOL_CALL,
        EVENT_TOOL_CALL_UPDATE,
        EVENT_TOOL_RESULT,
        EVENT_SUBAGENT_ACTIVITY,
    }
)
_MAX_RESET_DELAY = 31 * 86400


@dataclass
class Attempt:
    session: str
    dispatched: bool = False
    incomplete: bool = False
    capped: bool = False
    usage_limit: bool = False
    reset_at: float | None = None
    policy: dict = field(default_factory=dict)
    instruction: str = ""
    text_size: int = 0
    tried: list[str] = field(default_factory=list)
    metrics: dict = field(default_factory=dict)
    candidate: Candidate | None = None
    unavailable: bool = False
    start: float = field(default_factory=time.monotonic)


_current: ContextVar[Attempt | None] = ContextVar("flow_attempt", default=None)


@contextmanager
def track(session: str, context: Attempt | None = None) -> Iterator[Attempt]:
    current = _current.get()
    if current is not None and current.session == session:
        yield current
        return
    attempt = context or Attempt(session)
    token = _current.set(attempt)
    try:
        yield attempt
    finally:
        _current.reset(token)


def observe(session: str, kind: str) -> None:
    attempt = _current.get()
    if attempt and session == attempt.session and kind in _EFFECT_EVENTS:
        attempt.dispatched = True
        attempt.metrics["dispatched"] = True


def assess_completion(session: str, event: object | None) -> tuple[bool, object | None]:
    attempt = _current.get()
    if not attempt or attempt.session != session:
        return True, event
    if getattr(event, "synthetic_completion", False) is True:
        event = None
    if event is not None:
        reason = classify_stop_reason(getattr(event, "stop_reason", None))
        if reason.is_success:
            return True, event
        attempt.capped = reason.kept
    attempt.incomplete = True
    return False, event


def stream_outcome(session: str, output: str) -> str:
    attempt = _current.get()
    if not attempt or attempt.session != session or not attempt.incomplete:
        return webhooks.OUTCOME_COMPLETED
    if attempt.capped and output.strip():
        return webhooks.OUTCOME_DEGRADED
    return webhooks.OUTCOME_ERROR


def first_visible(session: str, text: str) -> None:
    attempt = _current.get()
    if (
        attempt
        and attempt.session == session
        and "firstVisibleMs" not in attempt.metrics
        and text.strip()
    ):
        attempt.metrics["firstVisibleMs"] = round((time.monotonic() - attempt.start) * 1000)


async def claim_settings(session: str) -> dict:
    attempt = _current.get()
    if not attempt or session != attempt.session or not attempt.policy:
        return {}
    from kiro_crew import flow_routing

    try:
        attempt.candidate = await flow_routing.select(
            session,
            attempt.policy,
            attempt.instruction,
            attempt.text_size,
            attempt.tried,
            attempt.metrics,
        )
    except flow_routing.RouteUnavailable:
        attempt.unavailable = True
        raise
    return flow_routing.claim_args(attempt.metrics["backend"], attempt.candidate)


async def apply_tier(session: str, client: object) -> None:
    attempt = _current.get()
    if not attempt or session != attempt.session or not attempt.metrics.get("tier"):
        return
    if attempt.candidate and attempt.candidate.model:
        return
    from kiro_crew.dashboard.handlers.usage import read_turn_model
    from kiro_crew.decisions.points import model_route
    from kiro_crew.llm_helpers import provider_advertised_ids, resolve_substitute_set_model

    offered = provider_advertised_ids(client)
    switch = resolve_substitute_set_model(client)
    if not offered or switch is None:
        return
    baseline = read_turn_model(client)
    mapping, _ = model_route.effective_tier_models(
        await asyncio.to_thread(model_route.tier_models),
        advertised=offered,
        baseline_model=baseline,
        derive=True,
        rate_of=model_route.rate_lookup(client),
    )
    chosen = model_route.resolve_model(attempt.metrics["tier"], mapping, offered)
    if chosen and chosen != baseline:
        window = model_route.known_window(chosen)
        if window and window <= attempt.text_size:
            return
        await switch(chosen)
        attempt.metrics["model"] = chosen


def capture_usage(session: str, event: object, model: str) -> None:
    attempt = _current.get()
    if not attempt or session != attempt.session:
        return
    usage = getattr(event, "usage", None) or event
    metrics = attempt.metrics
    if model and model != "auto":
        metrics["model"] = model[:180]
    for attr, key in (
        ("input_tokens", "input"),
        ("output_tokens", "output"),
        ("cache_read_tokens", "cacheRead"),
        ("cache_creation_tokens", "cacheWrite"),
    ):
        count = getattr(usage, attr, None)
        if type(count) is int and 0 <= count < 2**53:
            metrics[key] = count
    credits = getattr(usage, "credits", None)
    if numeric(credits) and math.isfinite(credits) and credits > 0:
        metrics["credits"] = credits
    cost = getattr(usage, "cost_usd", None)
    if numeric(cost) and math.isfinite(cost) and cost > 0:
        metrics.update(costUsd=cost, costSource="provider")
    elif attempt.candidate and (metrics.get("input") or metrics.get("output")):
        estimate = attempt.candidate.estimate(metrics.get("input", 0), metrics.get("output", 0))
        if estimate is not None:
            metrics.update(costUsd=estimate, costSource="catalog")


def capture_failure(session: str, error: Exception) -> None:
    attempt = _current.get()
    if (
        not attempt
        or attempt.session != session
        or getattr(error, "usage_limit", False) is not True
    ):
        return
    attempt.usage_limit = True
    reset = getattr(error, "usage_limit_reset_at", None)
    if numeric(reset) and 0 < reset < 253402300800 and math.isfinite(reset):
        attempt.reset_at = float(reset)


class TurnFailure(Invalid):
    def __init__(self, outcome: str, output: str, attempt: Attempt):
        self.reason = outcome
        if attempt.unavailable:
            self.reason = "route_unavailable"
        elif attempt.usage_limit:
            self.reason = "usage_limit"
        elif attempt.incomplete and outcome != webhooks.OUTCOME_DEGRADED:
            self.reason = "incomplete"
        self.next_account = attempt.usage_limit and attempt.metrics.get("hasNext") is True
        self.account_id = attempt.metrics.get("accountId", "")
        self.partial = output if outcome == webhooks.OUTCOME_DEGRADED else ""
        self.uncertain = (
            attempt.incomplete
            or attempt.dispatched
            or outcome
            in (
                webhooks.OUTCOME_DEGRADED,
                webhooks.OUTCOME_TIMEOUT,
            )
        )
        self.reset_at = attempt.reset_at
        super().__init__(self.reason)

    def retry_at(self, now: float, delay: int) -> float | None:
        if self.uncertain or self.reason == "route_unavailable":
            return None
        if self.next_account:
            return now + delay
        if self.reason == "usage_limit":
            if self.reset_at is None or not now < self.reset_at <= now + _MAX_RESET_DELAY:
                return None
            from kiro_crew.dashboard.limit_continue import RESUME_MARGIN_SECS

            return self.reset_at + RESUME_MARGIN_SECS
        return now + delay
