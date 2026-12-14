from __future__ import annotations

import asyncio
import hashlib
import re
import time
from urllib.parse import urlencode

from kiro_crew import composio_apps as apps

_cache: tuple[bytes, float, list[dict]] | None = None
_loading = asyncio.Lock()


def _item(raw: dict) -> dict | None:
    slug = raw.get("slug")
    if (
        not isinstance(slug, str)
        or not re.fullmatch("[a-z0-9_]{1,128}", slug)
        or raw.get("is_local_toolkit")
    ):
        return None
    meta = raw.get("meta") or {}
    logo = "https://logos.composio.dev/api/" + slug
    return {
        "app": slug,
        "name": str(raw.get("name") or slug)[:128],
        "description": str(meta.get("description") or "")[:450],
        "logo": logo if meta.get("logo") == logo else "",
        "noAuth": raw.get("no_auth") is True,
        "customOAuth": raw.get("auth_schemes") == ["OAUTH2"]
        and raw.get("composio_managed_auth_schemes") == []
        and not raw.get("no_auth"),
    }


async def list_apps() -> dict:
    global _cache
    key = await asyncio.to_thread(apps.project_key)
    if not key:
        raise apps.Refused
    fingerprint = hashlib.sha256(key.encode()).digest()
    async with _loading:
        if _cache and _cache[0] == fingerprint and _cache[1] > time.monotonic():
            return {"apps": _cache[2]}
        params = {"type": "native", "limit": "1000", "include_deprecated": "false"}
        entries = {}
        seen = set()
        while True:
            page = await apps.remote("GET", "/toolkits?" + urlencode(params))
            if not isinstance(page.get("items"), list):
                raise apps.Unavailable
            for raw in page["items"]:
                item = _item(raw)
                if item:
                    entries[item["app"]] = item
            cursor = page.get("next_cursor")
            if not cursor:
                break
            if not isinstance(cursor, str) or cursor in seen or len(seen) >= 30:
                raise apps.Unavailable
            seen.add(cursor)
            params["cursor"] = cursor
        rows = list(entries.values())
        _cache = fingerprint, time.monotonic() + 600, rows
        return {"apps": rows}


async def list_tools(app: str, search: str, cursor: str, *, limit: int = 25) -> dict:
    state = await asyncio.to_thread(apps._load)
    if app not in state["apps"] or len(search) > 128 or len(cursor) > 2048:
        raise apps.Refused
    params = {"toolkit_slug": app, "include_deprecated": "false", "limit": str(limit)}
    if search.strip():
        params["query"] = search.strip()
    if cursor:
        params["cursor"] = cursor
    page = await apps.remote("GET", "/tools?" + urlencode(params))
    if not isinstance(page.get("items"), list):
        raise apps.Unavailable
    tools = []
    for row in page["items"]:
        if not isinstance(row, dict):
            raise apps.Unavailable
        slug = row.get("slug")
        if valid_tool(row, app, slug):
            tools.append(
                {
                    "slug": slug,
                    "name": str(row.get("name") or slug)[:200],
                    "readOnly": tool_level(row) == "read",
                    "level": tool_level(row),
                }
            )
    return {"tools": tools, "cursor": page.get("next_cursor") or ""}


def valid_tool(row: dict, app: str, tool: object) -> bool:
    return bool(
        isinstance(tool, str)
        and re.fullmatch("[A-Za-z0-9_-]{1,256}", tool)
        and row.get("slug") == tool
        and (row.get("toolkit") or {}).get("slug") == app
        and not row.get("is_deprecated")
    )


async def select(state: dict, app: str, entry: dict, body: dict) -> None:
    who, tool, enabled = body.get("target"), body.get("tool"), body.get("enabled")
    if (
        not isinstance(who, str)
        or not isinstance(enabled, bool)
        or not isinstance(tool, str)
        or not re.fullmatch("[A-Za-z0-9_-]{1,256}", tool)
    ):
        raise apps.Refused
    selected = entry.setdefault("selected", {})
    actions = apps._actions(app, entry, who)
    if enabled:
        if (
            who not in await asyncio.to_thread(apps.targets)
            or await apps._account(state, app, entry) != "active"
            or len(actions) >= 100
        ):
            raise apps.Refused
        schema = await apps.remote("GET", "/tools/" + tool)
        if not valid_tool(schema, app, tool):
            raise apps.Refused
        if tool not in actions:
            actions.append(tool)
    elif tool in actions:
        actions.remove(tool)
    entry["grants"].pop(who, None)
    if actions:
        selected[who] = actions
    else:
        selected.pop(who, None)


