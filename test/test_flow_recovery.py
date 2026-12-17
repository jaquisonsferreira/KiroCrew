import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest
import test_webhook_mcp_start_failure as hook_support

from kiro_crew import event_flows, webhooks
from kiro_crew.acp.transport_errors import AcpError
from kiro_crew.acp.types import EVENT_COMPLETE, EVENT_TEXT_CHUNK, AcpEvent, TurnUsage
from kiro_crew.dashboard.handlers import event_flows as api
from kiro_crew.dashboard.handlers import hooks
from kiro_crew.event_flows import Flows, Invalid
from kiro_crew.execution_context import ExecutionContext, MemoryStoreRef
from kiro_crew.testing.wait import await_until

wired = hook_support.wired


def automation(*steps, **changes):
    return {
        "name": "Inbox",
        "source": "manual",
        "event": "",
        "repos": [],
        "branch": "",
        "labels": [],
        "humans": True,
        "ready": True,
        "active": False,
        "path": "",
        "equals": "",
        "steps": list(steps),
        **changes,
    }


def start(db, *steps, body=None, **changes):
    item = db.save(automation(*steps, **changes), {"mate", "backup"})
    assert db.enqueue(item["id"], body or {}, "", "example", manual=True) == "queued"
    return item


@pytest.fixture
def store(tmp_path, monkeypatch, manual_clock):
    for module in (api, event_flows):
        manual_clock.install(monkeypatch, module)
    monkeypatch.setattr(api, "execution", lambda bot: bot)
    monkeypatch.setattr(hooks, "_hook_inflight_sessions", set())
    return Flows(tmp_path, b"test")


