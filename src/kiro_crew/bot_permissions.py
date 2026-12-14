from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import threading
import uuid
from contextlib import asynccontextmanager
from contextvars import ContextVar

from kiro_crew import members
from kiro_crew.member_records import MEMBER_RECORDS_LEAF
from kiro_crew.atomic_write import atomic_write
from kiro_crew.config.loader import KiroCrewConfig
from kiro_crew.config.paths import config_dir
from kiro_crew.secrets import SecretVault

logger = logging.getLogger(__name__)
DEFAULTS = {
    "history": "all",
    "live": "read",
    "peers": None,
    "workspaces": None,
    "create": True,
    "workers": "manage",
    "schedules": "manage",
    "owner": "off",
}
_MODES = {
    "history": ("off", "own", "all"),
    "live": ("off", "read"),
    "workers": ("off", "read", "manage"),
    "schedules": ("off", "read", "manage"),
    "owner": ("off", "ask"),
}
_lock = threading.Lock()
_decision: ContextVar[tuple | None] = ContextVar("bot_session_decision", default=None)


class Invalid(ValueError):
    pass


class Conflict(Exception):
    pass


def catalog() -> tuple[dict[str, str], list[str]]:
    config = KiroCrewConfig.load()
    bots = {}
    spaces = {"default", *config.workspaces}
    for name, agent in config.agents.items():
        if members.is_dispatchable_member_name(name):
            slug = members.member_slug(name, config)
            if slug in bots:
                raise Invalid
            bots[slug] = name
            if agent.workspace:
                spaces.add(agent.workspace)
    return bots, sorted(spaces)


def _signature(data: dict) -> str:
    key = SecretVault(config_dir()).derive_subkey("bot-permissions-v1")
    return hmac.digest(key, json.dumps(data, sort_keys=True).encode(), "sha256").hex()


def _load() -> dict:
    try:
        data = json.loads(
            (config_dir() / MEMBER_RECORDS_LEAF / "bot-permissions.json").read_text(
                encoding="utf-8"
            )
        )
    except FileNotFoundError:
        return {}
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("policies"), dict)
        or not isinstance(data.get("signature"), str)
        or not hmac.compare_digest(data["signature"], _signature(data["policies"]))
    ):
        raise Invalid
    return data["policies"]


def _revision(policy: dict) -> str:
    return hashlib.sha256(json.dumps(policy, sort_keys=True).encode()).hexdigest()


def describe(bot: str) -> dict:
    bots, spaces = catalog()
    if bot not in bots:
        raise Invalid
    policy = _load().get(bot, DEFAULTS)
    return {
        "bot": bot,
        "policy": policy,
        "revision": _revision(policy),
        "bots": bots,
        "workspaces": spaces,
    }


def save(bot: str, policy: dict, revision: str) -> dict:
    with _lock:
        record = describe(bot)
        if revision != record["revision"]:
            raise Conflict
        if (
            not isinstance(policy, dict)
            or policy.keys() != DEFAULTS.keys()
            or type(policy["create"]) is not bool
        ):
            raise Invalid
        if any(policy[field] not in modes for field, modes in _MODES.items()):
            raise Invalid
        for key, options in (
            ("peers", set(record["bots"]) - {bot}),
            ("workspaces", set(record["workspaces"])),
        ):
            values = policy[key]
            if values is not None and (
                not isinstance(values, list)
                or not all(isinstance(item, str) and item in options for item in values)
                or len(values) != len(set(values))
                or (key == "workspaces" and not values)
            ):
                raise Invalid
        if policy["create"] and policy["workers"] != "manage":
            raise Invalid
        if policy["owner"] == "ask" and (
            policy["live"] != "read"
            or policy["history"] != "all"
            or policy["workers"] != "manage"
        ):
            raise Invalid
        entries = _load()
        entries[bot] = policy
        (config_dir() / MEMBER_RECORDS_LEAF).mkdir(mode=0o700, exist_ok=True)
        atomic_write(
            config_dir() / MEMBER_RECORDS_LEAF / "bot-permissions.json",
            json.dumps({"policies": entries, "signature": _signature(entries)}),
            restrict_to_owner=True,
            mode=0o600,
        )
        logger.info(
            "bot_permissions_saved",
            extra={"bot_id": bot, "revision": _revision(policy)},
        )
        return {**record, "revision": _revision(policy), "policy": policy}


def caller_id(key: str) -> str:
    from kiro_crew.execution_context import read_session_execution

    worker = members.crewmate_worker_member_id(key)
    if worker:
        return worker
    if members.is_crewmate_worker_session(key):
        raise Invalid
    if members.is_member_session_key(key):
        identity = members.member_identity_for_session(key)
        if not identity:
            raise Invalid
        return identity["slug"]
    execution = read_session_execution(key)
    return (execution.member_id or "") if execution else ""