async def oauth_config(app: str) -> str:
    params = {"toolkit_slug": app, "limit": "100"}
    seen = set()
    while True:
        page = await apps.remote("GET", "/auth_configs?" + urlencode(params))
        if not isinstance(page.get("items"), list):
            raise apps.Unavailable
        for item in page["items"]:
            if (
                (item.get("toolkit") or {}).get("slug") == app
                and item.get("status") == "ENABLED"
                and item.get("auth_scheme") == "OAUTH2"
                and item.get("is_enabled_for_tool_router") is not False
                and item.get("is_composio_managed") is not True
            ):
                return apps._id(item.get("id"), "ac_")
        cursor = page.get("next_cursor")
        if not cursor:
            raise apps.OAuthSetupRequired
        if not isinstance(cursor, str) or cursor in seen or len(seen) >= 30:
            raise apps.Unavailable
        seen.add(cursor)
        params["cursor"] = cursor


def tool_level(row: dict) -> str:
    tags = row.get("tags")
    if not isinstance(tags, list):
        return "custom"
    if "destructiveHint" in tags:
        return "full"
    writable = "createHint" in tags or "updateHint" in tags
    if "readOnlyHint" in tags:
        return "custom" if writable else "read"
    return "write" if writable else "custom"


def includes(mode: str, level: str) -> bool:
    return level in {
        "read": ("read",),
        "write": ("read", "write"),
        "full": ("read", "write", "full"),
    }.get(mode, ())


async def access_tools(app: str) -> list[dict]:
    cursor = ""
    seen = set()
    tools = {}
    while True:
        page = await list_tools(app, "", cursor, limit=100)
        for item in page["tools"]:
            if item["slug"] in tools and tools[item["slug"]] != item:
                raise apps.Unavailable
            tools[item["slug"]] = item
        cursor = page["cursor"]
        if not cursor:
            return list(tools.values())
        if not isinstance(cursor, str) or cursor in seen or len(seen) >= 60:
            raise apps.Unavailable
        seen.add(cursor)


async def apply_access(state: dict, app: str, entry: dict, permissions: object) -> None:
    if not isinstance(permissions, dict):
        raise apps.Refused
    targets = await asyncio.to_thread(apps.targets)
    catalog = None
    for who, change in permissions.items():
        if who not in targets or not isinstance(change, dict):
            raise apps.Refused
        mode = change.get("mode")
        default = change.get("default")
        if not isinstance(default, bool) or mode not in (
            "keep",
            "off",
            "read",
            "write",
            "full",
            "custom",
        ):
            raise apps.Refused
        if mode == "keep":
            if default and (
                not apps._actions(app, entry, who)
                or await apps._account(state, app, entry) != "active"
            ):
                raise apps.Refused
        else:
            actions = []
            if mode != "off":
                if catalog is None:
                    if await apps._account(state, app, entry) != "active":
                        raise apps.Refused
                    catalog = {
                        item["slug"]: item["level"] for item in await access_tools(app)
                    }
                if mode == "custom":
                    actions = change.get("tools")
                    if (
                        not isinstance(actions, list)
                        or not all(
                            isinstance(value, str) and value in catalog
                            for value in actions
                        )
                        or len(set(actions)) != len(actions)
                    ):
                        raise apps.Refused
                else:
                    actions = [
                        slug for slug, level in catalog.items() if includes(mode, level)
                    ]
                if not actions:
                    raise apps.Refused
            entry["grants"].pop(who, None)
            entry.setdefault("profiles", {}).pop(who, None)
            entry.setdefault("selected", {}).pop(who, None)
            if actions:
                entry["profiles"][who] = mode
                entry["selected"][who] = actions
        if default and mode == "off":
            raise apps.Refused
        for other in state["apps"][app]["accounts"]:
            if (default or other is entry) and who in other["defaults"]:
                other["defaults"].remove(who)
        if default:
            entry["defaults"].append(who)
