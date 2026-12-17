from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from pathlib import Path
from urllib.parse import urlsplit

import aiohttp

from kiro_crew import members
from kiro_crew._ssl_compat import system_trust_context
from kiro_crew.atomic_write import atomic_write
from kiro_crew.config.loader import KiroCrewConfig
from kiro_crew.config.paths import config_dir
from kiro_crew.loop_lock import LoopBoundLock
from kiro_crew.secrets import SecretVault

CATALOG = {
    "gmail": ("Gmail", "GMAIL_FETCH_EMAILS", "GMAIL_CREATE_EMAIL_DRAFT"),
    "googlecalendar": (
        "Google Calendar",
        "GOOGLECALENDAR_EVENTS_LIST",
        "GOOGLECALENDAR_CREATE_EVENT",
    ),
    "googledrive": (
        "Google Drive",
        "GOOGLEDRIVE_LIST_FILES",
        "GOOGLEDRIVE_CREATE_FOLDER",
    ),
    "github": ("GitHub", "GITHUB_LIST_REPOSITORY_ISSUES", "GITHUB_CREATE_AN_ISSUE"),
    "slack": ("Slack", "SLACK_SEARCH_MESSAGES", "SLACK_SEND_MESSAGE"),
}
logger = logging.getLogger(__name__)
_changes = LoopBoundLock()


class Refused(Exception):
    pass


class OAuthSetupRequired(Exception):
    pass


class Unavailable(Exception):
    pass


def project_key() -> str:
    item = SecretVault(config_dir()).get("COMPOSIO_API_KEY")
    return item.reveal().strip() if item else ""


def targets() -> dict[str, str]:
    config = KiroCrewConfig.load()
    result = {"owner": ""}
    for name in config.agents:
        if members.is_dispatchable_member_name(name):
            try:
                result["bot:" + members.member_slug(name, config)] = name
            except members.MemberSlugError:
                logger.warning("composio_invalid_member")
    return result


def _path() -> Path:
    return config_dir() / "composio-apps.json"


def _signature(state: dict) -> str:
    key = SecretVault(config_dir()).derive_subkey("composio-app-grants-v1")
    return hmac.digest(key, json.dumps(state, sort_keys=True).encode(), "sha256").hex()


def _load() -> dict:
    try:
        state = json.loads(_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"user": "crew_" + uuid.uuid4().hex, "apps": {}}
    if (
        not isinstance(state, dict)
        or not isinstance(state.get("apps"), dict)
        or not isinstance(state.get("user"), str)
    ):
        raise Unavailable
    signature = state.pop("signature", None)
    if not isinstance(signature, str) or not hmac.compare_digest(signature, _signature(state)):
        raise Refused
    for app, entry in state["apps"].items():
        if "accounts" not in entry:
            name = entry.get("name", app)
            entry["alias"] = name
            entry["defaults"] = []
            state["apps"][app] = {"name": name, "accounts": [entry]}
    return state


def _save(state: dict) -> None:
    atomic_write(
        _path(),
        json.dumps({**state, "signature": _signature(state)}),
        restrict_to_owner=True,
        mode=0o600,
    )


async def remote(method: str, path: str, body: dict | None = None) -> dict:
    key = await asyncio.to_thread(project_key)
    if not key:
        raise Refused
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=20)) as client:
            async with client.request(
                method,
                "https://backend.composio.dev/api/v3.1" + path,
                headers={"x-api-key": key},
                json=body,
                allow_redirects=False,
                ssl=await asyncio.to_thread(system_trust_context),
            ) as response:
                if response.status == 404 and path.startswith("/connected_accounts/"):
                    return {}
                if not 200 <= response.status < 300:
                    endpoint = urlsplit(path).path
                    resource = (
                        "link"
                        if endpoint.endswith("/link")
                        else endpoint.lstrip("/").partition("/")[0]
                    )
                    logger.warning(
                        "composio_request_failed method=%s resource=%s status=%s",
                        method,
                        resource,
                        response.status,
                        extra={"http_status": response.status, "method": method},
                    )
                    raise Unavailable
                if method == "DELETE":
                    return {}
                data = bytearray()
                async for chunk in response.content.iter_chunked(65536):
                    data.extend(chunk)
                    if len(data) > 4_194_304:
                        raise Unavailable
                result = json.loads(data)
                if not isinstance(result, dict):
                    raise Unavailable
                return result
    except (aiohttp.ClientError, TimeoutError, ValueError) as exc:
        raise Unavailable from exc


