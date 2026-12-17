import asyncio
from collections.abc import Mapping

from aiohttp import web

from kiro_crew import opencode_accounts, openrouter
from kiro_crew.dashboard.error_response import coded_error
from kiro_crew.dashboard.handlers._shared import read_bounded_json
from kiro_crew.dashboard.handlers.acp_backend_status import _deny_non_owner
from kiro_crew.dashboard.handlers.source_providers import is_host_owner_dashboard_request


async def api_openrouter(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, operation="openrouter")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request):
        return coded_error("owner_only", status=403)
    result: Mapping[str, object]
    try:
        if request.method == "POST":
            body, error = await read_bounded_json(request, max_bytes=4096)
            if error is not None:
                return error
            if not isinstance(body, dict):
                raise ValueError
            if request.query.get("view") == "providers":
                if body.get("action") == "discover":
                    try:
                        result = await opencode_accounts.discover(body)
                    except openrouter.Unavailable as exc:
                        code = (
                            exc.code
                            if isinstance(exc, opencode_accounts.ProviderError)
                            else "provider_catalog_unavailable"
                        )
                        status = (
                            exc.status if isinstance(exc, opencode_accounts.ProviderError) else None
                        )
                        return web.json_response(
                            {"code": code, "error": code, "upstreamStatus": status},
                            status=502,
                            headers={"Cache-Control": "no-store"},
                        )
                else:
                    result = await asyncio.to_thread(opencode_accounts.change, body)
            else:
                result = await openrouter.change(body)
        elif request.query.get("view") == "providers":
            result = await asyncio.to_thread(opencode_accounts.view)
        elif request.query.get("view") == "provider-balance":
            from kiro_crew.dashboard.chat_utils import effective_session_key

            key = request.query.get("slot", "")
            if len(key) > 512 or not key.isprintable():
                raise ValueError("slot")
            slot = request.app["state"].get_slot(key) if key else None
            tried = (
                slot._account_profiles.get((effective_session_key(slot), "opencode"))
                if slot
                else None
            )
            result = await opencode_accounts.balance(tried[-1] if tried else "")
        elif request.query.get("view") == "models":
            result = await openrouter.catalog()
        elif request.query.get("view") == "balance":
            result = await openrouter.balance()
        else:
            result = await asyncio.to_thread(openrouter.accounts)
        return web.json_response(result, headers={"Cache-Control": "no-store"})
    except ValueError:
        return coded_error("invalid_account", status=400)
    except (openrouter.Unavailable, OSError):
        return coded_error("openrouter_unavailable", status=503)
