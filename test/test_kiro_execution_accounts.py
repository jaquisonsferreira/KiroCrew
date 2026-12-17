from types import SimpleNamespace

import pytest

from kiro_crew.agent_sdk.capabilities import capabilities_for
from kiro_crew.dashboard import account_profiles as registry
from kiro_crew.dashboard import chat_runner as routing


@pytest.mark.asyncio
@pytest.mark.parametrize("name,runtime", [("kiro", ""), ("kas", "kas")])
async def test_execution_accounts(tmp_path, monkeypatch, name, runtime):
    monkeypatch.setattr(registry, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(registry, "_signed_in", lambda *args: False)
    monkeypatch.setattr(
        "kiro_crew.acp.kas_route.automatic_switch_allowed", lambda pin: pin != "kiro"
    )
    cfg = SimpleNamespace(agent=SimpleNamespace(member_acp_backend=runtime, acp_backend=runtime))
    monkeypatch.delenv("KIRO_API_KEY", raising=False)
    created = registry.profiles(name, {"action": "add", "label": "Extra"})["accounts"][0]
    assert ("kiro-cli login" if name == "kiro" else "kirocrew kas login") in created["command"]
    with pytest.raises(ValueError, match="login"):
        registry.profiles(name, {"action": "enable", "id": created["id"]})
    monkeypatch.setattr(registry, "_signed_in", lambda *args: True)
    for action in ("enable", "first"):
        registry.profiles(name, {"action": action, "id": created["id"]})
    slot = SimpleNamespace(_account_profiles={})
    turn = SimpleNamespace(
        slot=slot,
        session_key="s",
        client=SimpleNamespace(capabilities=capabilities_for(runtime)),
        _prompt_depth=0,
    )
    assert registry.native_order(name)[0]
    env = routing.profile_kwargs(slot, "s", cfg, runtime)["extra_env"]
    if name == "kiro":
        assert env["HOME"].endswith(created["id"])
    else:
        assert env == {"KIROCREW_KAS_PROFILE": created["id"]}
    assert await routing.next_profile(turn) == (name, "")
    slot._account_profiles[("s", name)].append("")
    assert routing.profile_kwargs(slot, "s", cfg, runtime) == {}
    assert await routing.next_profile(turn) is None
    registry.profiles(name, {"action": "pause", "id": created["id"]})
    assert not registry.native_order(name)[0]


@pytest.mark.asyncio
async def test_kas_callback_scoped_store(tmp_path, monkeypatch):
    from unittest.mock import AsyncMock

    from kiro_crew.acp import kas_host_auth
    from kiro_crew.acp.harness.kas import METHOD_KAS_AUTH_GET_ACCESS_TOKEN, KasHarness

    answer = AsyncMock(return_value={"provider": "BuilderId"})
    monkeypatch.setattr(kas_host_auth, "answer_from_vault", answer)
    harness = KasHarness()
    harness.execution_vault = tmp_path
    assert await harness.answer_request(METHOD_KAS_AUTH_GET_ACCESS_TOKEN) == {
        "provider": "BuilderId"
    }
    answer.assert_awaited_once_with(tmp_path)


def test_usage_counts_bonus_only_for_its_account():
    from kiro_crew.dashboard.kiro_accounts import credits

    assert credits(None) == []
    assert credits(
        {"credits_used": 20, "credits_plan": 100, "bonus_credits": [{"used": 40, "total": 50}]}
    ) == [{"usedPercent": 40, "minutes": 0, "resetsAt": None}]


@pytest.mark.asyncio
async def test_rejected_profile_never_renews_admin(tmp_path, monkeypatch):
    from kiro_crew.acp.kas_host_auth import sign_in_refused

    def unexpected():
        pytest.fail("administrative identity accessed")

    monkeypatch.setattr("kiro_crew.auth.bridge.default_token_store", unexpected)
    assert await sign_in_refused(None, home=tmp_path)


def test_disabled_kas_profile_cannot_be_injected(tmp_path, monkeypatch):
    from kiro_crew.dashboard.kiro_accounts import execution_path

    monkeypatch.setattr(registry, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(registry, "_signed_in", lambda *args: False)
    row = registry.profiles("kas", {"action": "add", "label": "Work"})["accounts"][0]
    for value in [row["id"], "../kas", "primary"]:
        with pytest.raises(ValueError):
            execution_path("kas", value)


@pytest.mark.asyncio
async def test_cli_v3_relay_keeps_cli_queue(tmp_path, monkeypatch):
    monkeypatch.setattr(registry, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(registry, "_signed_in", lambda *args: True)
    monkeypatch.setattr("kiro_crew.acp.kas_route.automatic_switch_allowed", lambda pin: False)
    monkeypatch.delenv("KIRO_API_KEY", raising=False)
    profile = registry.profiles("kiro", {"action": "add", "label": "Work"})["accounts"][0]
    registry.profiles("kiro", {"action": "enable", "id": profile["id"]})
    slot = SimpleNamespace(_account_profiles={})
    cfg = SimpleNamespace(agent=SimpleNamespace(member_acp_backend="kas", acp_backend="kas"))
    turn = SimpleNamespace(
        client=SimpleNamespace(capabilities=capabilities_for("kas")),
        session_key="dashboard:test",
        slot=slot,
        _prompt_depth=0,
    )
    assert routing.profile_kwargs(slot, turn.session_key, cfg, "kas") == {}
    backend, path = await routing.next_profile(turn)
    assert backend == "kiro"
    assert path.endswith(profile["id"])
    slot._account_profiles[(turn.session_key, backend)].append(path)
    assert routing.profile_kwargs(slot, turn.session_key, cfg, "kas")["extra_env"]["HOME"] == path
    assert await routing.next_profile(turn) is None