def for_session(key: str) -> dict | None:
    policies = _load()
    if not policies or not key:
        return None
    bot = caller_id(key)
    return {**policies[bot], "bot": bot} if bot in policies else None


def allows(policy: dict | None, action: str) -> bool:
    if policy is None:
        return True
    if action.startswith("cron_"):
        return (
            policy["schedules"] == "manage"
            or policy["schedules"] == "read"
            and action == "cron_list"
        )
    if action in ("create", "fork", "run-queued"):
        return policy["create"] and policy["workers"] == "manage"
    if action in (
        "read",
        "summary",
        "status",
        "history",
        "worker-capabilities",
        "crews",
    ):
        return policy["workers"] != "off"
    return policy["workers"] == "manage"


def visible(scope: dict | None, key: str, meta: dict) -> bool:
    if scope is None:
        return True
    slot = members._slot_part(key)
    if scope["history"] == "off" or (
        scope["live"] == "off" and slot in scope["active"]
    ):
        return False
    workspace = meta.get("workspace") or "default"
    if scope["workspaces"] is not None and workspace not in scope["workspaces"]:
        return False
    execution = meta.get("execution_context") or {}
    if not isinstance(execution, dict):
        return False
    member = execution.get("member_id") or meta.get("member_id")
    if members.is_member_session_key(key):
        member = members.slug_from_dm_slot_key(slot)
        if not member:
            return False
    if not member and isinstance(meta.get("created_by"), str):
        creator = members._slot_part(meta["created_by"])
        if members.is_member_session_key(creator):
            member = members.slug_from_dm_slot_key(creator)
    if member:
        return (
            member == scope["bot"]
            or (scope["peers"] is None and scope["history"] == "all")
            or member in (scope["peers"] or [])
        )
    return scope["history"] == "all"


def _personal(target: object) -> bool:
    return bool(
        target
        and getattr(target, "_origin", "") == "user"
        and getattr(target, "key", "").startswith("chat-")
        and not any(
            getattr(target, field, None)
            for field in (
                "_app",
                "_created_by",
                "linked_session_key",
                "_lineage_minted",
            )
        )
        and getattr(target, "memory_mode", "") == "persistent"
        and getattr(target, "mode", "") != "member"
        and getattr(target, "agent_kind", "") != "member"
        and not getattr(target, "_ephemeral", False)
    )


def approved(caller: object, target: object, operation: str) -> bool:
    decision = _decision.get()
    if not decision:
        return False
    task, source, destination, verb, space = decision
    return (
        source is caller
        and target is destination
        and operation == verb
        and task is asyncio.current_task()
        and _personal(target)
        and getattr(target, "workspace", None)
        == space
        == getattr(caller, "workspace", None)
    )


@asynccontextmanager
async def review(
    state,
    key: str,
    target_key: str,
    operation: str,
    message: str,
    *,
    steer: bool = False,
):
    target_key = members._slot_part(target_key)
    caller_key = members._slot_part(key)
    if not members.is_member_session_key(key) or not target_key.startswith("chat-"):
        yield
        return
    caller = state.get_slot(caller_key)
    target = state.get_slot(target_key)
    if (
        not caller
        or not _personal(target)
        or target.key != target_key
        or caller.workspace != target.workspace
    ):
        yield
        return
    try:
        scope = await asyncio.to_thread(for_session, key)
    except OSError as exc:
        raise Invalid from exc
    if (
        not scope
        or scope["owner"] != "ask"
        or operation not in ("send", "stop")
        or not visible(
            {**scope, "active": {target_key: "open"}},
            target_key,
            {"workspace": target.workspace},
        )
    ):
        yield
        return
    try:
        space = target.workspace
        if len(message) > 2000 or not await asyncio.wait_for(
            state.request_approval(
                uuid.uuid4().hex,
                "dashboard",
                "session_" + operation,
                slot=caller_key,
                tool_input=json.dumps(
                    {
                        "bot": scope["bot"],
                        "target": target_key,
                        "workspace": space,
                        "message": message,
                        "steer": steer,
                    },
                    ensure_ascii=False,
                ),
                person_only=True,
            ),
            timeout=90,
        ):
            raise Invalid
        if scope != await asyncio.to_thread(for_session, key):
            raise Invalid
    except (asyncio.TimeoutError, OSError) as exc:
        raise Invalid from exc
    token = _decision.set((asyncio.current_task(), caller, target, operation, space))
    try:
        yield
    finally:
        _decision.reset(token)
