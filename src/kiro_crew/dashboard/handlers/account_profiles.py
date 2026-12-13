"""List and edit local CLI backup accounts for the dashboard owner."""

import asyncio

from aiohttp import web

from kiro_crew.dashboard.account_profiles import profiles
from kiro_crew.dashboard.handlers.acp_backend_status import _deny_non_owner


async def api_account_profiles(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, operation="acp_account_profiles")
    if denial is not None:
        return denial
    backend = request.match_info["backend"]
    try:
        update = None
        if request.method == "POST":
            if request.content_type != "application/json":
                raise ValueError("body")
            update = await request.json()
            if not isinstance(update, dict):
                raise ValueError("body")
        data = await asyncio.to_thread(profiles, backend, update)
    except ValueError as exc:
        code = str(exc) if str(exc) in ("login", "label") else "invalid_profile"
        return web.json_response({"error": code, "code": code}, status=400)
    except OSError:
        return web.json_response({"error": "profile_unavailable"}, status=503)
    return web.json_response(data, headers={"Cache-Control": "no-store"})
