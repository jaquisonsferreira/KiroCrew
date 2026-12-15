import asyncio
from collections.abc import Mapping

from aiohttp import web

from kiro_crew import openrouter
from kiro_crew.dashboard.handlers._shared import read_bounded_json
from kiro_crew.dashboard.handlers.acp_backend_status import _deny_non_owner
from kiro_crew.dashboard.handlers.source_providers import is_host_owner_dashboard_request


async def api_openrouter(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, operation="openrouter")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request):
        return web.json_response({"error": "owner_only"}, status=403)
    result: Mapping[str, object]
    try:
        if request.method == "POST":
            body, error = await read_bounded_json(request, max_bytes=2048)
            if error is not None:
                return error
            if not isinstance(body, dict):
                raise ValueError
            result = await openrouter.change(body)
        elif request.query.get("view") == "models":
            result = await openrouter.catalog()
        elif request.query.get("view") == "balance":
            result = await openrouter.balance()
        else:
            result = await asyncio.to_thread(openrouter.accounts)
        return web.json_response(result, headers={"Cache-Control": "no-store"})
    except ValueError:
        return web.json_response({"error": "invalid_account"}, status=400)
    except (openrouter.Unavailable, OSError):
        return web.json_response({"error": "openrouter_unavailable"}, status=503)