def _id(value: object, prefix: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(prefix + r"[a-zA-Z0-9_-]{1,150}", value):
        raise Refused
    return value


def _key(entry: dict) -> str:
    return hashlib.sha256(entry["account"].encode()).hexdigest()[:24]


def _alias(value: object, accounts: list[dict], current: dict | None = None) -> str:
    if not isinstance(value, str) or not value.isprintable():
        raise Refused
    alias = value.strip()
    if not 1 <= len(alias) <= 64 or any(
        item is not current and item["alias"].casefold() == alias.casefold() for item in accounts
    ):
        raise Refused
    return alias


def _pick(accounts: list[dict], body: dict) -> dict:
    for entry in accounts:
        if _key(entry) == body.get("account"):
            return entry
    raise Refused


async def _account(state: dict, app: str, entry: dict) -> str:
    account = _id(entry["account"], "ca_")
    info = await remote("GET", "/connected_accounts/" + account)
    if not info:
        return "missing"
    if (
        info.get("user_id") != state["user"]
        or info.get("id") != account
        or info.get("toolkit", {}).get("slug") != app
    ):
        raise Refused
    if info.get("status") == "ACTIVE" and not info.get("is_disabled"):
        return "active"
    return "pending" if info.get("status") in ("INITIATED", "INITIALIZING") else "inactive"


async def status() -> dict:
    configured = bool(await asyncio.to_thread(project_key))
    state = await asyncio.to_thread(_load)

    limit = asyncio.Semaphore(6)

    async def describe(app: str, entry: dict) -> dict:
        try:
            async with limit:
                current = await _account(state, app, entry) if configured else "unavailable"
        except (Refused, Unavailable):
            current = "unavailable"
        return {
            "id": _key(entry),
            "alias": entry["alias"],
            "status": current,
            "grants": entry["grants"],
            "selected": entry.get("selected", {}),
            "profiles": entry.get("profiles", {}),
            "defaults": entry["defaults"],
        }

    async def row(app: str) -> dict:
        group = state["apps"].get(app, {})
        name, *tools = CATALOG.get(app, (group.get("name", app),))
        accounts = await asyncio.gather(
            *(describe(app, entry) for entry in group.get("accounts", []))
        )
        states = {item["status"] for item in accounts}
        current = next(
            (
                value
                for value in ("active", "pending", "unavailable", "inactive", "missing")
                if value in states
            ),
            "off",
        )
        return {
            "app": app,
            "name": name,
            "tools": tools,
            "accounts": accounts,
            "status": current,
            "grants": {},
        }

    return {
        "configured": configured,
        "targets": await asyncio.to_thread(targets),
        "apps": await asyncio.gather(
            *(row(app) for app in dict.fromkeys([*state["apps"], *CATALOG]))
        ),
    }


async def change(body: dict) -> dict:
    from kiro_crew import composio_catalog

    app = body.get("app")
    action = body.get("action")
    if not isinstance(app, str) or not re.fullmatch("[a-z0-9_]{1,128}", app):
        raise Refused
    async with _changes:
        state = await asyncio.to_thread(_load)
        entries = state["apps"]
        result = {}
        accounts = entries.get(app, {}).get("accounts", [])
        if action == "connect":
            if len(accounts) >= 10 or (accounts and "alias" not in body):
                raise Refused
            name = CATALOG[app][0] if app in CATALOG else app
            payload = {
                "user_id": state["user"],
                "toolkits": {"enable": [app]},
                "multi_account": {
                    "enable": True,
                    "require_explicit_selection": True,
                    "max_accounts_per_toolkit": 10,
                },
            }
            if app not in CATALOG:
                catalog = await composio_catalog.list_apps()
                listing = next((row for row in catalog["apps"] if row["app"] == app), None)
                if not listing or listing["noAuth"]:
                    raise Refused
                name = listing["name"]
                if listing.get("customOAuth"):
                    payload["auth_configs"] = {app: await composio_catalog.oauth_config(app)}
            alias = _alias(body.get("alias", name[:64]), accounts)
            session = await remote("POST", "/tool_router/session", payload)
            sid = _id(session.get("session_id"), "trs_")
            link = await remote("POST", f"/tool_router/session/{sid}/link", {"toolkit": app})
            url = link.get("redirect_url")
            if (
                not isinstance(url, str)
                or urlsplit(url).scheme != "https"
                or urlsplit(url).netloc != "connect.composio.dev"
            ):
                raise Refused
            account = _id(link.get("connected_account_id"), "ca_")
            if any(item["account"] == account for item in accounts):
                raise Refused
            entry: dict = {"account": account, "alias": alias, "grants": {}, "defaults": []}
            entries.setdefault(app, {"name": name, "accounts": []})["accounts"].append(entry)
            result = {"url": url, "account": _key(entry)}
        else:
            entry = _pick(accounts, body)
            who = body.get("target")
            if action == "disconnect":
                if await _account(state, app, entry) != "missing":
                    await remote("DELETE", "/connected_accounts/" + entry["account"])
                accounts.remove(entry)
                if not accounts:
                    del entries[app]
            elif action == "access":
                if "alias" in body:
                    entry["alias"] = _alias(body["alias"], accounts, entry)
                await composio_catalog.apply_access(state, app, entry, body.get("permissions"))
            elif action == "rename":
                entry["alias"] = _alias(body.get("alias"), accounts, entry)
            elif not isinstance(who, str):
                raise Refused
            elif action == "select":
                entry.get("profiles", {}).pop(who, None)
                await composio_catalog.select(state, app, entry, body)
            elif action == "grant":
                entry.get("profiles", {}).pop(who, None)
                mode = body.get("mode")
                entry.get("selected", {}).pop(who, None)
                if mode == "off":
                    entry["grants"].pop(who, None)
                elif (
                    mode in ("read", "write")
                    and app in CATALOG
                    and who in await asyncio.to_thread(targets)
                    and await _account(state, app, entry) == "active"
                ):
                    entry["grants"][who] = mode
                else:
                    raise Refused
            elif action == "default" and isinstance(body.get("enabled"), bool):
                if body["enabled"]:
                    if (
                        not _actions(app, entry, who)
                        or who not in await asyncio.to_thread(targets)
                        or await _account(state, app, entry) != "active"
                    ):
                        raise Refused
                    for other in accounts:
                        if who in other["defaults"]:
                            other["defaults"].remove(who)
                    entry["defaults"].append(who)
                elif who in entry["defaults"]:
                    entry["defaults"].remove(who)
            else:
                raise Refused
            if isinstance(who, str) and who in entry["defaults"] and not _actions(app, entry, who):
                entry["defaults"].remove(who)
        await asyncio.to_thread(_save, state)
        return result


def _actions(app: str, entry: dict, who: str) -> list[str]:
    mode = entry["grants"].get(who)
    if app in CATALOG and mode in ("read", "write"):
        return list(CATALOG[app][1 : 2 if mode == "read" else 3])
    return list(entry.get("selected", {}).get(who, []))


def flow_catalog(bots: set[str]) -> list[dict]:
    try:
        state = _load()
    except (Refused, Unavailable, OSError, ValueError) as exc:
        logger.warning("flow_catalog_unavailable", extra={"reason": type(exc).__name__})
        return []
    return [
        dict(bot=bot, app=app, alias=entry["alias"], id=_key(entry), tools=tools)
        for app, group in state["apps"].items()
        for entry in group["accounts"]
        for bot in sorted(bots)
        if (tools := _actions(app, entry, "bot:" + bot))
    ]


class ReviewRequired(Refused):
    pass


def flow_offer(schema: dict) -> dict | None:
    from kiro_crew.composio_catalog import tool_level

    app = (schema.get("toolkit") or {}).get("slug")
    tool = schema.get("slug")
    level = tool_level(schema)
    if not schema.get("version") or schema.get("is_deprecated"):
        return None
    if app in CATALOG and tool == CATALOG[app][1] and level == "read":
        mode = "read"
    elif app == "gmail" and tool == "GMAIL_CREATE_EMAIL_DRAFT" and level == "write":
        mode = "draft"
    else:
        return None
    encoded = json.dumps(
        [app, tool, mode, schema["version"], schema.get("input_parameters"), schema.get("tags")],
        sort_keys=True,
    )
    return {"mode": mode, "fingerprint": hashlib.sha256(encoded.encode()).hexdigest()}


async def invoke(
    who: str,
    body: dict,
    *,
    expected_account: str = "",
    automatic: dict | None = None,
    before_send: Callable[[], Awaitable[None]] | None = None,
) -> dict:
    from kiro_crew import composio_catalog

    if who not in await asyncio.to_thread(targets) or body.keys() - {
        "app",
        "tool",
        "arguments",
        "account",
    }:
        raise Refused
    state = await asyncio.to_thread(_load)
    allowed = {}
    visible: dict[str, list[dict]] = {}
    for slug, group in state["apps"].items():
        for item in group["accounts"]:
            actions = _actions(slug, item, who)
            if actions:
                visible.setdefault(slug, []).append(item)
                allowed.update(dict.fromkeys(actions, slug))
    if "app" in body:
        app = body["app"]
        if len(body) != 1 or not isinstance(app, str) or not re.fullmatch("[a-z0-9_]{1,128}", app):
            raise Refused
        if app in visible:
            return {
                "tools": [slug for slug, source in allowed.items() if source == app],
                "status": "granted",
            }
        for item in state["apps"].get(app, {}).get("accounts", []):
            if await _account(state, app, item) == "active":
                return {
                    "tools": [],
                    "status": "access_required",
                    "configure": "/settings/connections#composio-" + _key(item),
                }
        return {
            "tools": [],
            "status": "not_connected",
            "configure": "/settings/connections",
        }
    if not body:
        listing: dict = {"tools": list(allowed)}
        choices = {
            slug: [
                {
                    "alias": item["alias"],
                    "default": who in item["defaults"],
                    "tools": _actions(slug, item, who),
                }
                for item in entries
            ]
            for slug, entries in visible.items()
            if len(state["apps"][slug]["accounts"]) > 1
        }
        if choices:
            listing["accounts"] = choices
        return listing
    tool = body.get("tool")
    if not isinstance(tool, str) or tool not in allowed:
        raise Refused
    app = allowed[tool]
    candidates = visible[app]
    if "account" in body:
        entry = next((item for item in candidates if item["alias"] == body["account"]), None)
    elif len(candidates) == 1:
        entry = candidates[0]
    else:
        entry = next((item for item in candidates if who in item["defaults"]), None)
        if entry is None:
            return {
                "error": "account_required",
                "accounts": [
                    item["alias"] for item in candidates if tool in _actions(app, item, who)
                ],
            }
    if (
        not entry
        or (expected_account and _key(entry) != expected_account)
        or tool not in _actions(app, entry, who)
        or await _account(state, app, entry) != "active"
    ):
        raise Refused
    schema = await remote("GET", "/tools/" + tool)
    if (
        not composio_catalog.valid_tool(schema, app, tool)
        or not schema.get("version")
        or schema.get("is_deprecated")
    ):
        raise Unavailable
    profile = entry.get("profiles", {}).get(who)
    if (
        profile
        and profile != "custom"
        and not composio_catalog.includes(profile, composio_catalog.tool_level(schema))
    ):
        raise Refused
    if "arguments" not in body:
        response = {"tool": tool, "input": schema.get("input_parameters")}
        if expected_account:
            response["offer"] = flow_offer(schema)
        return response
    if automatic is not None and (
        not expected_account or not before_send or automatic != flow_offer(schema)
    ):
        raise ReviewRequired
    args = body["arguments"]
    if not isinstance(args, dict) or len(json.dumps(args)) > 65536:
        raise Refused
    if before_send:
        await before_send()
    latest = await asyncio.to_thread(_load)
    if latest != state:
        raise Refused
    result = await remote(
        "POST",
        "/tools/execute/" + tool,
        {
            "user_id": state["user"],
            "connected_account_id": entry["account"],
            "version": schema["version"],
            "arguments": args,
        },
    )
    logger.info(
        "composio_execution",
        extra={
            "tool": tool,
            "target_id": who,
            "account_ref": _key(entry),
            "success": result.get("successful") is True,
        },
    )
    if result.get("successful") is not True:
        raise Unavailable
    return {"data": result.get("data")}


async def flow_triggers(app: str) -> list[dict]:
    from urllib.parse import urlencode

    items = []
    params = {"toolkit_slugs": app, "limit": 50}
    for _ in range(10):
        result = await remote("GET", "/triggers_types?" + urlencode(params))
        for row in result.get("items", []):
            if row.get("toolkit", {}).get("slug") != app or not re.fullmatch(
                "[a-zA-Z0-9_-]{1,180}", row.get("slug", "")
            ):
                continue
            schema = row.get("config") or {}
            if not isinstance(schema, dict):
                continue
            if "properties" not in schema:
                schema = {
                    "properties": schema,
                    "required": [
                        key
                        for key, value in schema.items()
                        if isinstance(value, dict) and value.get("required") is True
                    ],
                }
            items.append(dict(slug=row["slug"], name=row.get("name") or row["slug"], schema=schema))
        if not result.get("next_cursor"):
            break
        params["cursor"] = result["next_cursor"]
    return items


async def configure_trigger(
    app: str, account: str, bot: str, event: str, config: dict, url: str
) -> dict:
    state = await asyncio.to_thread(_load)
    entry = next(
        (
            item
            for item in state["apps"].get(app, {}).get("accounts", [])
            if _key(item) == account and _actions(app, item, "bot:" + bot)
        ),
        None,
    )
    if not entry or await _account(state, app, entry) != "active":
        raise Refused
    trigger = next((row for row in await flow_triggers(app) if row["slug"] == event), None)
    if not trigger:
        raise Refused
    schema = trigger["schema"]
    if (
        not isinstance(config, dict)
        or len(json.dumps(config)) > 16000
        or config.keys() - schema["properties"].keys()
        or any(key not in config or config[key] in ("", None) for key in schema.get("required", []))
    ):
        raise Refused
    if state != await asyncio.to_thread(_load):
        raise Refused
    result = await remote(
        "POST",
        "/trigger_instances/" + event + "/upsert",
        dict(
            connected_account_id=entry["account"],
            user_id=state["user"],
            trigger_config=config,
            egress_url=url,
        ),
    )
    if not result.get("trigger_id"):
        raise Unavailable
    return {"status": "configured"}
