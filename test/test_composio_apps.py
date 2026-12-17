import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from kiro_crew import composio_apps as apps
from kiro_crew import members
from kiro_crew.dashboard.handlers import composio as routes


@pytest.mark.parametrize(
    ("path", "resource"),
    [
        ("/tool_router/session/example/link?target=example", "link"),
        ("/connected_accounts/example?next=/link", "connected_accounts"),
        ("/tools?cursor=example", "tools"),
    ],
)
def test_remote_error_logs_only_the_resource_without_identifiers_or_query(
    monkeypatch, caplog, path, resource
):
    session = MagicMock()
    response = MagicMock()
    response.__aenter__.return_value = SimpleNamespace(status=503)
    session.return_value.__aenter__.return_value = MagicMock(
        request=MagicMock(return_value=response)
    )
    monkeypatch.setattr(apps.aiohttp, "ClientSession", session)
    monkeypatch.setattr(apps, "project_key", lambda: "mock-value")
    monkeypatch.setattr(apps, "system_trust_context", lambda: None)

    with pytest.raises(apps.Unavailable):
        asyncio.run(apps.remote("GET", path))

    messages = [record.getMessage() for record in caplog.records if record.name == apps.__name__]
    assert messages == [f"composio_request_failed method=GET resource={resource} status=503"]


