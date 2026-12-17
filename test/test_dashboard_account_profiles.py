"""Owner-only native account setup and dashboard routing."""

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from kiro_crew.dashboard import account_profiles as registry
from kiro_crew.dashboard.chat_turn.account_routing import _backups
from kiro_crew.dashboard.handlers.account_profiles import api_account_profiles
from kiro_crew.testing.wait import await_until


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(registry, "config_dir", lambda: tmp_path)
    for backend, (home, _, keys) in registry.PROFILES.items():
        monkeypatch.setenv(home, str(tmp_path / "primary"))
        monkeypatch.delenv(f"KIROCREW_{backend.upper()}_BACKUPS", raising=False)
        for key in keys:
            monkeypatch.delenv(key, raising=False)
    return tmp_path


@pytest.mark.parametrize("backend", ["codex", "claude"])
def test_owner_profile_order_and_verification(store, monkeypatch, backend):
    def change(action, **data):
        return registry.profiles(backend, dict(action=action, **data))["accounts"]

    first = change("add", label="Work")[0]
    second = change("add", label="Backup")[1]
    assert registry.PROFILES[backend][0] in first["command"]
    assert not _backups(backend)
    with pytest.raises(ValueError):
        change("add", label="work")
    with pytest.raises(ValueError):
        change("enable", id="../primary")
    monkeypatch.setattr(registry.shutil, "which", lambda _: str(store / backend))
    check = MagicMock(return_value=SimpleNamespace(returncode=1))
    monkeypatch.setattr(registry.subprocess, "run", check)
    with pytest.raises(ValueError, match="login"):
        change("enable", id=first["id"])
    assert not _backups(backend)
    check.return_value.returncode = 0
    for row in (first, second):
        change("enable", id=row["id"])
        assert check.call_args.kwargs["env"][registry.PROFILES[backend][0]].endswith(row["id"])
    assert [p.name for p in map(Path, _backups(backend))] == [first["id"], second["id"]]
    assert change("up", id=second["id"])[0]["command"] is None
    assert _backups(backend)[0].endswith(second["id"])
    change("pause", id=second["id"])
    change("remove", id=first["id"])
    assert not _backups(backend)
    assert (store / "account-profiles" / backend / first["id"]).is_dir()


@pytest.mark.asyncio
@pytest.mark.parametrize("user,status", [("guest", 403), ("owner", 200)])
async def test_account_access(store, user, status):
    req = MagicMock()
    claims = {"app": "", "user": user}
    req.get = claims.get
    req.__contains__ = lambda _, key: key in claims
    req.__getitem__ = lambda _, key: claims[key]
    req.app = {"state": SimpleNamespace(owner_id="owner")}
    req.match_info = {"backend": "codex"}
    req.path = "/api/acp-backends/codex/accounts"
    req.method = "POST"
    req.content_type = "application/json"
    req.json = AsyncMock(return_value={"action": "add", "label": "Team"})
    response = await api_account_profiles(req)
    assert response.status == status
    if status == 403:
        assert not (store / "account-profiles").exists()
        return
    req.method = "GET"
    result = await api_account_profiles(req)
    assert json.loads(result.text)["accounts"][0]["label"] == "Team"
    req.match_info = {"backend": "../outside"}
    assert (await api_account_profiles(req)).status == 400


@pytest.mark.asyncio
async def test_live_chat_skips_spent_accounts_after_reordering_and_unlink(store, monkeypatch):
    from kiro_crew.agent_sdk.capabilities import capabilities_for
    from kiro_crew.dashboard.chat_runner import next_profile, profile_kwargs

    monkeypatch.setattr(registry, "_signed_in", lambda backend, path: True)

    def change(action, **data):
        return registry.profiles("codex", dict(action=action, **data))["accounts"]

    for label in ("One", "Two", "Three"):
        row = change("add", label=label)[-1]
        rows = change("enable", id=row["id"])
    first, second, third = rows
    tried = []
    turn = SimpleNamespace(
        client=SimpleNamespace(capabilities=capabilities_for("codex")),
        session_key="dashboard:test",
        slot=SimpleNamespace(_account_profiles={("dashboard:test", "codex"): tried}),
        _prompt_depth=0,
    )
    cfg = SimpleNamespace(agent=SimpleNamespace(member_acp_backend="", acp_backend="codex"))
    assert profile_kwargs(turn.slot, turn.session_key, cfg, "codex") == {}
    assert tried == [""]
    tried.append((await next_profile(turn))[1])
    change("up", id=second["id"])
    assert (await next_profile(turn))[1].endswith(second["id"])
    tried.append((await next_profile(turn))[1])
    change("remove", id=second["id"])
    assert (await next_profile(turn))[1].endswith(third["id"])
    assert tried[1].endswith(first["id"])


