from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from aiohttp import web

from kiro_crew import composio_apps as apps, members
from kiro_crew import composio_catalog
from kiro_crew.constants import is_owner_minted_session_key
from kiro_crew.dashboard.handlers._shared import read_bounded_json
from kiro_crew.dashboard.handlers.acp_backend_status import _deny_non_owner
from kiro_crew.dashboard.handlers.source_providers import (
    is_host_owner_dashboard_request,
)
from kiro_crew.member_memory_auth import session_key_is_attested

if TYPE_CHECKING:
    from kiro_crew.dashboard.state import DashboardState


def target(state: DashboardState, key: str) -> str:
    if not is_owner_minted_session_key(key) or members.is_member_app_turn_key(key):
        raise apps.Refused
    worker = members.crewmate_worker_member_id(key)
    if worker:
        return "bot:" + worker
    if members.is_crewmate_worker_session(key):
        raise apps.Refused
    if members.is_member_session_key(key):
        identity = members.member_identity_for_session(key)
        if not identity:
            raise apps.Refused
        return "bot:" + identity["slug"]
    slot = state.get_slot(members._slot_part(key))
    if (
        getattr(slot, "_turn_owner_sent", False) is not True
        or getattr(slot, "_lineage_minted", False)
        or getattr(slot, "_created_by", "")
    ):
        raise apps.Refused
    return "owner"


async def api_composio_tool(request: web.Request) -> web.Response:
    key = request.headers.get("X-Session-Key", "").strip()
    if (
        request.get("internal_auth") is not True
        or request.get("app")
        or not key
        or not await asyncio.to_thread(session_key_is_attested, request, key)
    ):
        return web.json_response({"error": "session_unattested"}, status=403)
    return await _respond(request, key)


async def api_composio(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, operation="composio_apps")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request):
        return web.json_response({"error": "owner_only"}, status=403)
    return await _respond(request)


async def _respond(request: web.Request, key: str = "") -> web.Response:
    try:
        if request.method == "POST":
            body, error = await read_bounded_json(request, max_bytes=65536)
            if error is not None:
                return error
            if body is None:
                raise apps.Refused
            if key:
                who = await asyncio.to_thread(target, request.app["state"], key)
                result = await apps.invoke(who, body)
            else:
                result = await apps.change(body)
        elif request.query.get("view") == "catalog":
            result = await composio_catalog.list_apps()
        elif request.query.get("view") == "access":
            result = {
                "tools": await composio_catalog.access_tools(
                    request.query.get("app", "")
                )
            }
        elif request.query.get("view") == "tools":
            result = await composio_catalog.list_tools(
                request.query.get("app", ""),
                request.query.get("search", ""),
                request.query.get("cursor", ""),
            )
        else:
            result = await apps.status()
        return web.json_response(result, headers={"Cache-Control": "no-store"})
    except apps.OAuthSetupRequired:
        return web.json_response(
            {"error": "composio_oauth_required", "code": "composio_oauth_required"},
            status=409,
        )
    except apps.Refused:
        return web.json_response({"error": "composio_denied"}, status=403)
    except (apps.Unavailable, OSError, ValueError):
        return web.json_response({"error": "composio_unavailable"}, status=503)
