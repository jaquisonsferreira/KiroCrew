from __future__ import annotations

import asyncio
import hashlib
import math
import re
from dataclasses import dataclass, replace
from decimal import Decimal
from pathlib import Path
from typing import TypeGuard

from kiro_crew.acp_backends import ACP_BACKEND_OPENCODE
from kiro_crew.event_flows import Invalid

PROFILES = ("economy", "balanced", "quality", "subscriptions", "emergency", "custom")


class RouteUnavailable(Invalid):
    pass


def validate_policy(policy: object) -> None:
    if not isinstance(policy, dict) or set(policy) - {"profile", "accounts", "balances"}:
        raise Invalid
    if policy.get("profile") not in PROFILES or type(policy.get("balances", False)) is not bool:
        raise Invalid
    if policy["profile"] == "custom":
        ids = policy.get("accounts")
        if (
            not isinstance(ids, list)
            or not 1 <= len(ids) <= 20
            or not all(
                isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", value)
                for value in ids
            )
            or len(ids) != len(set(ids))
        ):
            raise Invalid
    elif "accounts" in policy:
        raise Invalid


def validate_settings(flow: dict) -> None:
    if "routing" in flow:
        validate_policy(flow["routing"])
    routes = flow.get("botRoutes", {})
    bots = {step["bot"] for step in flow["steps"] if "bot" in step}
    if not isinstance(routes, dict) or set(routes) - bots:
        raise Invalid
    for policy in routes.values():
        validate_policy(policy)
    if "budget" not in flow:
        return
    limits = flow["budget"]
    if not isinstance(limits, dict) or set(limits) != {
        "dailyCents",
        "monthlyCents",
        "reserveCents",
    }:
        raise Invalid
    if not all(type(v) is int and 0 < v <= 100_000_000 for v in limits.values()):
        raise Invalid
    if not limits["reserveCents"] <= limits["dailyCents"] <= limits["monthlyCents"]:
        raise Invalid


@dataclass(frozen=True)
class Candidate:
    uid: str
    name: str
    model: str
    path: str = ""
    local: bool = False
    native: bool = False
    input_usd: float | None = None
    output_usd: float | None = None
    context: int = 0
    reasoning: bool = False
    remaining: float | None = None
    check_balance: bool = False

    def estimate(self, inputs: int, outputs: int) -> float | None:
        if self.input_usd is None or self.output_usd is None:
            return None
        return float(
            Decimal(str(self.input_usd)) * inputs + Decimal(str(self.output_usd)) * outputs
        )

    def public(self) -> dict:
        return dict(
            id=self.uid,
            name=self.name,
            model=self.model,
            inputUsd=self.input_usd,
            outputUsd=self.output_usd,
            context=self.context,
            reasoning=self.reasoning,
        )


def rank(
    entries: list[Candidate], policy: dict, tier: str, tokens: int, tried: list[str]
) -> list[Candidate]:
    items = [
        c
        for c in entries
        if c.uid not in tried
        and (c.remaining is None or c.remaining > 0)
        and (not c.context or tokens < c.context)
    ]
    profile = policy["profile"]
    if profile == "custom":
        by_id = {c.uid: c for c in items}
        return [by_id[uid] for uid in policy["accounts"] if uid in by_id]

    def cost(c: Candidate) -> float:
        estimate = c.estimate(tokens, 1000)
        return estimate if estimate is not None else math.inf

    if profile == "quality" or (profile == "balanced" and tier == "complex"):
        return sorted(items, key=lambda c: (not c.reasoning, -c.context))
    if profile == "economy" or (profile == "balanced" and tier == "simple"):
        return sorted(items, key=lambda c: (not c.local, cost(c)))
    if profile == "subscriptions":
        return sorted(items, key=lambda c: not (c.native or c.local))
    if profile == "emergency":
        return sorted(
            items, key=lambda c: (not c.local, not c.native, c.remaining is None, cost(c))
        )
    return items