@pytest.mark.parametrize(
    "backend,url",
    [
        ("claude", "https://claude.ai.evil.test/oauth/authorize"),
        ("claude", "https://evil.test@claude.ai/oauth/authorize"),
        ("claude", "https://claude.ai/docs"),
        ("codex", "https://auth.openai.com.evil.test/codex/device"),
        ("codex", "http://auth.openai.com/codex/device"),
        ("codex", "https://auth.openai.com/help"),
    ],
)
def test_login_rejects_unrelated_links(backend, url):
    from kiro_crew.dashboard.account_login import challenge

    assert challenge(backend, f"{url}\nABCD-12345\n") is None


@pytest.mark.asyncio
@pytest.mark.parametrize("backend", ["claude", "codex"])
@pytest.mark.parametrize("primary", [False, True])
async def test_interactive_login_pipe_and_profile_activation(store, monkeypatch, backend, primary):
    import asyncio

    from kiro_crew.dashboard.account_login import Logins

    variable = registry.PROFILES[backend][0]
    uid = (
        "primary"
        if primary
        else registry.profiles(backend, {"action": "add", "label": "Second"})["accounts"][0]["id"]
    )
    home = store / "primary" if primary else store / "account-profiles" / backend / uid
    monkeypatch.setattr(registry.shutil, "which", lambda _: str(store / backend))
    monkeypatch.setattr(registry, "_signed_in", lambda b, p: b == backend and p == home)
    monkeypatch.setattr("kiro_crew.dashboard.account_login._signed_in", registry._signed_in)
    output = asyncio.StreamReader()
    process = MagicMock(stdout=output, returncode=None, wait=AsyncMock(return_value=0))
    process.stdin.drain = AsyncMock()
    spawn = AsyncMock(return_value=process)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    logins = Logins()
    result = await logins.handle(backend, {"action": "start", "id": uid})
    key = {"id": uid, "loginId": result["loginId"]}
    login = logins.live[backend]
    url = (
        "https://auth.openai.com/codex/device"
        if backend == "codex"
        else "https://claude.ai/oauth/authorize?state=example"
    )
    output.feed_data(f"private diagnostic\n\x1b[34m{url[:16]}".encode())
    await asyncio.sleep(0)
    assert login.state == "starting"
    output.feed_data(f"{url[16:]}\x1b[0m\nABCD-12345\n".encode())
    await asyncio.sleep(0)
    assert spawn.await_args.kwargs["env"][variable] == str(home)
    assert spawn.await_args.args[1:] == (
        ("login", "--device-auth") if backend == "codex" else ("auth", "login")
    )
    reply = await logins.handle(backend, {**key, "action": "status"})
    assert reply["url"] == url
    assert "diagnostic" not in str(reply)
    assert not _backups(backend)
    with pytest.raises(ValueError, match="expired"):
        await logins.handle(backend, {**key, "loginId": "wrong", "action": "status"})
    with pytest.raises(ValueError, match="login_busy"):
        await logins.handle(backend, {"id": uid, "action": "start"})
    if backend == "claude":
        with pytest.raises(ValueError):
            await logins.handle(backend, {**key, "action": "submit", "code": "one\ntwo"})
        sent = await logins.handle(backend, {**key, "action": "submit", "code": "example#state"})
        assert "example#state" not in str(sent)
        process.stdin.write.assert_called_once_with(b"example#state\n")
    else:
        assert reply["deviceCode"] == "ABCD-12345"
        with pytest.raises(ValueError):
            await logins.handle(backend, {**key, "action": "submit", "code": "example"})
    process.returncode = 0
    output.feed_eof()
    await login.task
    assert login.snapshot() == {"state": "connected", "loginId": key["loginId"]}
    assert _backups(backend) == ([] if primary else [str(home)])


@pytest.mark.asyncio
async def test_interactive_cancel_reaps_child_and_clears_challenge(store, monkeypatch):
    import asyncio

    from kiro_crew.dashboard.account_login import Logins

    monkeypatch.setattr(registry.shutil, "which", lambda _: str(store / "codex"))
    output = asyncio.StreamReader()
    process = MagicMock(stdout=output, returncode=None)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", AsyncMock(return_value=process))
    reap = AsyncMock()
    monkeypatch.setattr("kiro_crew.platform_compat.kill_and_reap", reap)
    logins = Logins()
    result = await logins.handle("codex", {"action": "start", "id": "primary"})
    output.feed_data(b"https://auth.openai.com/codex/device\nABCD-12345\n")
    await asyncio.sleep(0)
    data = await logins.handle(
        "codex", {"action": "cancel", "id": "primary", "loginId": result["loginId"]}
    )
    assert data["state"] == "cancelled"
    assert "deviceCode" not in data
    reap.assert_awaited_once_with(process)


