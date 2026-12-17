import json
from datetime import datetime
from types import SimpleNamespace

import pytest

from kiro_crew.agent_sdk.capabilities import capabilities_for
from kiro_crew.dashboard import account_usage as usage
from kiro_crew.dashboard.handlers import usage as ledger


@pytest.mark.parametrize("backend", ["kiro", "kas", "claude", "codex", "opencode"])
def test_account_snapshot(backend):
    slot = SimpleNamespace(_account_profiles={("s", backend): ["/private/account"]})
    client = SimpleNamespace(capabilities=capabilities_for("kas" if backend == "kiro" else backend))
    account = usage.snapshot(slot, "s", client)
    slot._account_profiles[("s", backend)].append("")
    assert account == (backend, usage.identity(backend, "/private/account"))
    assert "/private" not in str(account)
    assert usage.snapshot(slot, "another", client) is None


@pytest.mark.asyncio
async def test_account_history(tmp_path, monkeypatch):
    monkeypatch.setattr(ledger, "_TOKEN_USAGE_DIR", tmp_path)
    monkeypatch.setattr(usage, "labels", lambda accounts: {})
    now = datetime.now().astimezone()
    path = ledger._shard_path_for(now)
    path.write_text(
        "bad\n"
        + json.dumps({"_type": "tokens", "ts": now.isoformat(), "credits": 2, "harness": "kiro"})
        + "\n"
    )
    account = ("kiro", usage.identity("kiro", "/private/account"))
    await ledger.persist_token_record_async(
        "s", "auto", SimpleNamespace(credits=3), account=account, emit_metric=False
    )
    await usage.record_switch("kiro", "/private/account", "")
    report = usage.report(account)
    assert "/private" not in path.read_text()
    assert len(report["daily"]) == 2
    assert sorted(row["credits"] for row in report["daily"]) == [2, 3]
    assert report["active"] == account[1]
    assert report["switches"][0]["from"] == account[1]
    assert report["switches"][0]["reason"] == "usage_limit"
    assert report["switches"][0]["to"] == usage.identity("kiro", "")


@pytest.mark.asyncio
@pytest.mark.parametrize("user,status", [("guest", 403), ("owner", 200)])
async def test_owner_report(user, status, monkeypatch, tmp_path):
    from unittest.mock import MagicMock

    req = MagicMock()
    claims = {"app": "", "user": user}
    req.get = claims.get
    req.__contains__ = lambda _, key: key in claims
    req.__getitem__ = lambda _, key: claims[key]
    req.app = {"state": SimpleNamespace(owner_id="owner")}
    req.query = {"view": "accounts"}
    req.method = "GET"
    req.path = "/api/usage"
    monkeypatch.setattr(ledger, "_TOKEN_USAGE_DIR", tmp_path)
    monkeypatch.setattr(usage, "labels", lambda accounts: {})
    response = await ledger.api_usage(req)
    assert response.status == status
    if status == 200:
        assert response.headers["Cache-Control"] == "no-store"
        assert json.loads(response.text)["active"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("stopped", [True, False])
async def test_chat_switch_only_when_retry_queued(monkeypatch, tmp_path, stopped):
    from unittest.mock import AsyncMock, Mock

    from kiro_crew.dashboard import chat_runner

    monkeypatch.setattr(ledger, "_TOKEN_USAGE_DIR", tmp_path)
    monkeypatch.setattr(usage, "labels", lambda accounts: {})
    slot = SimpleNamespace(_account_profiles={("s", "kiro"): [""]}, append=Mock())
    turn = SimpleNamespace(slot=slot, session_key="s")
    monkeypatch.setattr(
        chat_runner, "next_profile", AsyncMock(return_value=("kiro", "/private/new"))
    )
    monkeypatch.setattr(chat_runner, "_should_suppress_requeue", lambda slot: False)
    monkeypatch.setattr(chat_runner, "_stop_pressed", lambda turn: stopped)
    monkeypatch.setattr(chat_runner, "_persist_partial_reply", AsyncMock())
    retry = Mock()
    monkeypatch.setattr(chat_runner, "_queue_fresh_process_retry", retry)
    assert await chat_runner._on_account_limit(turn) is not stopped
    report = usage.report(None)
    assert report["daily"] == []
    if stopped:
        assert report["switches"] == []
        retry.assert_not_called()
    else:
        retry.assert_called_once_with(turn, switched_account=True)
        assert report["switches"][0]["from"] == "kiro/primary"
        assert report["switches"][0]["to"] == usage.identity("kiro", "/private/new")


def test_labels_only_for_accounts_in_report(tmp_path, monkeypatch):
    from unittest.mock import Mock

    from kiro_crew import opencode_accounts
    from kiro_crew.dashboard import account_profiles

    monkeypatch.setattr(account_profiles, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(ledger, "_TOKEN_USAGE_DIR", tmp_path)
    vault = Mock(return_value=[])
    monkeypatch.setattr(opencode_accounts, "_load", vault)
    root = account_profiles._root("kiro")
    root.mkdir(parents=True)
    accounts = [
        {"id": character * 32, "enabled": True, "label": character} for character in ("a", "b")
    ]
    (root / "profiles.json").write_text(json.dumps(accounts))
    account = usage.identity("kiro", str(root / accounts[0]["id"]))
    assert usage.report(("kiro", account))["labels"] == {account: "a"}
    vault.assert_not_called()
