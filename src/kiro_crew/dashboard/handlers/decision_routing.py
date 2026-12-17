from __future__ import annotations

import asyncio

from aiohttp import web

from kiro_crew.dashboard.error_response import coded_error
from kiro_crew.dashboard.handlers.decisions import _audit, _deny_non_owner

OPERATION = "decisions.routing"


def destinations(config: object) -> dict:
    from kiro_crew.config.sections import DECISION_PROVIDER_ENDPOINT_DEFAULT
    from kiro_crew.decisions import capability, consent, gate, routing

    endpoint = gate.configured_endpoint(config)
    model = gate.configured_provider_model(config)
    allowed = []
    if capability.is_local_preset(endpoint, model) and gate._consented_for(config):
        allowed = [point for point in consent.HOSTED_POINTS if routing.hosted_allowed(None, point)]
    return {"hosted": DECISION_PROVIDER_ENDPOINT_DEFAULT, "allowed": allowed}


def save(config: object, body: dict) -> dict:
    from kiro_crew.decisions import capability, consent, gate, routing

    if set(body) != {"op", "endpoint", "hosted", "points"}:
        raise ValueError("routing fields")
    endpoint = gate.configured_endpoint(config)
    model = gate.configured_provider_model(config)
    points = body["points"]
    if (
        not isinstance(points, list)
        or not all(p in consent.HOSTED_POINTS for p in points)
        or len(set(points)) != len(points)
    ):
        raise ValueError("routing points")
    if points and (
        not capability.is_local_preset(endpoint, model)
        or not gate._consented_for(config)
        or not all(routing.hosted_allowed(None, point) for point in points)
    ):
        raise PermissionError("routing refused")
    consent.save_hosted_points(endpoint, body["hosted"], points)
    return {"points": points}


async def api_decision_routing(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, OPERATION)
    if denial is not None:
        return denial
    from kiro_crew.decisions import consent, gate, routing

    result: dict = {}
    status, code = 200, ""
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError("routing body")
        config = await asyncio.to_thread(gate._snapshot)
        if config is None or body.get("endpoint") != gate.configured_endpoint(config):
            raise consent.ConsentEndpointMovedError("")
        if body.get("op") == "destinations" and set(body) == {"op", "endpoint"}:
            result = await asyncio.to_thread(destinations, config)
        elif body.get("op") == "save":
            result = await asyncio.to_thread(save, config, body)
        elif (
            body.get("op") == "benchmark"
            and set(body) == {"op", "endpoint", "target"}
            and body["target"] in ("active", "hosted")
        ):
            result = await routing.benchmark(config, body["target"])
        else:
            raise ValueError("routing operation")
    except (consent.ConsentEndpointMovedError, consent.ConsentCorruptError):
        status, code = 409, "review_consent"
    except PermissionError:
        status, code = 403, "provider_refused"
    except (ValueError, TypeError, RecursionError):
        status, code = 400, "invalid_body"
    except OSError:
        status, code = 503, "routing_unavailable"
    await _audit(
        request,
        operation=OPERATION,
        outcome="allowed" if status == 200 else "denied",
        resources="decisions_consent.json " + ",".join(result.get("points", [])),
        error=code,
    )
    if code:
        return coded_error(code, status=status)
    return web.json_response(result, headers={"Cache-Control": "no-store"})