@pytest.fixture
def service(tmp_path, monkeypatch):
    monkeypatch.setattr(apps, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(apps, "project_key", lambda: "mock-value")
    monkeypatch.setattr(apps, "targets", lambda: {"owner": "", "bot:one": "One"})
    remote = AsyncMock(
        side_effect=[
            {"session_id": "trs_mock"},
            {
                "connected_account_id": "ca_mock",
                "redirect_url": "https://connect.composio.dev/link/mock",
                "link_token": "private",
            },
        ]
    )
    monkeypatch.setattr(apps, "remote", remote)
    reply = asyncio.run(apps.change({"action": "connect", "app": "gmail"}))
    assert reply["url"] == "https://connect.composio.dev/link/mock" and reply["account"]
    user = remote.await_args_list[0].args[2]["user_id"]
    active = {
        "id": "ca_mock",
        "user_id": user,
        "status": "ACTIVE",
        "toolkit": {"slug": "gmail"},
        "data": {"token": "private"},
    }
    remote.side_effect = None
    remote.return_value = active
    return remote


def first_account(app):
    return apps._key(apps._load()["apps"][app]["accounts"][0])


def grant(mode):
    return asyncio.run(
        apps.change(
            {
                "action": "grant",
                "app": "gmail",
                "target": "bot:one",
                "mode": mode,
                "account": first_account("gmail"),
            }
        )
    )


def test_grants_are_explicit_scoped_and_revocable(service, tmp_path):
    call = {"tool": "GMAIL_FETCH_EMAILS", "arguments": {}}
    assert asyncio.run(apps.invoke("bot:one", {})) == {"tools": []}
    grant("read")
    assert asyncio.run(apps.invoke("bot:one", {})) == {"tools": ["GMAIL_FETCH_EMAILS"]}
    for who, body in [
        ("owner", call),
        ("bot:other", call),
        ("bot:one", {"tool": "GMAIL_CREATE_EMAIL_DRAFT"}),
        ("bot:one", {**call, "target": "owner"}),
    ]:
        with pytest.raises(apps.Refused):
            asyncio.run(apps.invoke(who, body))
    assert "private" not in json.dumps(asyncio.run(apps.status()))
    assert all("mock-value" not in f.read_text() for f in tmp_path.glob("*.json"))
    grant("write")
    assert "GMAIL_CREATE_EMAIL_DRAFT" in asyncio.run(apps.invoke("bot:one", {}))["tools"]
    grant("off")
    with pytest.raises(apps.Refused):
        asyncio.run(apps.invoke("bot:one", call))


def test_execution_pins_account_and_filters_response(service):
    grant("read")
    active = service.return_value
    tool = "GMAIL_FETCH_EMAILS"
    schema = {
        "toolkit": {"slug": "gmail"},
        "slug": tool,
        "version": "20261001_00",
        "input_parameters": {"type": "object"},
    }
    service.side_effect = [
        active,
        schema,
        {"successful": True, "data": {"count": 1}, "log_id": "private"},
    ]
    assert asyncio.run(apps.invoke("bot:one", {"tool": tool, "arguments": {}})) == {
        "data": {"count": 1}
    }
    assert service.await_args.args[2] == {
        "user_id": active["user_id"],
        "connected_account_id": "ca_mock",
        "version": schema["version"],
        "arguments": {},
    }
    service.side_effect = [{**active, "user_id": "other"}]
    with pytest.raises(apps.Refused):
        asyncio.run(apps.invoke("bot:one", {"tool": tool, "arguments": {}}))


def test_disconnect_removes_grants(service):
    grant("read")
    asyncio.run(
        apps.change({"action": "disconnect", "app": "gmail", "account": first_account("gmail")})
    )
    assert service.await_args.args[:2] == ("DELETE", "/connected_accounts/ca_mock")
    assert asyncio.run(apps.invoke("bot:one", {})) == {"tools": []}


def test_identity_is_bound_for_bot_chat_worker_and_owner(monkeypatch):
    slot = SimpleNamespace(_turn_owner_sent=True)
    state = SimpleNamespace(get_slot=lambda key: slot)
    monkeypatch.setattr(
        members,
        "member_identity_for_session",
        lambda key: {"slug": "one", "name": "One"} if key.endswith("one") else None,
    )
    monkeypatch.setattr(
        members,
        "crewmate_worker_member_id",
        lambda key: "one" if key.endswith("job") else "",
    )
    assert routes.target(state, "dashboard:member-one") == "bot:one"
    assert routes.target(state, "dashboard:job") == "bot:one"
    assert routes.target(state, "dashboard:main") == "owner"
    for key in ("dashboard:member-missing", "subagent:x", "channel:x"):
        with pytest.raises(apps.Refused):
            routes.target(state, key)
    slot._turn_owner_sent = False
    with pytest.raises(apps.Refused):
        routes.target(state, "dashboard:main")


def test_gateway_rejects_unattested_call():
    request = MagicMock(headers={"X-Session-Key": "dashboard:main"})
    request.get = {}.get
    response = asyncio.run(routes.api_composio_tool(request))
    assert response.status == 403
    assert json.loads(response.text) == {
        "error": "session_unattested",
        "code": "session_unattested",
    }


def test_edited_grants_and_app_triggered_turns_fail_closed(service, tmp_path, monkeypatch):
    grant("read")
    path = tmp_path / "composio-apps.json"
    path.write_text(path.read_text().replace("read", "write"))
    with pytest.raises(apps.Refused):
        asyncio.run(apps.invoke("bot:one", {}))
    monkeypatch.setattr(members, "is_member_app_turn_key", lambda key: True)
    monkeypatch.setattr(members, "crewmate_worker_member_id", lambda key: "one")
    with pytest.raises(apps.Refused):
        routes.target(SimpleNamespace(), "dashboard:app")


def test_mcp_dispatch_through_internal_route(service, monkeypatch):
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew import mcp_core, mcp_tools

    grant("read")
    monkeypatch.setattr(
        members,
        "crewmate_worker_member_id",
        lambda key: "one" if key == "dashboard:job" else "",
    )
    monkeypatch.setattr(
        mcp_core, "require_strict_session_key", lambda reason: ("dashboard:job", "")
    )

    async def run(path, body, session_key):
        async def handle(request):
            request["internal_auth"] = True
            request["peer_verified"] = True
            return await routes.api_composio_tool(request)

        app = web.Application()
        app["state"] = SimpleNamespace()
        app.router.add_post("/api/composio/tool", handle)
        async with TestClient(TestServer(app)) as client:
            response = await client.post(path, json=body, headers={"X-Session-Key": session_key})
            return await response.json()

    def post(path, body, session_key, timeout):
        return asyncio.run(run(path, body, session_key))

    monkeypatch.setattr(mcp_core, "_post", post)
    assert json.loads(mcp_tools.dispatch("composio_apps", {})) == {"tools": ["GMAIL_FETCH_EMAILS"]}
    assert json.loads(mcp_tools.dispatch("composio_apps", {"target": "owner"})) == {
        "error": "composio_denied",
        "code": "composio_denied",
    }


def test_catalog_reads_pages_filters_metadata_and_caches(service, monkeypatch):
    from kiro_crew import composio_catalog as catalog

    monkeypatch.setattr(catalog, "_cache", None)
    first = {
        "slug": "notion",
        "name": "Notion",
        "meta": {
            "description": "Notes",
            "logo": "https://logos.composio.dev/api/notion",
        },
        "private": "hidden",
    }
    next_item = {
        "slug": "clickup",
        "name": "ClickUp",
        "meta": {"logo": "https://other.test/tracker"},
    }
    service.side_effect = [
        {"items": [first], "next_cursor": "page+="},
        {"items": [next_item, first, {"slug": "../bad"}]},
    ]
    data = asyncio.run(catalog.list_apps())
    assert [item["app"] for item in data["apps"]] == ["notion", "clickup"]
    assert "hidden" not in json.dumps(data) and "other.test" not in json.dumps(data)
    assert "cursor=page%2B%3D" in service.await_args.args[1]
    assert asyncio.run(catalog.list_apps()) == data
    assert service.await_count == 4


def test_dynamic_app_tool_grants_do_not_cross_accounts(service, monkeypatch):
    from kiro_crew import composio_catalog as catalog

    monkeypatch.setattr(
        catalog,
        "list_apps",
        AsyncMock(return_value={"apps": [{"app": "notion", "name": "Notion", "noAuth": False}]}),
    )
    active = {**service.return_value, "id": "ca_notes", "toolkit": {"slug": "notion"}}
    service.side_effect = [
        {"session_id": "trs_notes"},
        {
            "connected_account_id": "ca_notes",
            "redirect_url": "https://connect.composio.dev/link/notes",
        },
    ]
    asyncio.run(apps.change({"action": "connect", "app": "notion"}))
    schema = {
        "slug": "NOTION_SEARCH_NOTION_PAGE",
        "name": "Search",
        "version": "v1",
        "toolkit": {"slug": "notion"},
    }
    change = {
        "action": "select",
        "account": first_account("notion"),
        "app": "notion",
        "tool": schema["slug"],
        "target": "bot:one",
        "enabled": True,
    }
    service.side_effect = [active, {**schema, "toolkit": {"slug": "github"}}]
    with pytest.raises(apps.Refused):
        asyncio.run(apps.change(change))
    service.side_effect = [active, schema]
    asyncio.run(apps.change(change))
    assert asyncio.run(apps.invoke("owner", {})) == {"tools": []}
    assert asyncio.run(apps.invoke("bot:one", {})) == {"tools": [schema["slug"]]}
    service.side_effect = [active, schema, {"successful": True, "data": {"count": 2}}]
    assert asyncio.run(apps.invoke("bot:one", {"tool": schema["slug"], "arguments": {}})) == {
        "data": {"count": 2}
    }
    assert service.await_args.args[2]["connected_account_id"] == "ca_notes"
    asyncio.run(apps.change({**change, "enabled": False}))
    assert asyncio.run(apps.invoke("bot:one", {})) == {"tools": []}


def test_tools_scoped_to_connected_app(service):
    from kiro_crew import composio_catalog as catalog

    service.return_value = {
        "items": [
            {
                "slug": "GMAIL_GET_PROFILE",
                "name": "Profile",
                "toolkit": {"slug": "gmail"},
            },
            {"slug": "OTHER", "name": "Other", "toolkit": {"slug": "other"}},
        ]
    }
    result = asyncio.run(catalog.list_tools("gmail", "a & b", ""))
    assert [row["slug"] for row in result["tools"]] == ["GMAIL_GET_PROFILE"]
    assert "query=a+%26+b" in service.await_args.args[1]
    with pytest.raises(apps.Refused):
        asyncio.run(catalog.list_tools("other", "", ""))


def test_unmanaged_oauth_requires_a_matching_project_config(service, monkeypatch):
    from kiro_crew import composio_catalog as catalog

    raw = {
        "slug": "tiktok",
        "name": "TikTok",
        "auth_schemes": ["OAUTH2"],
        "composio_managed_auth_schemes": [],
    }
    item = catalog._item(raw)
    assert item["customOAuth"] is True
    assert (
        catalog._item({**raw, "composio_managed_auth_schemes": ["OAUTH2"]})["customOAuth"] is False
    )
    assert catalog._item({**raw, "auth_schemes": ["API_KEY"]})["customOAuth"] is False
    monkeypatch.setattr(catalog, "list_apps", AsyncMock(return_value={"apps": [item]}))
    config = {
        "id": "ac_mock",
        "toolkit": {"slug": "tiktok"},
        "status": "ENABLED",
        "auth_scheme": "OAUTH2",
    }
    service.reset_mock()
    service.return_value = {
        "items": [
            {**config, "status": "DISABLED"},
            {**config, "toolkit": {"slug": "tiktok_ads"}},
        ]
    }
    body = {"action": "connect", "app": "tiktok"}
    with pytest.raises(apps.OAuthSetupRequired):
        asyncio.run(apps.change(body))
    assert service.await_count == 1 and service.await_args.args[0] == "GET"
    assert "tiktok" not in apps._load()["apps"]
    service.side_effect = [
        {"items": [config]},
        {"session_id": "trs_mock"},
        {
            "connected_account_id": "ca_tiktok",
            "redirect_url": "https://connect.composio.dev/link/mock",
        },
    ]
    asyncio.run(apps.change(body))
    assert service.await_args_list[-2].args[2]["auth_configs"] == {"tiktok": "ac_mock"}


def test_signed_legacy_account_is_migrated_without_losing_permissions(service):
    legacy = {
        "user": service.return_value["user_id"],
        "apps": {
            "gmail": {
                "name": "Gmail",
                "account": "ca_mock",
                "grants": {"bot:one": "read"},
                "selected": {"owner": ["GMAIL_GET_PROFILE"]},
            }
        },
    }
    apps._save(legacy)
    before = apps._path().read_bytes()
    first = asyncio.run(apps.status())["apps"][0]["accounts"][0]
    assert first["alias"] == "Gmail"
    assert apps._path().read_bytes() == before
    asyncio.run(
        apps.change(
            {
                "action": "rename",
                "app": "gmail",
                "account": first["id"],
                "alias": "Personal",
            }
        )
    )
    assert asyncio.run(apps.invoke("bot:one", {}))["tools"] == ["GMAIL_FETCH_EMAILS"]
    assert asyncio.run(apps.invoke("owner", {}))["tools"] == ["GMAIL_GET_PROFILE"]
    assert apps._load()["apps"]["gmail"]["accounts"][0]["account"] == "ca_mock"


def test_multi_account_requires_selection_and_pins_each_execution(service):
    grant("read")
    first = asyncio.run(apps.status())["apps"][0]["accounts"][0]["id"]
    original = service.return_value
    second = {**original, "id": "ca_second"}
    service.side_effect = [
        {"session_id": "trs_second"},
        {
            "connected_account_id": "ca_second",
            "redirect_url": "https://connect.composio.dev/link/test",
        },
    ]
    result = asyncio.run(apps.change({"action": "connect", "app": "gmail", "alias": "Work"}))
    assert service.await_args_list[-2].args[2]["multi_account"]["require_explicit_selection"]
    new = result["account"]
    assert new != first
    service.side_effect = None
    service.return_value = second

    def edit(action, **fields):
        return asyncio.run(
            apps.change({"action": action, "app": "gmail", "account": new, **fields})
        )

    with pytest.raises(apps.Refused):
        edit("rename", alias=" gMail ")
    with pytest.raises(apps.Refused):
        edit("default", target="owner", enabled=True)
    edit("grant", target="bot:one", mode="write")
    edit("grant", target="owner", mode="read")
    tool = "GMAIL_FETCH_EMAILS"

    def run(**kwargs):
        return asyncio.run(apps.invoke("bot:one", {"tool": tool, "arguments": {}, **kwargs}))

    service.reset_mock()
    assert run() == {"error": "account_required", "accounts": ["Gmail", "Work"]}
    service.assert_not_awaited()
    with pytest.raises(apps.Refused):
        asyncio.run(apps.invoke("owner", {"tool": tool, "account": "Gmail"}))
    edit("default", target="bot:one", enabled=True)
    schema = {"slug": tool, "version": "v1", "toolkit": {"slug": "gmail"}}
    success = {"successful": True, "data": {}}
    service.side_effect = [second, schema, success, original, schema, success]
    run()
    assert service.await_args.args[2]["connected_account_id"] == "ca_second"
    run(account="Gmail")
    assert service.await_args.args[2]["connected_account_id"] == "ca_mock"
    service.side_effect = None
    edit("grant", target="bot:one", mode="off")
    assert "bot:one" not in apps._load()["apps"]["gmail"]["accounts"][1]["defaults"]
    edit("disconnect")
    assert service.await_args.args[1] == "/connected_accounts/ca_second"
    assert asyncio.run(apps.invoke("bot:one", {}))["tools"] == [tool]
    assert asyncio.run(apps.invoke("owner", {})) == {"tools": []}


def test_stale_account_form_cannot_delete_remaining_account(service):
    service.reset_mock()
    for fields in ({}, {"account": "removed"}):
        with pytest.raises(apps.Refused):
            asyncio.run(apps.change({"app": "gmail", "action": "disconnect", **fields}))
    service.assert_not_awaited()


def test_app_discovery_only_returns_configuration_link(service):
    ref = first_account("gmail")
    asyncio.run(
        apps.change({"action": "rename", "app": "gmail", "account": ref, "alias": "Hidden"})
    )
    result = asyncio.run(apps.invoke("bot:one", {"app": "gmail"}))
    assert result == {
        "tools": [],
        "status": "access_required",
        "configure": f"/settings/connections#composio-{ref}",
    }
    with pytest.raises(apps.Refused):
        asyncio.run(apps.invoke("bot:one", {"app": "gmail", "tool": "GMAIL_FETCH_EMAILS"}))


def test_profile_snapshot_and_atomic_changes(service):
    from kiro_crew import composio_catalog

    active = service.return_value

    def tool(name, *tags):
        return {
            "toolkit": {"slug": "gmail"},
            "slug": name,
            "tags": list(tags),
            "version": "1",
        }

    rows = [
        tool("GET", "readOnlyHint"),
        tool("ADD", "createHint"),
        tool("EDIT", "updateHint"),
        tool("DELETE", "destructiveHint", "updateHint"),
        tool("UNKNOWN"),
    ]
    page = {"items": rows}
    service.side_effect = [
        {"items": rows[:1], "next_cursor": "more"},
        {"items": rows[1:]},
    ]
    assert [item["level"] for item in asyncio.run(composio_catalog.access_tools("gmail"))] == [
        "read",
        "write",
        "write",
        "full",
        "custom",
    ]
    body = {
        "action": "access",
        "app": "gmail",
        "account": first_account("gmail"),
        "permissions": {
            "owner": {"mode": "read", "default": True},
            "bot:one": {"mode": "write", "default": False},
        },
    }
    service.side_effect = [active, page]
    asyncio.run(apps.change(body))
    assert asyncio.run(apps.invoke("owner", {}))["tools"] == ["GET"]
    assert asyncio.run(apps.invoke("bot:one", {}))["tools"] == ["GET", "ADD", "EDIT"]
    service.side_effect = [active, tool("GET", "destructiveHint")]
    with pytest.raises(apps.Refused):
        asyncio.run(apps.invoke("owner", {"tool": "GET", "arguments": {}}))
    body["permissions"] = {
        "owner": {"mode": "off", "default": False},
        "bot:one": {"mode": "custom", "tools": ["INVALID"], "default": False},
    }
    service.side_effect = [active, page]
    with pytest.raises(apps.Refused):
        asyncio.run(apps.change(body))
    assert asyncio.run(apps.invoke("owner", {}))["tools"] == ["GET"]
    body["permissions"].pop("bot:one")
    service.side_effect = []
    asyncio.run(apps.change(body))
    assert asyncio.run(apps.invoke("owner", {}))["tools"] == []
    assert apps._load()["apps"]["gmail"]["accounts"][0]["defaults"] == []


def test_empty_mcp_list_guides_specific_lookup(service, monkeypatch):
    from kiro_crew import mcp_core, mcp_tools

    monkeypatch.setattr(mcp_core, "require_strict_session_key", lambda reason: ("verified", ""))
    monkeypatch.setattr(mcp_core, "_post", lambda *args, **kwargs: {"tools": []})
    result = json.loads(mcp_tools.dispatch("composio_apps", {}))
    assert "app" in result["hint"]
    assert "gmail" not in str(result).lower()


def test_full_and_custom_grants_are_distinct(service):
    active = service.return_value
    page = {
        "items": [
            {"slug": name, "tags": tags, "toolkit": {"slug": "gmail"}}
            for name, tags in [
                ("READ", ["readOnlyHint"]),
                ("DELETE", ["destructiveHint"]),
                ("UNTAGGED", []),
                ("AMBIGUOUS", ["readOnlyHint", "updateHint"]),
            ]
        ]
    }
    service.side_effect = [active, page]
    body = {
        "account": first_account("gmail"),
        "app": "gmail",
        "action": "access",
        "permissions": {
            "owner": {"mode": "full", "default": False},
            "bot:one": {"mode": "custom", "tools": ["UNTAGGED"], "default": True},
        },
    }
    asyncio.run(apps.change(body))
    assert asyncio.run(apps.invoke("owner", {}))["tools"] == ["READ", "DELETE"]
    assert asyncio.run(apps.invoke("bot:one", {}))["tools"] == ["UNTAGGED"]
