import pytest

from kiro_crew.acp._dispatch_parts.permission_requests import build_permission_event
from kiro_crew.acp.types import JsonRpcMessage
from kiro_crew.acp_backends import ACP_BACKEND_OPENCODE


@pytest.mark.parametrize(
    "title,kind,path,allowed",
    [
        ("read", "read", "/work/file", True),
        ("read", "read", "relative", False),
        ("read", "read", "", False),
        ("read", "other", "/work/file", False),
        ("external_directory", "read", "/work/file", False),
        ("bash", "execute", "/work/file", False),
        ("write", "edit", "/work/file", False),
        ("server_read", "read", "/work/file", False),
    ],
)
def test_side_read(title, kind, path, allowed):
    call = {
        "toolCallId": "call_read",
        "title": title,
        "kind": kind,
        "status": "pending",
        "locations": [],
        "rawInput": {},
    }
    event, _ = build_permission_event(
        JsonRpcMessage(
            id=0,
            method="session/request_permission",
            params={
                "toolCall": call,
                "options": [
                    {"optionId": "once", "kind": "allow_once"},
                    {"optionId": "reject", "kind": "reject_once"},
                ],
            },
        ),
        raw_params_cache={"call_read": {"filePath": path}},
        harness_backend=ACP_BACKEND_OPENCODE,
        side_read_only=True,
    )
    assert event
    assert bool(event.side_read_only_refusal) != allowed
    assert (event.harness_builtin_tool == "fs_read") == allowed
    if allowed:
        assert event.raw_tool_params["path"] == path


@pytest.mark.asyncio
async def test_accounts(tmp_path, monkeypatch):
    from kiro_crew import openrouter
    from kiro_crew.sandbox_spawn import scrub_agent_subprocess_env

    monkeypatch.setattr(openrouter, "config_dir", lambda: tmp_path)

    async def usage(key):
        return {"limit": 10, "remaining": 0, "usage": 10}

    monkeypatch.setattr(openrouter, "usage", usage)
    assert openrouter.accounts() == {"active": "", "accounts": []}
    for name in ("work", "home"):
        result = await openrouter.change(
            {"action": "add", "name": name, "key": "test-value-" + name}
        )
        assert "test-value" not in str(result)
    assert result["active"] == "home"
    await openrouter.change({"action": "select", "name": "work"})
    env = {}
    openrouter.apply_account(env)
    assert scrub_agent_subprocess_env(env)["OPENROUTER_API_KEY"] == "test-value-work"
    await openrouter.change({"action": "remove", "name": "work"})
    assert openrouter.accounts() == {"active": "", "accounts": ["home"]}
    with pytest.raises(ValueError):
        await openrouter.change({"action": "select", "name": "work"})
    with pytest.raises(ValueError):
        await openrouter.change({"action": "remove", "name": "../OTHER"})
    await openrouter.change({"action": "select", "name": "home"})
    assert (await openrouter.balance())["remaining"] == 0


def test_private_binary(tmp_path, monkeypatch):
    from kiro_crew.acp import launch

    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("OPENCODE_BIN", raising=False)
    binary = tmp_path / ".local/share/kirocrew/opencode/node_modules/.bin/opencode"
    binary.parent.mkdir(parents=True)
    binary.touch(mode=0o700)
    assert launch._resolve_self_served_bin(ACP_BACKEND_OPENCODE)[0] == str(binary)


