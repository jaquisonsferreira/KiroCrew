"""List and edit local CLI backup accounts for the dashboard owner."""

import asyncio

from aiohttp import web

from kiro_crew.dashboard.account_limits import ACCOUNT_LIMITS
from kiro_crew.dashboard.account_login import LOGINS
from kiro_crew.dashboard.account_profiles import ACCOUNT_BACKENDS, PROFILES, profiles
from kiro_crew.dashboard.chat_utils import effective_session_key
from kiro_crew.dashboard.error_response import coded_error
from kiro_crew.dashboard.handlers.acp_backend_status import _deny_non_owner
from kiro_crew.dashboard.handlers.source_providers import (
    is_host_owner_dashboard_request,
)


async def api_account_profiles(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, operation="acp_account_profiles")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request):
        return coded_error("owner_only", status=403)
    backend = request.match_info["backend"]
    try:
        update = None
        if request.method == "POST":
            if request.content_type != "application/json":
                raise ValueError("body")
            update = await request.json()
            if not isinstance(update, dict):
                raise ValueError("body")
        if update and update.get("action") in ("start", "status", "submit", "cancel"):
            if backend not in PROFILES:
                raise ValueError("backend")
            data = await request.app[LOGINS].handle(backend, update)
        else:
            data = await asyncio.to_thread(profiles, backend, update)
    except ValueError as exc:
        code = (
            str(exc)
            if str(exc) in ("login", "label", "expired", "login_busy", "missing_cli", "override")
            else "invalid_profile"
        )
        return coded_error(code, status=400)
    except OSError:
        return coded_error("profile_unavailable", status=503)
    if request.method == "POST" and update and ACCOUNT_LIMITS in request.app:
        if (
            update.get("action") not in ("start", "status", "submit", "cancel")
            or data.get("state") == "connected"
        ):
            request.app[ACCOUNT_LIMITS].invalidate(backend)
    return web.json_response(data, headers={"Cache-Control": "no-store"})


async def api_account_limits(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, operation="acp_account_limits")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request):
        return coded_error("owner_only", status=403)
    backend = request.match_info["backend"]
    key = request.query.get("slot", "")
    if backend not in ACCOUNT_BACKENDS or len(key) > 512 or (key and not key.isprintable()):
        return coded_error("invalid_profile", status=400)
    slot = request.app["state"].get_slot(key) if key else None
    selected = None
    if slot is not None:
        tried = slot._account_profiles.get((effective_session_key(slot), backend))
        if tried:
            selected = tried[-1]
    try:
        accounts = await request.app[ACCOUNT_LIMITS].read(
            backend, selected, request.query.get("refresh") == "1"
        )
    except (ValueError, OSError, RuntimeError):
        return coded_error("profile_unavailable", status=503)
    return web.json_response({"accounts": accounts}, headers={"Cache-Control": "no-store"})