def backend_for(key: str) -> str:
    from kiro_crew.config.loader import KiroCrewConfig
    from kiro_crew.dashboard.account_profiles import profile_backend

    return profile_backend(key, KiroCrewConfig.load(), None)


def candidates(backend: str) -> list[Candidate]:
    from kiro_crew import opencode_accounts, openrouter
    from kiro_crew.dashboard import account_profiles

    if backend == ACP_BACKEND_OPENCODE:
        prices = {m["model_name"]: m for m in openrouter.cached_models()}
        result = []
        for row in opencode_accounts.enabled():
            provider = row["provider"]
            official = row["url"] == opencode_accounts.PRESETS.get(provider)
            info = (
                prices.get("openrouter/" + row["model"])
                if provider == "openrouter" and official
                else None
            )
            result.append(
                Candidate(
                    row["id"],
                    row["name"],
                    opencode_accounts.pin(row),
                    local=provider in ("ollama", "lmstudio") and official,
                    input_usd=info.get("inputUsd") if info else None,
                    output_usd=info.get("outputUsd") if info else None,
                    context=info["context"] if info else 0,
                    reasoning=info["reasoning"] if info else False,
                    check_balance=official and provider in ("openrouter", "deepseek"),
                )
            )
        return result
    if backend in account_profiles.PROFILES:
        labels = account_profiles.enabled_labels(backend)
        return [
            Candidate(
                backend
                + "-"
                + (hashlib.sha256(path.encode()).hexdigest()[:20] if path else "primary"),
                (labels.get(Path(path).name) or f"{backend} #{index + 1}") if path else backend,
                "",
                path=path,
                native=True,
            )
            for index, path in enumerate(account_profiles.native_order(backend))
        ]
    return []


def numeric(value: object) -> TypeGuard[int | float]:
    return type(value) in (int, float)


async def with_balance(candidate: Candidate) -> Candidate:
    from kiro_crew import opencode_accounts

    if not candidate.check_balance:
        return candidate
    result = await opencode_accounts.balance(candidate.uid)
    balance = result.get("remaining")
    if numeric(balance) and math.isfinite(balance):
        return replace(candidate, remaining=float(balance))
    return candidate


async def tier_for(profile: str, instruction: str, key: str) -> str:
    if profile == "quality":
        return "complex"
    if profile == "economy":
        return "simple"
    if profile != "balanced":
        return ""
    from kiro_crew.decisions import gate
    from kiro_crew.decisions.points import model_route

    answers = await gate.decide(
        "flow.route",
        model_route.build_state(instruction),
        model_route.questions(),
        session_key=key,
        unclipped=instruction,
    )
    return model_route.read_tier(answers)


async def select(
    key: str, policy: dict, instruction: str, text_size: int, tried: list[str], metrics: dict
) -> Candidate | None:
    backend = await asyncio.to_thread(backend_for, key)
    metrics.update(backend=backend, profile=policy["profile"])
    entries = await asyncio.to_thread(candidates, backend)
    if not entries and policy["profile"] == "custom":
        raise RouteUnavailable
    tier = await tier_for(policy["profile"], instruction, key)
    if tier:
        metrics["tier"] = tier
    available = rank(entries, policy, tier, text_size, tried)
    if policy.get("balances"):
        for index, item in enumerate(available):
            checked = await with_balance(item)
            if checked.remaining is None or checked.remaining > 0:
                available = [checked, *available[index + 1 :]]
                break
        else:
            available = []
    if not available:
        if entries or tried:
            raise RouteUnavailable
        return None
    selected = available[0]
    metrics.update(account=selected.name, accountId=selected.uid, hasNext=len(available) > 1)
    if selected.model:
        metrics["model"] = selected.model.split("/", 1)[-1]
    return selected


def claim_args(backend: str, candidate: Candidate | None) -> dict:
    if candidate is None:
        return {}
    if backend == ACP_BACKEND_OPENCODE:
        return {"model": candidate.model}
    if candidate.path:
        from kiro_crew.dashboard.account_profiles import PROFILES as native

        return {"extra_env": {native[backend][0]: candidate.path}}
    return {}