@pytest.mark.asyncio
async def test_live_read_gate(tmp_path):
    import json
    from pathlib import Path

    from test_side_readonly_strands import _gate

    from kiro_crew.acp import _dispatch
    from kiro_crew.llm_helpers import ToolApprovalPolicy

    capture = (
        Path(__file__).parent / "fixtures" / "acp_frames" / "opencode" / "side-read-only-live.jsonl"
    )
    cache = {
        "raw_params_cache": {},
        "tool_input_cache": {},
        "shell_cache": {},
        "mcp_server_name_cache": {},
        "tool_name_cache": {},
        "harness_backend": ACP_BACKEND_OPENCODE,
    }
    approved = []
    refused = []
    for line in capture.read_text().replace("/work", tmp_path.as_posix()).splitlines()[1:]:
        frame = json.loads(line)
        if frame["method"] == "session/update":
            _dispatch.parse_session_update(frame["params"]["update"], **cache)
        else:
            event, _ = build_permission_event(
                JsonRpcMessage(id=frame["id"], method=frame["method"], params=frame["params"]),
                side_read_only=True,
                **cache,
            )
            assert event
            provider = await _gate(event, ToolApprovalPolicy.READ_ONLY)
            if provider.approved:
                approved.append(event.tool_call_id)
            if provider.rejected:
                refused.append(event.tool_call_id)
    assert approved == ["call_read"]
    assert refused == ["call_write", "call_bash"]


@pytest.mark.asyncio
async def test_owner_only_and_no_key_disclosure(tmp_path, monkeypatch):
    from unittest.mock import AsyncMock

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.dashboard.handlers import openrouter as handler

    monkeypatch.setattr(handler.openrouter, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(handler, "_deny_non_owner", AsyncMock(return_value=None))
    monkeypatch.setattr(handler, "is_host_owner_dashboard_request", lambda request: False)
    usage = AsyncMock(return_value={"remaining": 0, "limit": 10, "usage": 10})
    monkeypatch.setattr(handler.openrouter, "usage", usage)
    app = web.Application()
    app.router.add_route("*", "/api/openrouter", handler.api_openrouter)
    body = {"action": "add", "name": "team", "key": "test-value-team"}
    async with TestClient(TestServer(app)) as client:
        refusal = await client.post("/api/openrouter", json=body)
        assert refusal.status == 403
        assert await refusal.json() == {"code": "owner_only", "error": "owner_only"}
        assert (await client.get("/api/openrouter?view=balance")).status == 403
        usage.assert_not_called()
        monkeypatch.setattr(handler, "is_host_owner_dashboard_request", lambda request: True)
        response = await client.post("/api/openrouter", json=body)
        assert response.status == 200
        assert response.headers["Cache-Control"] == "no-store"
        assert await response.json() == {"active": "team", "accounts": ["team"]}
        response = await client.get("/api/openrouter?view=balance")
        assert (await response.json())["remaining"] == 0
        usage.side_effect = ValueError
        assert (
            await client.post("/api/openrouter", json={**body, "name": "invalid"})
        ).status == 400
        assert handler.openrouter.accounts() == {"active": "team", "accounts": ["team"]}


@pytest.mark.parametrize(
    "method,action", [("GET", "openrouter.read"), ("POST", "openrouter.update")]
)
def test_openrouter_route_labels(method: str, action: str) -> None:
    from kiro_crew.dashboard.route_access import ROUTES, UNSTABLE, RouteAccess

    assert ROUTES[(method, "/api/openrouter")] == RouteAccess(action, UNSTABLE)


@pytest.mark.asyncio
async def test_only_opencode_receives_active_key(tmp_path, monkeypatch):
    import asyncio
    import threading
    from unittest.mock import AsyncMock

    from kiro_crew import openrouter
    from kiro_crew.acp.harness.opencode import OpencodeLaunch

    monkeypatch.setattr(openrouter, "config_dir", lambda: tmp_path)
    openrouter._save("add", "work", "test-value-team")
    env = {}
    original_key = openrouter._key
    event_loop_thread = threading.get_ident()

    def read_key() -> str:
        assert threading.get_ident() != event_loop_thread
        return original_key()

    monkeypatch.setattr(openrouter, "_key", read_key)
    guarded = AsyncMock(side_effect=asyncio.to_thread)
    await OpencodeLaunch().prepare_spawn_env(env, to_thread=guarded)
    guarded.assert_awaited_once()
    assert env["OPENROUTER_API_KEY"] == "test-value-team"
    assert "test-value-team" not in env.get("OPENCODE_CONFIG_CONTENT", "")
