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


async def list_tools(app: str, search: str, cursor: str) -> dict:
    state = await asyncio.to_thread(apps._load)
    if app not in state["apps"] or len(search) > 128 or len(cursor) > 2048:
        raise apps.Refused
    params = {"toolkit_slug": app, "include_deprecated": "false", "limit": "25"}
    if search.strip():
        params["query"] = search.strip()
    if cursor:
        params["cursor"] = cursor
    page = await apps.remote("GET", "/tools?" + urlencode(params))
    tools = []
    for row in page.get("items", []):
        slug = row.get("slug")
        if valid_tool(row, app, slug):
            tools.append(
                {
                    "slug": slug,
                    "name": str(row.get("name") or slug)[:200],
                    "readOnly": "readOnlyHint" in (row.get("tags") or []),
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