@pytest.mark.asyncio
async def test_claude_code_reaches_only_the_selected_child_process(store, monkeypatch):
    import asyncio
    import sys

    from kiro_crew.dashboard import account_login

    script = """
import os, pathlib
assert pathlib.Path(os.environ["CLAUDE_CONFIG_DIR"]) == pathlib.Path.cwd()
print("https://claude.ai/oauth/authorize?state=example", flush=True)
assert input() == "example#state"
"""
    monkeypatch.setitem(account_login._LOGIN_ARGS, "claude", ("-c", script))
    monkeypatch.setattr(account_login, "_signed_in", lambda b, p: p == store)
    ready = asyncio.Event()
    parse = account_login.challenge

    def observe(backend, text):
        result = parse(backend, text)
        if result:
            ready.set()
        return result

    monkeypatch.setattr(account_login, "challenge", observe)
    login = account_login.Login("claude", "primary")
    login.task = asyncio.create_task(login.run(sys.executable, store))
    try:
        await await_until(ready, what="the profile login challenge")
        await login.submit("example#state")
        await await_until(login.task, what="the selected profile login to finish")
        assert login.state == "connected"
    finally:
        await login.cancel()


@pytest.mark.asyncio
async def test_login_timeout_reaps_process_and_expires_session(store, monkeypatch):
    import asyncio

    from kiro_crew.dashboard import account_login

    process = MagicMock(stdout=asyncio.StreamReader(), returncode=None)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", AsyncMock(return_value=process))
    monkeypatch.setattr(account_login, "_TIMEOUT", 0)
    reap = AsyncMock()
    monkeypatch.setattr("kiro_crew.platform_compat.kill_and_reap", reap)
    login = account_login.Login("codex", "primary")
    await login.run("codex", store)
    assert login.snapshot() == {"loginId": login.token, "state": "expired"}
    reap.assert_awaited_once_with(process)


@pytest.mark.parametrize("backend", ["claude", "codex"])
def test_primary_status_comes_from_cli_without_exposing_identity(store, monkeypatch, backend):
    home = store / "primary"
    home.mkdir()
    monkeypatch.setattr(registry.shutil, "which", lambda _: str(store / backend))
    check = MagicMock(return_value=SimpleNamespace(returncode=0))
    monkeypatch.setattr(registry.subprocess, "run", check)
    data = registry.profiles(backend)
    assert data["primaryConnected"] is True
    assert check.call_args.kwargs["cwd"] == home
    assert check.call_args.kwargs["stdout"] == registry.subprocess.DEVNULL
    check.return_value.returncode = 1
    assert registry.profiles(backend)["primaryConnected"] is False
    check.side_effect = OSError("unavailable")
    assert registry.profiles(backend)["primaryConnected"] is None
    monkeypatch.setenv(registry.PROFILES[backend][2][0], "fixture")
    check.reset_mock()
    assert registry.profiles(backend)["primaryConnected"] is None
    check.assert_not_called()


@pytest.mark.parametrize("backend", ["codex", "claude"])
def test_chat_limits_and_flows_share_the_same_native_priority(store, monkeypatch, backend):
    from kiro_crew import flow_routing
    from kiro_crew.dashboard import account_limits, chat_runner

    monkeypatch.setattr(registry, "_signed_in", lambda *_: True)
    account = registry.profiles(backend, {"action": "add", "label": "Equipe"})["accounts"][0]
    for action in ("enable", "first"):
        registry.profiles(backend, {"action": action, "id": account["id"]})

    expected = [str(registry._root(backend) / account["id"]), ""]
    assert registry.native_order(backend) == expected
    assert chat_runner.native_order(backend) == expected
    assert [entry.path for entry in flow_routing.candidates(backend)] == expected
    assert account_limits._profiles(backend) == [
        (Path(expected[0]), "Equipe"),
        (store / "primary", None),
    ]

    registry.profiles(backend, {"action": "pause", "id": account["id"]})
    assert chat_runner.native_order(backend) == [""]
    assert [entry.path for entry in flow_routing.candidates(backend)] == [""]
    assert account_limits._profiles(backend) == [(store / "primary", None)]
