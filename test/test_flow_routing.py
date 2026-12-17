from types import SimpleNamespace

import pytest
import test_flow_recovery as recovery
from test_flow_recovery import automation, start
from test_openrouter_catalog import ROW

from kiro_crew import openrouter
from kiro_crew.dashboard import flow_turns
from kiro_crew.dashboard.handlers import event_flows as api
from kiro_crew.dashboard.handlers import hooks
from kiro_crew.event_flows import Invalid

store = recovery.store


def test_openrouter_stores_verified_usd_per_token_rates(monkeypatch, tmp_path):
    row = ROW | {"pricing": {"prompt": "0.0000025", "completion": "0"}}
    priced = openrouter._parse_models({"data": [row]})[0]
    assert priced["inputUsd"] == 0.0000025
    assert priced["outputUsd"] == 0
    for bad in ["-1", "nan", "Infinity", True, None, ""]:
        broken = ROW | {"pricing": {"prompt": bad, "completion": "1"}}
        assert "inputUsd" not in openrouter._parse_models({"data": [broken]})[0]


def test_routing_excludes_exhausted_or_tried_accounts_and_respects_custom_priority():
    from kiro_crew.flow_routing import Candidate, rank

    cheap = Candidate(
        "cheap",
        "OpenRouter",
        "provider/small",
        input_usd=0.000001,
        output_usd=0.000003,
        context=4000,
    )
    empty = Candidate("empty", "OpenRouter", "provider/empty", remaining=0)
    large = Candidate(
        "large",
        "OpenRouter",
        "provider/large",
        input_usd=0.00001,
        output_usd=0.00002,
        context=64000,
        reasoning=True,
    )
    local = Candidate("local", "Local", "provider/local", local=True)
    candidates = [empty, large, cheap, local]
    assert rank(candidates, {"profile": "economy"}, "simple", 50, [local.uid]) == [cheap, large]
    assert rank(candidates, {"profile": "balanced"}, "complex", 50, [local.uid])[0] == large
    assert rank(candidates, {"profile": "quality"}, "", 50, [])[0] == large
    assert rank(candidates, {"profile": "subscriptions"}, "", 50, [])[0] == local
    assert rank(candidates, {"profile": "emergency"}, "", 50, [])[0] == local
    custom = {"profile": "custom", "accounts": ["cheap", "large"]}
    assert rank(candidates, custom, "", 50, []) == [cheap, large]
    assert rank(candidates, custom, "", 5000, []) == [large]
    assert rank(candidates, custom, "", 5000, ["large"]) == []


@pytest.mark.parametrize(
    "routing",
    [
        {"profile": "unknown"},
        {"profile": "custom", "accounts": []},
        {"profile": "custom", "accounts": ["../account"]},
        {"profile": "custom", "accounts": ["same", "same"]},
        {"profile": "economy", "balances": 1},
        {"profile": "economy", "extra_env": {}},
    ],
)
def test_untrusted_account_overrides_rejected(routing, store):
    with pytest.raises(Invalid):
        store.save(automation(dict(bot="mate", prompt="Read"), routing=routing), {"mate"})


@pytest.mark.asyncio
async def test_quota_moves_to_next_account_only_before_effects(monkeypatch, store, manual_clock):
    from kiro_crew import flow_routing

    candidates = [
        flow_routing.Candidate("first", "First", "a"),
        flow_routing.Candidate("second", "Second", "b"),
    ]
    monkeypatch.setattr(flow_routing, "candidates", lambda backend: candidates)
    monkeypatch.setattr(flow_routing, "backend_for", lambda key: "opencode")
    seen = []

    async def run(state, key, prompt, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        seen.append(await flow_turns.claim_settings(key))
        if len(seen) == 1:
            error = RuntimeError("Usage")
            error.usage_limit = True
            flow_turns.capture_failure(key, error)
            return "error", ""
        return "completed", "done"

    monkeypatch.setattr(hooks, "_run_hook_agent", run)
    start(
        store,
        dict(bot="mate", prompt="Read", retries=1),
        routing={"profile": "custom", "accounts": ["first", "second"]},
    )
    await api.execute({"state": None}, store, store.claim())
    assert store.snapshot()["runs"][0]["status"] == "waiting"
    manual_clock.advance(10)
    await api.execute({"state": None}, store, store.claim())
    assert store.snapshot()["runs"][0]["status"] == "completed"
    assert seen == [{"model": "a"}, {"model": "b"}]
    assert store.sessions(1, 2)[1]["metrics"]["account"] == "Second"
    assert await flow_turns.claim_settings("unrelated") == {}


@pytest.mark.asyncio
async def test_signed_budget_reservations_prevent_two_simultaneous_admissions(store, manual_clock):
    steps = [dict(bot="mate", prompt="Read"), dict(bot="backup", prompt="Read")]
    item = start(store, *steps, budget={"dailyCents": 10, "monthlyCents": 30, "reserveCents": 10})
    first = store.claim()
    row = dict(
        bot="mate",
        session="s1",
        started=manual_clock.time(),
        status="running",
        prompt="",
        answer="",
    )
    store.record_turn(first["id"], 2, row)
    with pytest.raises(Invalid, match="budget"):
        store.record_turn(first["id"], 3, row | dict(session="s2"))
    store.record_turn(
        first["id"],
        2,
        row | dict(status="completed", metrics={"costUsd": 0.03, "costSource": "provider"}),
    )
    with pytest.raises(Invalid, match="budget"):
        store.record_turn(first["id"], 3, row | dict(session="s2"))
    assert store.usage_since(0)[0]["flow"] == item["id"]
    with store.transaction() as db:
        db.execute("UPDATE flow_usage SET data='{}'")
    with pytest.raises(Invalid):
        store.usage_since(0)


@pytest.mark.asyncio
async def test_per_bot_policy_wins_and_billing_uses_provider_cost(monkeypatch, store):
    from kiro_crew import flow_routing

    monkeypatch.setattr(flow_routing, "backend_for", lambda key: "opencode")
    cheap = flow_routing.Candidate("cheap", "A", "small", input_usd=0.000001, output_usd=0.000002)
    reasoning = flow_routing.Candidate("reason", "B", "large", reasoning=True)
    monkeypatch.setattr(flow_routing, "candidates", lambda backend: [cheap, reasoning])

    async def run(state, key, prompt, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        assert await flow_turns.claim_settings(key) == {"model": "large"}
        event = SimpleNamespace(input_tokens=100, output_tokens=40, cost_usd=0.04)
        flow_turns.capture_usage(key, event, "large")
        return "completed", "done"

    monkeypatch.setattr(hooks, "_run_hook_agent", run)
    start(
        store,
        dict(bot="mate", prompt="Read"),
        routing={"profile": "economy"},
        botRoutes={"mate": {"profile": "quality"}},
    )
    await api.execute({"state": None}, store, store.claim())
    assert store.snapshot()["runs"][0]["status"] == "completed"
    metrics = store.usage_since(0)[0]["metrics"]
    assert metrics["costUsd"] == 0.04 and metrics["costSource"] == "provider"
    assert metrics["input"] == 100 and metrics["output"] == 40
    assert metrics["profile"] == "quality"
