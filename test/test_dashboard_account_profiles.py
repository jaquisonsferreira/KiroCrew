"""Owner-only native account setup and dashboard routing."""

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from kiro_crew.dashboard import account_profiles as registry
from kiro_crew.dashboard.chat_turn.account_routing import _backups
from kiro_crew.dashboard.handlers.account_profiles import api_account_profiles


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
    from kiro_crew.dashboard.chat_turn.account_routing import next_profile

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
    tried.append((await next_profile(turn))[1])
    change("up", id=second["id"])
    assert (await next_profile(turn))[1].endswith(second["id"])
    tried.append((await next_profile(turn))[1])
    change("remove", id=second["id"])
    assert (await next_profile(turn))[1].endswith(third["id"])
    assert tried[0].endswith(first["id"])
