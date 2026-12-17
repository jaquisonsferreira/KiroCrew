from __future__ import annotations

import asyncio
import logging
import time

from aiohttp import web

from kiro_crew import bot_desktop as desk
from kiro_crew import bot_permissions, desktop_feed
from kiro_crew.composio_apps import Refused
from kiro_crew.computer_use.enable_state import locked_by_policy
from kiro_crew.dashboard.error_response import coded_error
from kiro_crew.dashboard.handlers._shared import read_bounded_json
from kiro_crew.dashboard.handlers.acp_backend_status import _deny_non_owner
from kiro_crew.dashboard.handlers.composio import target
from kiro_crew.dashboard.handlers.source_providers import (
    is_host_owner_dashboard_request,
)
from kiro_crew.dashboard.origin import check_origin
from kiro_crew.member_memory_auth import session_key_is_attested

logger = logging.getLogger(__name__)
_machines: dict[str, desk.Desktop] = {}


async def api_desktop_tool(request: web.Request) -> web.Response:
    key = request.headers.get("X-Session-Key", "").strip()
    if (
        request.get("internal_auth") is not True
        or request.get("app")
        or not key
        or not await asyncio.to_thread(session_key_is_attested, request, key)
    ):
        return coded_error("session_unattested", status=403)
    try:
        who = await asyncio.to_thread(target, request.app["state"], key)
    except Refused:
        who = ""
    if not who.startswith("bot:"):
        return coded_error("bot_required", status=403)
    return await _respond(request, who[4:])


async def api_bot_computer(request: web.Request) -> web.Response:
    denial = await _deny_non_owner(request, operation="bot_computer")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request):
        return coded_error("owner_only", status=403)
    return await _respond(request)


async def _respond(request: web.Request, bot: str = "") -> web.Response:
    body, error = await read_bounded_json(request, max_bytes=8192)
    if error is not None:
        return error
    if not isinstance(body, dict) or not isinstance(body.get("op"), str):
        return coded_error("invalid_operation", status=400)
    owner = not bot
    try:
        if owner:
            name = body.pop("name", None)
            bots, _ = await asyncio.to_thread(bot_permissions.catalog)
            bot = next((slug for slug, label in bots.items() if name == label), "")
            if not bot:
                raise desk.Invalid
        elif "name" in body or "bot" in body:
            raise desk.Denied
        if body["op"] != "stop" and await asyncio.to_thread(locked_by_policy):
            raise desk.Denied
        machine = _machines.setdefault(bot, desk.Desktop())
        result = await asyncio.to_thread(machine.handle, bot, body, owner)
        from kiro_crew.dashboard import flow_desktop

        flow_desktop.observe(
            request.app,
            bot,
            "" if owner else request.headers.get("X-Session-Key", "").strip(),
            body["op"],
            owner,
        )
        if body["op"] in ("start", "stop", "take", "release", "pause", "resume"):
            logger.info("bot_desktop_changed", extra={"bot_id": bot, "operation": body["op"]})
        return web.json_response(result, headers={"Cache-Control": "no-store"})
    except desk.Denied:
        return coded_error("desktop_unavailable_or_under_manual_control", status=403)
    except desk.Invalid:
        return coded_error("invalid_desktop_request", status=400)
    except (desk.Unavailable, OSError, ValueError):
        logger.warning("bot_desktop_unavailable", extra={"bot_id": bot, "operation": body["op"]})
        return coded_error("desktop_unavailable", status=503)


async def _watch_actions(ws: web.WebSocketResponse, machine: desk.Desktop, container: str) -> None:
    previous = None
    while not ws.closed and machine.container == container:
        marker = (machine.sequence, machine.manual, machine.paused)
        if marker != previous:
            snapshot = await asyncio.to_thread(machine.snapshot)
            if container != machine.container:
                break
            await ws.send_json({"state": snapshot, "now": int(time.time() * 1000)})
            previous = marker
        await asyncio.sleep(0.04)


async def _watch_frames(
    ws: web.WebSocketResponse, machine: desk.Desktop, container: str, quality: str
) -> None:
    async with desktop_feed.capture(machine) as process:
        while not ws.closed and machine.container == container:
            before = time.monotonic()
            window, png = await asyncio.wait_for(desktop_feed.frame(process), 10)
            if container != machine.container or ws.closed:
                return
            await ws.send_json({"window": window})
            await ws.send_bytes(png)
            ack = await ws.receive(timeout=12)
            if ack.type != web.WSMsgType.TEXT or ack.data != "next":
                return
            await asyncio.sleep(
                max(
                    0,
                    desktop_feed.period(machine, quality) - (time.monotonic() - before),
                )
            )


async def api_desktop_live(request: web.Request) -> web.StreamResponse:
    if not check_origin(request, require=True):
        return coded_error("invalid_origin", status=403)
    denial = await _deny_non_owner(request, operation="bot_computer_live")
    if denial is not None:
        return denial
    if not is_host_owner_dashboard_request(request) or await asyncio.to_thread(locked_by_policy):
        return coded_error("owner_only", status=403)
    bots, _ = await asyncio.to_thread(bot_permissions.catalog)
    bot = next((slug for slug, label in bots.items() if label == request.query.get("name")), "")
    machine = _machines.get(bot)
    quality = request.query.get("quality", "auto")
    if not machine or not machine.container or quality not in ("auto", "smooth", "eco"):
        return coded_error("desktop_unavailable", status=409)
    container = machine.container
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=64, compress=False)
    try:
        await asyncio.to_thread(machine.attach_viewer, container)
    except (desk.Denied, desk.Unavailable):
        return coded_error("desktop_unavailable", status=409)
    try:
        await ws.prepare(request)
    except BaseException:
        await asyncio.to_thread(machine.detach_viewer)
        raise
    actions = asyncio.create_task(_watch_actions(ws, machine, container))
    frames = asyncio.create_task(_watch_frames(ws, machine, container, quality))
    try:
        done, _ = await asyncio.wait({actions, frames}, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    except (OSError, asyncio.TimeoutError, ValueError, desk.Unavailable) as exc:
        logger.warning(
            "desktop_feed_interrupted",
            extra={"bot_id": bot, "reason": type(exc).__name__},
        )
    finally:
        for task in (actions, frames):
            if not task.done():
                task.cancel()
        await asyncio.gather(actions, frames, return_exceptions=True)
        await asyncio.to_thread(machine.detach_viewer)
        await ws.close()
    return ws
