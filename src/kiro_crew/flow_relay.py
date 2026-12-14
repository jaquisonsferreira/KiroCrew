from __future__ import annotations

import asyncio
import base64
import hmac
import json
import logging
import os
import re
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

import aiohttp
from aiohttp import web

from kiro_crew.config.paths import config_dir
from kiro_crew.event_flows import Flows, Invalid, MissingFlow, bounded, obj, verify
from kiro_crew.secrets import SecretVault

logger = logging.getLogger(__name__)
LIMIT = 262144


def setting(name: str) -> str:
    value = SecretVault(config_dir()).get(name)
    return value.reveal().strip() if value else ""


def relay(path: Path, token: str, secret: str) -> web.Application:
    if len(token) < 32 or not token.isascii() or not secret:
        raise Invalid
    with closing(sqlite3.connect(path)) as db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS queue(id INTEGER PRIMARY KEY AUTOINCREMENT,created REAL,delivery TEXT UNIQUE,data TEXT)"
        )
    path.chmod(0o600)
    app = web.Application(client_max_size=LIMIT + 1)

    async def receive(request: web.Request) -> web.Response:
        if request.content_type != "application/json" or request.headers.get(
            "Content-Encoding"
        ):
            raise web.HTTPBadRequest()
        raw = await request.read()
        target = request.match_info.get("target", "")
        key = os.environ.get("FLOW_HOOK_" + target, "") if target else secret
        signature = request.headers.get(
            "X-Kiro-Signature" if target else "X-Hub-Signature-256", ""
        )
        if not key or not verify(key, raw, signature):
            raise web.HTTPUnauthorized()
        try:
            body = json.loads(raw)
        except (ValueError, RecursionError) as exc:
            raise web.HTTPBadRequest() from exc
        kind = "" if target else request.headers.get("X-GitHub-Event", "")
        delivery = (
            obj(body).get("id")
            if target
            else request.headers.get("X-GitHub-Delivery", "")
        )
        if (
            not isinstance(body, dict)
            or not bounded(delivery, 160, True)
            or not bounded(kind, 80)
        ):
            raise web.HTTPBadRequest()
        data = json.dumps(
            dict(
                raw=base64.b64encode(raw).decode(),
                signature=signature,
                kind=kind,
                delivery=delivery,
                target=target,
            )
        )
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("DELETE FROM queue WHERE created<?", (time.time() - 86400,))
            if db.execute("SELECT count(*) FROM queue").fetchone()[0] >= 1000:
                raise web.HTTPTooManyRequests()
            db.execute(
                "INSERT OR IGNORE INTO queue(created,delivery,data) VALUES(?,?,?)",
                (time.time(), target + ":" + delivery, data),
            )
        return web.Response(status=202)

    async def queue(request: web.Request) -> web.Response:
        if not hmac.compare_digest(
            request.headers.get("Authorization", "").encode(),
            ("Bearer " + token).encode(),
        ):
            raise web.HTTPUnauthorized()
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("DELETE FROM queue WHERE created<?", (time.time() - 86400,))
            if request.method == "DELETE":
                db.execute("DELETE FROM queue WHERE id=?", (request.match_info["id"],))
            else:
                row = db.execute(
                    "SELECT id,data FROM queue ORDER BY id LIMIT 1"
                ).fetchone()
                if row:
                    return web.json_response(
                        json.loads(row[1]) | {"id": row[0]},
                        headers={"Cache-Control": "no-store"},
                    )
        return web.Response(status=204)

    app.router.add_post("/github", receive)
    app.router.add_post("/hooks/{target:[0-9a-f]{32}}", receive)
    app.router.add_get("/queue", queue)
    app.router.add_delete("/queue/{id:[0-9]+}", queue)
    return app


def dispatch(db: Flows, envelope: dict, secret: str) -> None:
    raw = base64.b64decode(envelope["raw"], validate=True)
    target = envelope.get("target")
    if target:
        if not isinstance(target, str) or not re.fullmatch("[0-9a-f]{32}", target):
            raise Invalid
        try:
            flow, secret = db.lookup(target)
        except MissingFlow:
            logger.warning("workflow_relay_target_deleted", extra={"flow_id": target})
            return
        if flow["source"] != "webhook":
            logger.warning("workflow_relay_target_changed", extra={"flow_id": target})
            return
    if len(raw) > LIMIT or not secret:
        raise Invalid
    if not verify(secret, raw, envelope["signature"]):
        if target:
            logger.warning(
                "workflow_relay_hook_signature_rejected", extra={"flow_id": target}
            )
            return
        raise Invalid
    body = json.loads(raw)
    if not isinstance(body, dict):
        raise Invalid
    if target:
        db.enqueue(target, body, "", body.get("id"), flow["revision"])
        return
    installation = str(obj(body.get("installation")).get("id"))
    repo = obj(body.get("repository")).get("full_name")
    if not isinstance(repo, str):
        return
    for item in db.snapshot()["flows"]:
        if (
            item["source"] == "githubApp"
            and item["installation"] == installation
            and repo.lower() in [r.lower() for r in item["repos"]]
        ):
            db.enqueue(
                item["id"],
                body,
                envelope["kind"],
                envelope["delivery"],
                item["revision"],
            )


