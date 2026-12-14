from __future__ import annotations

import asyncio
import logging

from aiohttp import web

from kiro_crew import bot_permissions as permissions
from kiro_crew.config.loader import KiroCrewConfig
from kiro_crew.dashboard.handlers._shared import read_bounded_json
from kiro_crew.dashboard.handlers.acp_backend_status import _deny_non_owner
from kiro_crew.dashboard.handlers.source_providers import (
    is_host_owner_dashboard_request,
)

logger = logging.getLogger(__name__)


def _lookup(name: str) -> dict:
    bots, _ = permissions.catalog()
    bot = next((key for key, value in bots.items() if value == name), None)
    if not bot:
        raise permissions.Invalid
    return {
        **permissions.describe(bot),
        "approval": KiroCrewConfig.load().agents[name].approval_mode,
    }


async def api_bot_permissions(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, operation="bot_permissions")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request):
        return web.json_response({"error": "owner_only"}, status=403)
    try:
        if request.method == "GET":
            result = await asyncio.to_thread(_lookup, request.query.get("name", ""))
        else:
            body, error = await read_bounded_json(request, max_bytes=65536)
            if error is not None:
                return error
            if (
                not body
                or set(body) != {"bot", "policy", "revision"}
                or not isinstance(body["bot"], str)
            ):
                raise permissions.Invalid
            result = await asyncio.to_thread(
                permissions.save, body["bot"], body["policy"], body["revision"]
            )
        return web.json_response(result, headers={"Cache-Control": "no-store"})
    except permissions.Conflict:
        return web.json_response({"error": "bot_permissions_conflict"}, status=409)
    except permissions.Invalid:
        return web.json_response({"error": "invalid_bot_permissions"}, status=400)
    except (ValueError, OSError, KeyError):
        logger.warning("bot_permissions_unavailable")
        return web.json_response({"error": "bot_permissions_unavailable"}, status=503)
