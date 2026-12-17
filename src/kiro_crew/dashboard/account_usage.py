from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from datetime import datetime
from typing import TYPE_CHECKING, Any

from aiohttp import web

from kiro_crew.agent_sdk.backends import backend_to_stored
from kiro_crew.apps.agent_launch import launch_provider_backend
from kiro_crew.dashboard import account_profiles
from kiro_crew.dashboard.handlers.usage_spend import _finite_number
from kiro_crew.jsonl_util import bounded_records
from kiro_crew.metrics.harness import HARNESS_VALUES

if TYPE_CHECKING:
    from kiro_crew.dashboard.state_parts.chat_slot import _ChatSlot

logger = logging.getLogger(__name__)
Account = tuple[str, str]
BACKENDS = account_profiles.ACCOUNT_BACKENDS | {"opencode"}


def identity(backend: str, profile: str) -> str:
    suffix = hashlib.sha256(profile.encode()).hexdigest()[:24] if profile else "primary"
    return f"{backend}/{suffix}"


def snapshot(slot: _ChatSlot, key: str, client: object) -> Account | None:
    backend = launch_provider_backend(client)
    if backend is None:
        return None
    backend = backend_to_stored(backend)
    profiles = getattr(slot, "_account_profiles", {})
    if backend == "kas" and (key, "kiro") in profiles:
        backend = "kiro"
    tried = profiles.get((key, backend))
    if backend in BACKENDS and tried and isinstance(tried[-1], str):
        return backend, identity(backend, tried[-1])
    return None


def captured(slot: _ChatSlot, key: str) -> Account | None:
    current = getattr(slot, "_usage_account", None)
    return current[1] if isinstance(current, tuple) and current[0] == key else None


async def record_switch(backend: str, previous: str | None, target: str) -> None:
    from kiro_crew.dashboard.handlers import usage

    now = datetime.now().astimezone()
    event = {
        "_type": "account_switch",
        "ts": now.isoformat(),
        "backend": backend,
        "from": identity(backend, previous) if previous is not None else f"{backend}/unknown",
        "to": identity(backend, target),
        "reason": "usage_limit",
    }
    try:
        await asyncio.to_thread(usage._write_token_record, event, now)
    except (OSError, ValueError, RuntimeError):
        logger.warning("Account switch history unavailable", extra={"backend": backend})


def labels(accounts: set[str]) -> dict[str, str]:
    from kiro_crew import opencode_accounts

    names = {}
    providers = {
        key.partition("/")[0] for key in accounts if not key.endswith(("/primary", "/unknown"))
    }
    for backend in account_profiles.ACCOUNT_BACKENDS & providers:
        try:
            root = account_profiles._root(backend)
            for row in account_profiles._read(root):
                names[identity(backend, str(root / row["id"]))] = row["label"]
        except (OSError, ValueError, RuntimeError):
            logger.warning("Account labels unavailable", extra={"backend": backend})
    if "opencode" not in providers:
        return {key: name for key, name in names.items() if key in accounts}
    try:
        for account in opencode_accounts._load():
            names[identity("opencode", str(account["id"]))] = str(account["name"])
    except (OSError, ValueError, RuntimeError, KeyError):
        logger.warning("OpenCode account labels unavailable")
    return {key: name for key, name in names.items() if key in accounts}


def _safe_id(backend: str, raw: object) -> str:
    if isinstance(raw, str) and re.fullmatch(re.escape(backend) + r"/(primary|[0-9a-f]{24})", raw):
        return raw
    return f"{backend}/unknown"


def report(active: Account | None) -> dict[str, Any]:
    from kiro_crew.dashboard.handlers import usage

    end = datetime.now().timestamp()
    daily: dict[tuple[str, str], dict[str, Any]] = {}
    switches: list[dict[str, Any]] = []
    for path in usage._shards_in_window(30):
        with path.open("rb") as stream:
            for line in bounded_records(stream, path, label="usage"):
                try:
                    row = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(row, dict):
                    continue
                stamp = str(row.get("ts", ""))
                ts = usage._parse_row_ts(stamp)
                day = usage._parse_row_day(stamp)
                if not day or ts is None or not end - 30 * 86400 <= ts <= end:
                    continue
                backend = str(row.get("backend") or row.get("harness") or "unknown")
                if backend not in BACKENDS and backend not in HARNESS_VALUES:
                    backend = "unknown"
                if row.get("_type") == "account_switch" and row.get("reason") == "usage_limit":
                    switches.append(
                        {
                            "ts": ts * 1000,
                            "from": _safe_id(backend, row.get("from")),
                            "to": _safe_id(backend, row.get("to")),
                            "reason": "usage_limit",
                        }
                    )
                if row.get("_type") != "tokens":
                    continue
                account = _safe_id(backend, row.get("account"))
                bucket = daily.setdefault(
                    (day, account),
                    {"day": day, "account": account, "credits": 0.0, "cost": 0.0, "tokens": 0},
                )
                for field in ("cost", "credits"):
                    bucket[field] += _finite_number(row.get(field)) or 0.0
                bucket["tokens"] += sum(
                    int(_finite_number(row.get(field)) or 0)
                    for field in ("input", "output", "cache_create", "cache_read")
                )
    recent = sorted(switches, key=lambda event: event["ts"], reverse=True)[:500]
    accounts = {account_id for _, account_id in daily}
    for event in recent:
        accounts.update((event["from"], event["to"]))
    if active:
        accounts.add(active[1])
    return {
        "daily": list(daily.values()),
        "switches": recent,
        "labels": labels(accounts),
        "active": active[1] if active else None,
    }


async def api_account_usage(request: web.Request) -> web.Response:
    from kiro_crew.dashboard.chat_utils import effective_session_key
    from kiro_crew.dashboard.error_response import coded_error
    from kiro_crew.dashboard.handlers.acp_backend_status import _deny_non_owner
    from kiro_crew.dashboard.handlers.source_providers import is_host_owner_dashboard_request

    denial = await _deny_non_owner(request, operation="acp_account_usage")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request):
        return coded_error("owner_only", status=403)
    key = request.query.get("slot", "")
    if len(key) > 512 or (key and not key.isprintable()):
        return coded_error("invalid_profile", status=400)
    slot = request.app["state"].get_slot(key) if key else None
    active = None
    if slot:
        active = captured(slot, effective_session_key(slot))
    try:
        data = await asyncio.to_thread(report, active)
    except OSError:
        logger.warning("Could not read usage history")
        return coded_error("profile_unavailable", status=503)
    return web.json_response(data, headers={"Cache-Control": "no-store"})
