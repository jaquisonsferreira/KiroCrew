"""Dashboard account failover. Credentials stay in the native CLI profiles."""

from __future__ import annotations

import asyncio
import logging
import os
from pathlib import Path
from typing import TYPE_CHECKING, Any

from kiro_crew.acp_backends import ACP_BACKEND_OPENCODE
from kiro_crew.agent_sdk.capabilities import capabilities_of
from kiro_crew.dashboard.account_profiles import PROFILES as _PROFILES
from kiro_crew.dashboard.account_profiles import ordered_paths, overridden

if TYPE_CHECKING:
    from kiro_crew.dashboard.chat_runner import KiroCrewConfig, _ChatSlot


def _backups(backend: str) -> list[str]:
    return [path for path in native_order(backend) if path]


def native_order(backend: str) -> list[str]:
    variable, default, _ = _PROFILES[backend]
    if overridden(backend):
        return [""]
    primary = Path(os.environ.get(variable) or Path.home() / default).resolve()
    seen = {primary}
    result = []
    external = [
        path
        for path in os.environ.get(f"KIROCREW_{backend.upper()}_BACKUPS", "").split(os.pathsep)
        if path
    ]
    try:
        configured = ordered_paths(backend)
    except (OSError, ValueError):
        logging.getLogger(__name__).warning("Account list unavailable for %s", backend)
        configured = [""]
    if configured[0]:
        configured.extend(external)
    else:
        configured[1:1] = external
    for item in configured:
        if not item:
            result.append("")
            continue
        path = Path(item)
        if not path.is_absolute() or not path.is_dir():
            continue
        path = path.resolve()
        if path not in seen:
            result.append(str(path))
            seen.add(path)
    return result


def has_priority(backend: str) -> bool:
    if backend == ACP_BACKEND_OPENCODE:
        from kiro_crew import opencode_accounts

        return bool(opencode_accounts.enabled())
    return backend in _PROFILES and bool(native_order(backend)[0])


async def next_profile(turn: Any) -> tuple[str, str] | None:
    """Advance monotonically within one chat and provider, never wrap on exhaustion."""
    if turn._prompt_depth or turn.client is None:
        return None
    backend = capabilities_of(turn.client).backend
    tried = turn.slot._account_profiles.get((turn.session_key, backend), ())
    try:
        if backend == ACP_BACKEND_OPENCODE:
            from kiro_crew import opencode_accounts

            if not tried:
                return None
            choices = [row["id"] for row in await asyncio.to_thread(opencode_accounts.enabled)]
        elif backend in _PROFILES:
            choices = await asyncio.to_thread(native_order, backend)
            if not tried and not choices[0]:
                choices = choices[1:]
        else:
            return None
    except (OSError, RuntimeError, ValueError):
        return None
    # A new priority or a removed profile must neither skip the next available
    # account nor put a spent account back into the same chat's retry chain.
    return next(((backend, path) for path in choices if path not in tried), None)


def _profile_backend(key: str, cfg: KiroCrewConfig, override: str | None) -> str:
    from kiro_crew.crewmate_harness import crewmate_backend_pin
    from kiro_crew.members import select_provider_backend

    return select_provider_backend(
        key,
        cfg.agent.member_acp_backend,
        cfg.agent.acp_backend,
        backend_override=override,
        crew_backend=crewmate_backend_pin(cfg, key) if override is None else None,
        required_pick=None,
    )


def queued_opencode_model(slot: _ChatSlot, key: str) -> str:
    from kiro_crew import opencode_accounts

    tried = getattr(slot, "_account_profiles", {}).get((key, ACP_BACKEND_OPENCODE), ())
    rows = opencode_accounts.enabled()
    if not rows:
        return ""
    selected = next((row for row in rows if tried and row["id"] == tried[-1]), None)
    if selected is None:
        selected = next((row for row in rows if row["id"] not in tried), rows[0])
    return opencode_accounts.pin(selected)


def inherited_account_model(slot: _ChatSlot, key: str, cfg: KiroCrewConfig | None) -> str:
    from kiro_crew.dashboard.chat_turn.model_fallback import _slot_backend_allocation_kwargs

    if cfg is None or not hasattr(slot, "_account_profiles"):
        return ""
    override = _slot_backend_allocation_kwargs(slot).get("backend_override")
    if _profile_backend(key, cfg, override) != ACP_BACKEND_OPENCODE:
        return ""
    return queued_opencode_model(slot, key)


async def side_account_kwargs(slot: _ChatSlot, backend: str | None) -> dict[str, str]:
    if backend != ACP_BACKEND_OPENCODE:
        return {}
    from kiro_crew.dashboard.chat_utils import effective_session_key

    model = await asyncio.to_thread(queued_opencode_model, slot, effective_session_key(slot))
    return {"model": model} if model else {}


def profile_kwargs(
    slot: _ChatSlot,
    key: str,
    cfg: KiroCrewConfig | None,
    override: str | None,
    requested: str = "",
    inherited: str = "",
) -> dict[str, Any]:
    """Keep a selected profile on subsequent claims only for its own backend."""
    profiles = getattr(slot, "_account_profiles", None)
    if profiles is None or cfg is None:
        return {}
    backend = _profile_backend(key, cfg, override)
    tried = profiles.get((key, backend), [])
    if backend == ACP_BACKEND_OPENCODE:
        from kiro_crew.opencode_accounts import account_id

        if requested and requested != "auto" and not account_id(requested):
            profiles.pop((key, backend), None)
            return {}
        model = (
            inherited
            if not requested and account_id(inherited)
            else queued_opencode_model(slot, key)
        )
        if not model:
            return {}
        selected_id = account_id(model)
        if not tried or tried[-1] != selected_id:
            profiles.setdefault((key, backend), []).append(selected_id)
        return {"model": model}
    if backend not in _PROFILES:
        return {}
    choices = native_order(backend)
    if not tried or tried[-1] not in choices:
        selected_path = next((path for path in choices if path not in tried), choices[0])
        profiles.setdefault((key, backend), []).append(selected_path)
        tried = profiles[(key, backend)]
    return {"extra_env": {_PROFILES[backend][0]: tried[-1]}} if tried[-1] else {}
