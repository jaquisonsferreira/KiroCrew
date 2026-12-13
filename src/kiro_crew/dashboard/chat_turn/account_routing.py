"""Dashboard account failover. Credentials stay in the native CLI profiles."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
from typing import Any

from kiro_crew.agent_sdk.backends import ACP_BACKEND_CLAUDE, ACP_BACKEND_CODEX
from kiro_crew.agent_sdk.capabilities import capabilities_of

# Only the gateway operator chooses the paths. Never read them from a chat,
# an agent spec or a project environment.
_PROFILES = {
    ACP_BACKEND_CLAUDE: (
        "CLAUDE_CONFIG_DIR",
        ".claude",
        ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"),
    ),
    ACP_BACKEND_CODEX: ("CODEX_HOME", ".codex", ("CODEX_API_KEY", "OPENAI_API_KEY")),
}


def _backups(backend: str) -> list[str]:
    variable, default, keys = _PROFILES[backend]
    if any(os.environ.get(key) for key in keys):
        return []
    primary = Path(os.environ.get(variable) or Path.home() / default).resolve()
    seen = {primary}
    backups = []
    for item in os.environ.get(f"KIROCREW_{backend.upper()}_BACKUPS", "").split(
        os.pathsep
    ):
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
    if not os.environ.get(f"KIROCREW_{backend.upper()}_BACKUPS"):
        return None
    current = turn.slot._account_profiles.get((turn.session_key, backend))
    try:
        choices = await asyncio.to_thread(_backups, backend)
    except (OSError, RuntimeError):
        return None
    if current:
        if current not in choices:
            return None
        choices = choices[choices.index(current) + 1 :]
    return (backend, choices[0]) if choices else None


def profile_kwargs(
    slot: Any, key: str, cfg: Any, override: str | None
) -> dict[str, Any]:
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
    path = profiles.get((key, backend))
    return {"extra_env": {_PROFILES[backend][0]: path}} if path else {}