def config() -> dict:
    url = setting("FLOW_RELAY_URL").rstrip("/")
    if url:
        parts = urlsplit(url)
        if (
            parts.scheme != "https"
            or not parts.hostname
            or parts.username
            or parts.password
            or parts.query
            or parts.fragment
        ):
            raise Invalid
    slug = setting("FLOW_GITHUB_SLUG")
    return dict(
        url=url,
        install="https://github.com/apps/" + slug + "/installations/new"
        if re.fullmatch("[a-zA-Z0-9-]+", slug)
        else "",
    )


async def read_envelope(stream: aiohttp.StreamReader) -> dict:
    raw = bytearray()
    async for chunk in stream.iter_chunked(16384):
        raw.extend(chunk)
        if len(raw) > 2 * LIMIT:
            raise Invalid
    envelope = json.loads(raw)
    if type(obj(envelope).get("id")) is not int:
        raise Invalid
    return envelope


async def poll_relay(db: Flows) -> float:
    url = (await asyncio.to_thread(config))["url"]
    if not url:
        return 60
    token = await asyncio.to_thread(setting, "FLOW_RELAY_TOKEN")
    secret = await asyncio.to_thread(setting, "FLOW_GITHUB_SECRET")
    if not token:
        raise Invalid
    async with aiohttp.ClientSession(
        headers={"Authorization": "Bearer " + token},
        timeout=aiohttp.ClientTimeout(total=15),
    ) as client:
        async with client.get(url + "/queue", allow_redirects=False) as res:
            if res.status == 204:
                return 5
            if res.status != 200:
                raise Invalid
            envelope = await read_envelope(res.content)
        await asyncio.to_thread(dispatch, db, envelope, secret)
        async with client.delete(
            url + "/queue/" + str(envelope["id"]), allow_redirects=False
        ) as ack:
            if ack.status != 204:
                raise Invalid
    return 0.1


async def watch(db: Flows) -> None:
    from kiro_crew.dashboard.handlers.event_flows import enabled

    while True:
        try:
            delay = await poll_relay(db) if await asyncio.to_thread(enabled) else 15
        except Exception as exc:
            logger.warning(
                "workflow_relay_unavailable", extra={"reason": type(exc).__name__}
            )
            delay = 30
        await asyncio.sleep(delay)


def app_token() -> str:
    import jwt

    now = int(time.time())
    issuer = setting("FLOW_GITHUB_CLIENT_ID")
    key = setting("FLOW_GITHUB_PRIVATE_KEY")
    if not issuer or not key:
        raise Invalid
    return jwt.encode(
        {"iat": now - 60, "exp": now + 480, "iss": issuer}, key, algorithm="RS256"
    )


async def repositories(installation: object, page: object) -> dict:
    if (
        not isinstance(installation, str)
        or not re.fullmatch("[1-9][0-9]{0,17}", installation)
        or type(page) is not int
        or not 1 <= page <= 1000
    ):
        raise Invalid
    token = await asyncio.to_thread(app_token)
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=20)) as client:
        async with client.post(
            "https://api.github.com/app/installations/"
            + installation
            + "/access_tokens",
            headers={"Authorization": "Bearer " + token},
            json={"permissions": {"metadata": "read"}},
            allow_redirects=False,
        ) as res:
            if res.status != 201:
                raise Invalid
            access = (await res.json())["token"]
        async with client.get(
            "https://api.github.com/installation/repositories",
            params={"per_page": 100, "page": page},
            headers={"Authorization": "Bearer " + access},
            allow_redirects=False,
        ) as res:
            if res.status != 200:
                raise Invalid
            result = await res.json()
    return {
        "repositories": [r["full_name"] for r in result["repositories"]],
        "more": page * 100 < result["total_count"],
    }


if __name__ == "__main__":
    web.run_app(
        relay(
            Path(os.environ.get("FLOW_RELAY_DB", "relay.sqlite")),
            os.environ["FLOW_RELAY_TOKEN"],
            os.environ["FLOW_GITHUB_SECRET"],
        ),
        host="127.0.0.1",
        port=8787,
        access_log=None,
    )
