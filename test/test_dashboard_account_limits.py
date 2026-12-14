import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from kiro_crew.dashboard import account_profiles as registry
from kiro_crew.dashboard.handlers import account_profiles as handlers


def test_account_windows_use_reported_period_and_drop_private_fields():
    from kiro_crew.dashboard.account_limits import windows

    weekly = {"usedPercent": 58, "windowDurationMins": 10080, "resetsAt": 1893456000}
    reading = {"rateLimits": {"primary": weekly, "secondary": None}, "accountId": "private"}
    assert windows("codex", reading) == [
        {"usedPercent": 58, "minutes": 10080, "resetsAt": 1893456000}
    ]
    limits = {
        "five_hour": {"utilization": 8, "resets_at": "2030-01-01T00:00:00Z"},
        "seven_day": {"utilization": 0, "resets_at": None},
        "seven_day_sonnet": {"utilization": 100},
    }
    assert windows("claude", {"rate_limits": limits, "session": "private"}) == [
        {"usedPercent": 8, "minutes": 300, "resetsAt": 1893456000},
        {"usedPercent": 0, "minutes": 10080, "resetsAt": None},
    ]
    assert windows("claude", {"rate_limits": None}) == []
    for value in (None, "12", -1, True, float("inf")):
        assert windows("codex", {"rateLimits": {"primary": {"usedPercent": value}}}) == []


def request(user, backend):
    req = MagicMock()
    claims = {"app": "", "user": user}
    req.get = claims.get
    req.__contains__ = lambda _, key: key in claims
    req.__getitem__ = lambda _, key: claims[key]
    req.app = {"state": SimpleNamespace(owner_id="owner")}
    req.match_info = {"backend": backend}
    req.path = f"/api/acp-backends/{backend}/accounts/limits"
    req.method = "GET"
    req.query = {}
    return req


@pytest.mark.asyncio
async def test_plan_limits_reject_non_owner_and_unknown_provider():
    assert (await handlers.api_account_limits(request("guest", "claude"))).status == 403
    assert (await handlers.api_account_limits(request("owner", "../other"))).status == 400


@pytest.mark.asyncio
async def test_plan_limits_follow_routing_without_exposing_paths(tmp_path, monkeypatch):
    from kiro_crew.dashboard import account_limits as limits

    monkeypatch.setattr(registry, "config_dir", lambda: tmp_path)
    monkeypatch.setenv("CODEX_HOME", str(tmp_path))
    monkeypatch.delenv("KIROCREW_CODEX_BACKUPS", raising=False)
    for key in registry.PROFILES["codex"][2]:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(registry, "_signed_in", lambda backend, path: True)
    registry.profiles("codex", {"action": "add", "label": "Spare"})
    uid = registry.profiles("codex", {"action": "add", "label": "Paused"})["accounts"][0]["id"]
    registry.profiles("codex", {"action": "enable", "id": uid})
    backup = tmp_path / "account-profiles" / "codex" / uid
    sample = [{"usedPercent": 42, "minutes": 300, "resetsAt": None}]
    probe = AsyncMock(side_effect=lambda backend, path: sample if path == backup else [])
    monkeypatch.setattr(limits, "probe", probe)
    req = request("owner", "codex")
    req.app[limits.ACCOUNT_LIMITS] = limits.AccountLimits()
    req.query = {"slot": "chat"}
    slot = SimpleNamespace(_account_profiles={("dashboard:chat", "codex"): [str(backup)]})
    req.app["state"].get_slot = lambda key: slot
    monkeypatch.setattr(handlers, "effective_session_key", lambda current: "dashboard:chat")
    result, other = await asyncio.gather(
        handlers.api_account_limits(req), handlers.api_account_limits(req)
    )
    assert result.status == other.status == 200
    assert result.headers["Cache-Control"] == "no-store"
    assert json.loads(result.text)["accounts"] == [
        {"label": None, "primary": True, "selected": False, "windows": []},
        {"label": "Spare", "primary": False, "selected": True, "windows": sample},
    ]
    assert probe.await_count == 2
    req.query = {}
    default = json.loads((await handlers.api_account_limits(req)).text)["accounts"]
    assert default[0]["selected"] and not default[1]["selected"]
    assert probe.await_count == 2
    registry.profiles("codex", {"action": "pause", "id": uid})
    assert len(json.loads((await handlers.api_account_limits(req)).text)["accounts"]) == 1
    monkeypatch.setenv("OPENAI_API_KEY", "test")
    assert json.loads((await handlers.api_account_limits(req)).text)["accounts"] == []


@pytest.mark.asyncio
@pytest.mark.parametrize("backend", ["codex", "claude"])
async def test_usage_probe_only_requests_plan_status(backend):
    from kiro_crew.dashboard.account_limits import _read_usage

    reader = asyncio.StreamReader()
    writer = MagicMock()
    writer.drain = AsyncMock()
    process = SimpleNamespace(stdout=reader, stdin=writer)
    for index in (1, 2):
        payload = {"rateLimits": {}} if index == 2 else {}
        reader.feed_data(b'{"type":"system"}\n')
        response = (
            {"id": index, "result": payload}
            if backend == "codex"
            else {
                "type": "control_response",
                "response": {"request_id": str(index), "response": payload},
            }
        )
        reader.feed_data((json.dumps(response) + "\n").encode())
    reader.feed_eof()
    assert await _read_usage(process, backend) == {"rateLimits": {}}
    requests = [json.loads(call.args[0]) for call in writer.write.call_args_list]
    if backend == "codex":
        assert [row["method"] for row in requests] == [
            "initialize",
            "initialized",
            "account/rateLimits/read",
        ]
    else:
        assert [row["request"] for row in requests] == [
            {"subtype": "initialize"},
            {"subtype": "get_usage", "skip_behaviors": True},
        ]
        assert all(row["type"] == "control_request" for row in requests)


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", ["default", "configured", "backup"])
async def test_claude_login_status_and_usage_share_profile(tmp_path, monkeypatch, profile):
    from kiro_crew.dashboard import account_limits, account_login

    monkeypatch.setattr(registry.Path, "home", lambda: tmp_path)
    variable = "CLAUDE_CONFIG_DIR"
    for key in registry.PROFILES["claude"][2]:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.delenv(variable, raising=False)
    path = tmp_path / (".claude" if profile == "default" else profile)
    path.mkdir()
    if profile == "configured":
        monkeypatch.setenv(variable, str(path))
    expected = None if profile == "default" else str(path)
    executable = str(tmp_path / "claude")
    monkeypatch.setattr(registry.shutil, "which", lambda _: executable)
    status = MagicMock(return_value=SimpleNamespace(returncode=0))
    monkeypatch.setattr(registry.subprocess, "run", status)
    output = asyncio.StreamReader()
    output.feed_eof()
    process = MagicMock(stdout=output, returncode=0, wait=AsyncMock(return_value=0))
    spawn = AsyncMock(return_value=process)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    usage = {"rate_limits": {"five_hour": None, "seven_day": {"utilization": 100}}}
    monkeypatch.setattr(account_limits, "_read_usage", AsyncMock(return_value=usage))
    assert await account_limits.probe("claude", path) == [
        {"minutes": 10080, "usedPercent": 100, "resetsAt": None}
    ]
    if profile != "backup":
        login = account_login.Login("claude", "primary")
        await login.run(executable, path)
        assert login.state == "connected"
    for call in [*status.call_args_list, *spawn.await_args_list]:
        assert call.kwargs["env"].get(variable) == expected
