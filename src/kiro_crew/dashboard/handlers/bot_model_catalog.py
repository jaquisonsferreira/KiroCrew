from __future__ import annotations

import asyncio
import logging
import tempfile
from pathlib import Path

from aiohttp import web

from kiro_crew import model_registry
from kiro_crew.acp_backends import ACP_BACKEND_CODEX, selectable_backend_values
from kiro_crew.agent_sdk.backends_models import model_registry_namespace
from kiro_crew.dashboard.account_profiles import PROFILES, enabled_labels, native_order


def _fingerprint(backend: str) -> tuple[str, int, int, int] | None:
    from kiro_crew.acp.harness.claude import _resolve_claude_code_executable
    from kiro_crew.acp.harness.codex import _resolve_host_codex

    path = (
        _resolve_host_codex() if backend == ACP_BACKEND_CODEX else _resolve_claude_code_executable()
    )
    if not path:
        return None
    binary = Path(path).resolve()
    info = binary.stat()
    return str(binary), info.st_ino, info.st_size, info.st_mtime_ns


async def _probe(backend: str, profile: str) -> list[dict[str, str]]:
    from kiro_crew.acp.runtime import AcpRuntime
    from kiro_crew.agent_sdk.tool_gate import harness_sandbox_mode
    from kiro_crew.config.loader import KiroCrewConfig

    agent = (await asyncio.to_thread(KiroCrewConfig.load)).agent
    with tempfile.TemporaryDirectory() as cwd:
        runtime = AcpRuntime(
            work_dir=cwd,
            acp_backend=backend,
            sandbox_mode=harness_sandbox_mode(backend, agent.sandbox, agent.harness_sandbox),
            extra_env={PROFILES[backend][0]: profile} if profile else None,
        )
        try:
            await runtime.spawn()
            return await runtime.probe_advertised_models(force=True)
        finally:
            await runtime.kill()


async def _publish(backend: str, rows: list[dict[str, str]]) -> None:
    if model_registry.refresh_advertised_models(
        model_registry_namespace(backend),
        [r["modelId"] for r in rows],
        rows=rows,
        confirm_shrink=backend != ACP_BACKEND_CODEX,
    ):
        await asyncio.to_thread(model_registry.persist_advertised_models)
        model_registry.notify_advertised_models_changed()


class Catalog:
    def __init__(self) -> None:
        self.locks = {backend: asyncio.Lock() for backend in PROFILES}
        self.last: dict[str, tuple[str, object]] = {}
        self.models: dict[str, list[dict[str, str]]] = {}

    async def check(self, backend: str, profile: str, force: bool) -> list[dict[str, str]]:
        async with self.locks[backend]:
            key = profile, await asyncio.to_thread(_fingerprint, backend)
            if not force and self.last.get(backend) == key:
                return self.models[backend]
            rows = await asyncio.wait_for(_probe(backend, profile), timeout=30)
            models = model_registry.live_advertised_model_rows(rows)
            if not models:
                raise RuntimeError("empty_catalog")
            await _publish(backend, rows)
            self.last[backend] = key
            self.models[backend] = models
            return models


async def recheck(
    request: web.Request, backend: str, mode: object, slot_key: object
) -> web.Response:
    from kiro_crew.dashboard.chat_utils import effective_session_key

    if (
        backend not in PROFILES
        or backend not in selectable_backend_values()
        or mode not in ("check", "refresh")
        or not isinstance(slot_key, str)
        or len(slot_key) > 512
        or (slot_key and not slot_key.isprintable())
    ):
        return web.json_response({"error": "invalid_catalog_request"}, status=400)
    state = request.app["state"]
    slot = state.get_slot(slot_key) if slot_key else None
    if not hasattr(state, "_bot_model_catalog"):
        state._bot_model_catalog = Catalog()
    try:
        paths = await asyncio.to_thread(native_order, backend)
        tried = slot._account_profiles.get((effective_session_key(slot), backend)) if slot else None
        profile = tried[-1] if tried and tried[-1] in paths else paths[0]
        account = (
            (await asyncio.to_thread(enabled_labels, backend)).get(Path(profile).name)
            if profile
            else None
        )
        models = await state._bot_model_catalog.check(backend, profile, mode == "refresh")
    except Exception as exc:
        logging.getLogger(__name__).warning(
            "Bot model discovery failed", extra={"backend": backend, "reason": type(exc).__name__}
        )
        return web.json_response({"error": "model_catalog_unavailable"}, status=503)
    return web.json_response(
        {"models": models, "account": account, "primary": not profile},
        headers={"Cache-Control": "no-store"},
    )
