"""Dashboard account failover. Credentials stay in the native CLI profiles."""

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, TypedDict

from kiro_crew.acp_backends import ACP_BACKEND_OPENCODE
from kiro_crew.dashboard.account_profiles import PROFILES as _PROFILES
from kiro_crew.dashboard.account_profiles import profile_backend

if TYPE_CHECKING:
    from kiro_crew.dashboard.chat_runner import KiroCrewConfig, _ChatSlot
    from kiro_crew.dashboard.chat_turn.app_agent_binding import _provider_backend
    from kiro_crew.dashboard.chat_turn.model_fallback import _slot_backend_allocation_kwargs
    from kiro_crew.dashboard.chat_turn.turn_locals import _ChatTurn


class _AccountAllocation(TypedDict, total=False):
    model: str
    extra_env: dict[str, str]


def _backups(backend: str) -> list[str]:
    return [path for path in native_order(backend) if path]


def native_order(backend: str) -> list[str]:
    from kiro_crew.dashboard import account_profiles

    return account_profiles.native_order(backend)


def has_priority(backend: str) -> bool:
    if backend == ACP_BACKEND_OPENCODE:
        from kiro_crew import opencode_accounts

        return bool(opencode_accounts.enabled())
    from kiro_crew.acp_backends import ACP_BACKEND_KIRO
    from kiro_crew.dashboard.account_profiles import ACCOUNT_BACKENDS

    if backend == ACP_BACKEND_KIRO:
        backend = "kiro"
    if backend == "kas" and native_order("kiro")[0]:
        return True
    return backend in ACCOUNT_BACKENDS and bool(native_order(backend)[0])


async def next_profile(turn: _ChatTurn) -> tuple[str, str] | None:
    """Advance monotonically within one chat and provider, never wrap on exhaustion."""
    if turn._prompt_depth or turn.client is None:
        return None
    backend = _provider_backend(turn.client)
    from kiro_crew.acp_backends import ACP_BACKEND_KIRO
    from kiro_crew.dashboard.account_profiles import ACCOUNT_BACKENDS

    if backend is None:
        return None
    if backend == ACP_BACKEND_KIRO or (
        backend == "kas" and (turn.session_key, "kiro") in turn.slot._account_profiles
    ):
        backend = "kiro"
    tried = turn.slot._account_profiles.get((turn.session_key, backend), ())
    try:
        if backend == ACP_BACKEND_OPENCODE:
            from kiro_crew import opencode_accounts

            if not tried:
                return None
            choices = [row["id"] for row in await asyncio.to_thread(opencode_accounts.enabled)]
        elif backend in ACCOUNT_BACKENDS:
            choices = await asyncio.to_thread(native_order, backend)
            if not tried and not choices[0]:
                choices = choices[1:]
        else:
            return None
    except (OSError, RuntimeError, ValueError) as exc:
        logging.getLogger(__name__).warning(
            "Account selection unavailable",
            extra={"backend": backend, "reason": type(exc).__name__},
        )
        return None
    # A new priority or a removed profile must neither skip the next available
    # account nor put a spent account back into the same chat's retry chain.
    return next(((backend, path) for path in choices if path not in tried), None)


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
    if cfg is None or not hasattr(slot, "_account_profiles"):
        return ""
    override = _slot_backend_allocation_kwargs(slot).get("backend_override")
    if profile_backend(key, cfg, override) == ACP_BACKEND_OPENCODE:
        return queued_opencode_model(slot, key)
    return ""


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
) -> _AccountAllocation:
    """Keep a selected profile on subsequent claims only for its own backend."""
    profiles = getattr(slot, "_account_profiles", None)
    if profiles is None or cfg is None:
        return {}
    backend = profile_backend(key, cfg, override)
    from kiro_crew.acp_backends import ACP_BACKEND_KIRO
    from kiro_crew.dashboard import kiro_accounts
    from kiro_crew.dashboard.account_profiles import ACCOUNT_BACKENDS

    if backend == ACP_BACKEND_KIRO:
        backend = "kiro"
    elif backend == "kas":
        from kiro_crew.acp.kas_route import automatic_switch_allowed
        from kiro_crew.crewmate_harness import crewmate_backend_pin

        pin = crewmate_backend_pin(cfg, key) if override is None else None
        if not automatic_switch_allowed(pin.stored if pin else override or ""):
            backend = "kiro"
    if backend in kiro_accounts.KIRO_ACCOUNTS:
        profiles.pop((key, "kiro" if backend == "kas" else "kas"), None)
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
    if backend not in ACCOUNT_BACKENDS:
        return {}
    choices = native_order(backend)
    if not tried or tried[-1] not in choices:
        selected_path = next((path for path in choices if path not in tried), choices[0])
        profiles.setdefault((key, backend), []).append(selected_path)
        tried = profiles[(key, backend)]
    if tried[-1] and backend in kiro_accounts.KIRO_ACCOUNTS:
        from pathlib import Path

        return {"extra_env": kiro_accounts.profile_environment(backend, Path(tried[-1]))}
    return {"extra_env": {_PROFILES[backend][0]: tried[-1]}} if tried[-1] else {}
