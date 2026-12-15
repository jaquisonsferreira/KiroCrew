import pytest

from kiro_crew.acp_backends import ACP_BACKEND_OPENCODE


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
        assert (await client.post("/api/openrouter", json=body)).status == 403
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


def test_only_opencode_receives_active_key(tmp_path, monkeypatch):
    from kiro_crew import openrouter
    from kiro_crew.acp.harness.opencode import OpencodeLaunch

    monkeypatch.setattr(openrouter, "config_dir", lambda: tmp_path)
    openrouter._save("add", "work", "test-value-team")
    env = {}
    OpencodeLaunch().apply_spawn_env(env)
    assert env["OPENROUTER_API_KEY"] == "test-value-team"
    assert "test-value-team" not in env.get("OPENCODE_CONFIG_CONTENT", "")
