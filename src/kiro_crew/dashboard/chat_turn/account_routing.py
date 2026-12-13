"""Dashboard account failover. Credentials stay in the native CLI profiles."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any

from kiro_crew.agent_sdk.capabilities import capabilities_of
from kiro_crew.dashboard.account_profiles import PROFILES as _PROFILES
from kiro_crew.dashboard.account_profiles import enabled_paths, overridden


def _backups(backend: str) -> list[str]:
    variable, default, _ = _PROFILES[backend]
    if overridden(backend):
        return []
    primary = Path(os.environ.get(variable) or Path.home() / default).resolve()
    seen = {primary}
    backups = []
    configured = os.environ.get(f"KIROCREW_{backend.upper()}_BACKUPS", "").split(os.pathsep)
    try:
        configured.extend(enabled_paths(backend))
    except (OSError, ValueError):
        pass  # A damaged dashboard registry must not disable operator-provided paths.
    for item in configured:
        path = Path(item)
        if not path.is_absolute() or not path.is_dir():
            continue
        path = path.resolve()
        if path not in seen:
            backups.append(str(path))
            seen.add(path)
    return backups


async def next_profile(turn: Any) -> tuple[str, str] | None:
    """Advance monotonically within one chat and provider, never wrap on exhaustion."""
    backend = capabilities_of(turn.client).backend
    if backend not in _PROFILES or turn._prompt_depth or turn.client is None:
        return None
    tried = turn.slot._account_profiles.get((turn.session_key, backend), ())
    try:
        choices = await asyncio.to_thread(_backups, backend)
    except (OSError, RuntimeError):
        return None
    # A new priority or a removed profile must neither skip the next available
    # account nor put a spent account back into the same chat's retry chain.
    return next(((backend, path) for path in choices if path not in tried), None)


def profile_kwargs(slot: Any, key: str, cfg: Any, override: str | None) -> dict[str, Any]:
    """Keep a selected profile on subsequent claims only for its own backend."""
    profiles = getattr(slot, "_account_profiles", None)
    if not profiles or cfg is None:
        return {}
    from kiro_crew.crewmate_harness import crewmate_backend_pin
    from kiro_crew.members import select_provider_backend

    backend = select_provider_backend(
        key,
        cfg.agent.member_acp_backend,
        cfg.agent.acp_backend,
        backend_override=override,
        crew_backend=crewmate_backend_pin(cfg, key) if override is None else None,
        required_pick=None,
    )
    tried = profiles.get((key, backend))
    return {"extra_env": {_PROFILES[backend][0]: tried[-1]}} if tried else {}