def responses(monkeypatch, *answers):
    calls = []
    outcomes = iter(answers)

    async def run(state, key, prompt, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        calls.append(prompt)
        return next(outcomes)

    monkeypatch.setattr(hooks, "_run_hook_agent", run)
    return calls


@pytest.mark.asyncio
async def test_degraded_turn_can_continue_without_repeating_external_effects(
    store, monkeypatch, tmp_path, manual_clock
):
    calls = responses(monkeypatch, ("degraded", "Already sent"), ("completed", "Acknowledged"))
    start(store, dict(bot="mate", prompt="Send", retries=3), dict(bot="mate", prompt="Check"))
    await api.execute({"state": None}, store, store.claim())
    run = store.snapshot()["runs"][0]
    assert run["status"] == "approval"
    assert run["nodes"]["2"]["reason"] == "degraded"
    assert store.sessions(1, 2)[0]["answer"] == "Already sent"
    assert store.sessions(1, 2)[0]["status"] == "degraded"
    manual_clock.advance(3600)
    restarted = Flows(tmp_path, b"test")
    restarted.recover()
    assert restarted.claim() is None
    with pytest.raises(Invalid):
        restarted.respond(1, 2, "approve")
    api.manage(restarted, {"op": "acceptPartial", "run": 1, "node": 2})
    with pytest.raises(Invalid):
        restarted.respond(1, 2, "acceptPartial")
    await api.execute({"state": None}, restarted, restarted.claim())
    assert len(calls) == 2
    assert "Already sent" in calls[-1]
    assert restarted.snapshot()["runs"][0]["status"] == "completed"


@pytest.mark.asyncio
async def test_partial_item_reuses_preceding_items(store, monkeypatch):
    calls = responses(monkeypatch, ("completed", "A"), ("degraded", "B"), ("completed", "C"))
    start(
        store,
        dict(kind="each", bot="mate", path="event.items", prompt="Process"),
        body={"items": [1, 2, 3]},
    )
    await api.execute({"state": None}, store, store.claim())
    store.respond(1, 2, "acceptPartial")
    await api.execute({"state": None}, store, store.claim())
    assert len(calls) == 3
    assert store.snapshot()["runs"][0]["result"] == '["A", "B", "C"]'


@pytest.mark.asyncio
async def test_timeout_requires_operator_even_with_retries(store, monkeypatch):
    responses(monkeypatch, ("timeout", "No response"))
    start(store, dict(bot="mate", prompt="Send", retries=2))
    await api.execute({"state": None}, store, store.claim())
    run = store.snapshot()["runs"][0]
    assert run["status"] == "failed"
    assert run["nodes"]["2"]["reason"] == "timeout"
    with pytest.raises(Invalid):
        store.respond(1, 2, "acceptPartial")


@pytest.mark.asyncio
async def test_quota_wait_survives_restart_without_matching_error_text(
    store, tmp_path, monkeypatch, manual_clock
):
    start(store, dict(bot="mate", prompt="Read", retries=1))
    exc = AcpError("Unavailable")
    exc.usage_limit = True
    exc.usage_limit_reset_at = manual_clock.time() + 300
    state = MagicMock(memory_startup_task=None, subagents=None, owner_id=None)
    state.sessions.record_failure = AsyncMock()
    state.sessions.reset = AsyncMock()
    monkeypatch.setattr(hooks, "_run_hook_inner", AsyncMock(side_effect=exc))
    monkeypatch.setattr(hooks, "_sel", MagicMock())
    monkeypatch.setattr(hooks, "_load_hook_context", lambda key: None)
    monkeypatch.setattr(webhooks, "config_dir", lambda: tmp_path)
    await api.execute({"state": state}, store, store.claim())
    step = store.snapshot()["runs"][0]["nodes"]["2"]
    assert step["reason"] == "usage_limit"
    assert step["wake"] == exc.usage_limit_reset_at + 60
    manual_clock.advance(350)
    restarted = Flows(tmp_path, b"test")
    restarted.recover()
    assert restarted.claim() is None
    manual_clock.advance(11)
    responses(monkeypatch, ("completed", "Ready"))
    await api.execute({"state": None}, restarted, restarted.claim())
    assert restarted.snapshot()["runs"][0]["status"] == "completed"


def test_pending_external_operation_needs_reconciliation_after_crash(store):
    start(store, dict(bot="mate", prompt="Write"))
    work = store.claim()
    store.checkpoint(work["id"], {"2": {"status": "running", "results": []}}, "running", 1)
    store.recover()
    assert store.claim() is None
    assert store.snapshot()["runs"][0]["nodes"]["2"]["reason"] == "interrupted"
    with pytest.raises(Invalid):
        store.respond(1, 2, "retry")
    store.respond(1, 2, "retryConfirmed")
    assert store.claim()["nodes"]["2"]["status"] == "retry"


@pytest.mark.asyncio
async def test_failure_after_tool_event_does_not_replay(store, monkeypatch):
    from kiro_crew.dashboard import flow_turns
    from kiro_crew.providers.base import EVENT_TOOL_RESULT

    async def run(state, key, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        flow_turns.observe(key, EVENT_TOOL_RESULT)
        return "error", "Lost connection"

    monkeypatch.setattr(hooks, "_run_hook_agent", run)
    start(store, dict(bot="mate", prompt="Send", retries=3))
    await api.execute({"state": None}, store, store.claim())
    step = store.snapshot()["runs"][0]["nodes"]["2"]
    assert step["status"] == "failed"
    assert step["uncertain"]
    with pytest.raises(Invalid):
        store.respond(1, 2, "retry")


@pytest.mark.asyncio
async def test_flow_design_refusal_is_a_validation_error(store, monkeypatch):
    responses(monkeypatch, ("degraded", "Partial design"))
    with pytest.raises(Invalid):
        await api.agent_turn(
            {"state": None}, store, {"name": "Workflow"}, "mate", "hook:flow-design", "Design"
        )


@pytest.mark.asyncio
async def test_explicit_replay_of_an_uncertain_step_does_not_retry_its_siblings(store, monkeypatch):
    calls = responses(monkeypatch, ("completed", "A"), ("degraded", "B"), ("completed", "C"))
    start(
        store,
        dict(kind="each", bot="mate", path="event.items", prompt="Process"),
        body={"items": [1, 2]},
    )
    await api.execute({"state": None}, store, store.claim())
    store.respond(1, 2, "retryConfirmed")
    await api.execute({"state": None}, store, store.claim())
    assert len(calls) == 3
    assert store.snapshot()["runs"][0]["result"] == '["A", "C"]'


def test_interrupted_step_survives_history_compaction_and_can_be_closed_without_replay(
    store, monkeypatch
):
    monkeypatch.setattr(event_flows, "MAX_HISTORY", 1)
    item = start(store, dict(bot="mate", prompt="Write"))
    work = store.claim()
    store.checkpoint(work["id"], {"2": {"status": "running", "results": []}}, "running", 1)
    store.recover()
    second = store.save(automation(dict(kind="wait", seconds=1)), set())
    for index in range(3):
        store.enqueue(second["id"], {}, "", f"event-{index}", manual=True)
        store.finish(store.claim()["id"], "completed", "")
    assert any(row["id"] == work["id"] for row in store.snapshot()["runs"])
    store.respond(work["id"], 2, "reject")
    assert store.claim() is None
    with store.transaction() as db:
        row = db.execute("SELECT status,payload FROM runs WHERE flow=?", (item["id"],)).fetchone()
        assert row["status"] == "rejected" and row["payload"] is None


@pytest.mark.asyncio
async def test_unexpected_transport_exception_after_dispatch_needs_explicit_replay(
    store, monkeypatch
):
    from kiro_crew.dashboard import flow_turns
    from kiro_crew.providers.base import EVENT_TOOL_CALL

    async def lose_connection(state, key, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        flow_turns.observe(key, EVENT_TOOL_CALL)
        raise ConnectionError("turn disconnected")

    monkeypatch.setattr(hooks, "_run_hook_agent", lose_connection)
    start(store, dict(bot="mate", prompt="Write", retries=3))
    await api.execute({"state": None}, store, store.claim())
    node = store.snapshot()["runs"][0]["nodes"]["2"]
    assert node["status"] == "failed" and node["uncertain"]
    with pytest.raises(Invalid):
        store.respond(1, 2, "retry")
    store.respond(1, 2, "retryConfirmed")
    assert store.claim()["nodes"]["2"]["status"] == "retry"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("terminal", "expected"),
    [
        ("end_turn", "completed"),
        ("", "completed"),
        ("error: compaction failed", "failed"),
        ("cancelled", "failed"),
        ("refusal", "failed"),
        ("timeout", "failed"),
        ("max_tokens", "approval"),
        ("max_turn_requests", "approval"),
        ("synthetic", "failed"),
        ("empty_cap", "failed"),
        (None, "failed"),
    ],
)
async def test_provider_terminal_controls_the_real_hook_path(
    store, monkeypatch, wired, terminal, expected
):
    client = hook_support._FakeClient(hook_support._report(failed=False))
    state = hook_support._state(client)

    async def stream(message):
        if terminal != "empty_cap":
            yield AcpEvent(kind=EVENT_TEXT_CHUNK, text="Part one")
        if terminal is not None:
            yield AcpEvent(
                kind=EVENT_COMPLETE,
                stop_reason={"synthetic": "end_turn", "empty_cap": "max_tokens"}.get(
                    terminal, terminal
                ),
                synthetic_completion=terminal == "synthetic",
                usage=TurnUsage(input_tokens=110, output_tokens=12, cost_usd=0.015),
            )

    client.stream = stream
    monkeypatch.setattr(
        api,
        "execution",
        lambda bot: ExecutionContext(
            bot, MemoryStoreRef(f"member-{bot}", bot), "member", "kirocrew"
        ),
    )
    start(
        store,
        dict(bot="mate", prompt="Read", retries=3),
        dict(kind="transform", arguments='{"answer":"{{previous}}"}'),
    )
    await api.execute({"state": state}, store, store.claim())
    run = store.snapshot()["runs"][0]
    assert run["status"] == expected
    assert state.sessions.get_or_create.await_count == 1
    assert state.sessions.reset.await_count == 1
    assert run["nodes"]["2"]["status"] == expected
    assert ("3" in run["nodes"]) == (expected == "completed")
    assert state.sessions.record_success.call_count == int(expected == "completed")
    assert state.sessions.record_failure.await_count == int(expected != "completed")
    if terminal is not None:
        report = api.manage(store, {"op": "analytics", "days": 1})["analytics"]
        assert report["totals"]["tokens"] == (0 if terminal == "synthetic" else 122)
        assert report["totals"]["reportedUsd"] == pytest.approx(
            0 if terminal == "synthetic" else 0.015
        )
    if expected == "failed":
        assert run["nodes"]["2"]["reason"] == "incomplete"
        assert store.claim() is None
    elif expected == "approval":
        store.respond(run["id"], 2, "acceptPartial")
        await api.execute({"state": state}, store, store.claim())
        assert store.snapshot()["runs"][0]["result"] == '{"answer": "Part one"}'
        assert state.sessions.get_or_create.await_count == 1
    else:
        assert run["result"] == '{"answer": "Part one"}'


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [event_flows.MAX_STEP_INPUT, 32000])
async def test_protects_the_whole_value_before_clipping_turns_and_inspection(
    store, monkeypatch, limit
):
    from kiro_crew.testing.synthetic_credentials import github_classic

    incoming = github_classic(seed=81)
    outgoing = github_classic(seed=82)
    calls = responses(monkeypatch, ("completed", "z" * 63983 + " " + outgoing))
    body = {"note": "x" * (limit - 36) + " " + incoming}
    start(store, dict(bot="mate", prompt="Review"), body=body)
    await api.execute({"state": None}, store, store.claim())
    assert store.snapshot()["runs"][0]["status"] == "completed"
    inspection = store.inspect_run(1)["2"]
    session = store.sessions(1, 2)[0]
    assert len(calls) == 1
    assert incoming[:12] not in inspection["input"]
    assert incoming[:12] not in calls[0]
    assert incoming[:12] not in session["prompt"]
    assert outgoing[:12] not in session["answer"]
    assert len(inspection["input"]) <= event_flows.MAX_STEP_INPUT
    assert len(session["answer"]) <= 64000


def test_transform_memory_and_simulator_apply_the_active_credential_policy(monkeypatch):
    from dataclasses import replace

    from kiro_crew import flow_simulation, flow_values
    from kiro_crew.platform import context
    from kiro_crew.testing.synthetic_credentials import ALNUM, synth

    marker = synth(17, ALNUM, seed=49)
    base = context.current_context()
    policy = MagicMock(wraps=base.credentials)
    policy.redact.side_effect = lambda value: value.replace(marker, "[protected]")
    active = replace(base, credentials=policy)
    monkeypatch.setattr(context, "current_context", lambda: active)
    data = {"event": {"note": marker}}
    step = {"arguments": '{"value":"{{event.note}}"}'}
    assert flow_values.transformed(step, data) == '{"value": "[protected]"}'
    assert flow_values.memory_value({"path": "event.note"}, data) == "[protected]"
    trace = flow_simulation.trace_entry(2, {"status": "completed", "output": marker})
    assert trace["output"] == "[protected]"


@pytest.mark.asyncio
async def test_checkpoint_failure_drains_parallel_turns_before_returning(store, monkeypatch):
    started = asyncio.Event()
    release = asyncio.Event()
    sibling = []
    checkpoint = store.checkpoint

    async def turn(app, db, flow, bot, key, prompt):
        if bot == "mate":
            sibling.append(asyncio.current_task())
            started.set()
            await await_until(release)
        else:
            await await_until(started)
        return "done"

    def fail_on_result(run, nodes, status, step, result=""):
        if nodes.get("3", {}).get("status") == "completed":
            raise OSError("cannot persist the second branch")
        checkpoint(run, nodes, status, step, result)

    start(
        store,
        dict(bot="mate", prompt="First"),
        dict(bot="backup", prompt="Second"),
        canvas={"positions": [{"x": i * 300, "y": 0} for i in range(4)], "parents": [1, 1]},
    )
    monkeypatch.setattr(api, "agent_turn", turn)
    monkeypatch.setattr(store, "checkpoint", fail_on_result)
    try:
        with pytest.raises(OSError, match="cannot persist"):
            await api.execute({"state": None}, store, store.claim())
        assert len(sibling) == 1 and sibling[0].cancelled()
        assert store.sessions(1, 2)[0]["status"] == "interrupted"
    finally:
        release.set()
        await asyncio.gather(*sibling, return_exceptions=True)


def test_worker_failure_exposes_unconfirmed_effect_for_reconciliation(store):
    start(store, dict(bot="mate", prompt="Write"))
    work = store.claim()
    store.checkpoint(work["id"], {"2": {"status": "running", "results": []}}, "running", 1)
    store.finish(work["id"], "failed", "")
    run = store.snapshot()["runs"][0]
    assert run["status"] == "interrupted"
    assert run["nodes"]["2"]["uncertain"]
    assert run["nodes"]["2"]["reason"] == "interrupted"
    assert store.claim() is None
    with pytest.raises(Invalid):
        store.respond(work["id"], 2, "retry")
    store.respond(work["id"], 2, "reject")
    assert store.snapshot()["runs"][0]["status"] == "rejected"
