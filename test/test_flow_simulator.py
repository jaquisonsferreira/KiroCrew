import json
from unittest.mock import Mock

import pytest
import test_flow_recovery as recovery
from test_flow_nodes import DECISION, branches, transform
from test_flow_recovery import automation, start

from kiro_crew.dashboard.handlers import event_flows as api
from kiro_crew.decisions import gate
from kiro_crew.event_flows import Invalid

store = recovery.store


@pytest.fixture(autouse=True)
def roster(_floor_monkeypatch):
    _floor_monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Scout"})


def simulate(store, flow, body, examples=None):
    return api.manage(
        store, {"op": "preview", "flow": flow, "sample": body, "examples": examples or {}}
    )


def test_simulation_traverses_the_actual_graph_and_preserves_typed_values(store):
    flow = automation(
        dict(kind="condition", path="event.a", value="1"),
        transform('{"index":"{{event.a}}"}', branch="yes"),
        transform('{"wrong":true}', branch="no"),
        dict(kind="join", inputs=[4]),
        dict(kind="wait", seconds=30),
        dict(kind="each", bot="mate", path="previous", prompt="Read {{item.index}} and {{index}}"),
        canvas=branches(1, 2, 2, 3, 5, 6),
    )
    result = simulate(store, flow, {"a": 1})
    assert [s["status"] for s in result["trace"]] == [
        "computed",
        "computed",
        "skipped",
        "computed",
        "computed",
        "pending",
    ]
    assert json.loads(result["trace"][3]["output"]) == [{"index": 1}]
    assert result["trace"][-1]["detail"] == "Read 1 and 0"
    assert result["simulation"] == dict(turns=1, seconds=30, approvals=0, unresolved=1)
    assert not store.snapshot()["runs"]


def test_simulation_uses_examples_without_running_tools_or_revealing_memory(store, monkeypatch):
    blocked = Mock(side_effect=AssertionError("a simulation must never dispatch"))
    for module, name in [
        (api, "agent_turn"),
        (api.composio_apps, "invoke"),
        (gate, "decide"),
        (store, "recall"),
        (store, "enqueue"),
    ]:
        monkeypatch.setattr(module, name, blocked)
    flow = automation(
        DECISION,
        dict(
            kind="composio",
            bot="mate",
            app="gmail",
            account="id",
            tool="DRAFT",
            arguments='{"text":"{{previous.value}}"}',
            branch="choice_0",
        ),
        dict(kind="remember", path="previous.id", key="last"),
        dict(kind="recall", key="last"),
        dict(bot="mate", prompt="Use {{previous}}"),
    )
    body = {"title": "pedido"}
    missing = simulate(store, flow, body)["trace"]
    assert [s["status"] for s in missing] == ["pending", "blocked", "blocked", "blocked", "blocked"]
    result = simulate(
        store,
        flow,
        body,
        {"2": {"choice": "choice_0"}, "3": {"answer": '{"id":"abc"}'}, "6": {"answer": "OK"}},
    )
    trace = result["trace"]
    assert trace[0]["status"] == "mocked"
    assert "Vendas" in trace[1]["detail"]
    assert trace[-2]["output"] == "abc"
    assert trace[-1]["detail"] == "Use abc"
    assert result["simulation"]["approvals"] == 2
    assert result["simulation"]["unresolved"] == 0
    blocked.assert_not_called()
    assert not store.snapshot()["flows"]


def test_simulation_handles_missing_fields_fallback_and_skipped_siblings(store):
    flow = automation(
        transform('{"a":"{{event.unknown}}"}', onError="branch"),
        transform('{"caught":"{{previous.error}}"}', branch="failure"),
        transform('{"skipped":true}', branch="success"),
        canvas=branches(1, 2, 2),
    )
    trace = simulate(store, flow, {})["trace"]
    assert trace[0]["branch"] == "failure"
    assert json.loads(trace[1]["output"]) == {"caught": "Invalid"}
    assert trace[-1]["status"] == "skipped"
    assert (
        simulate(store, automation(dict(bot="mate", prompt="{{event.missing}}")), {})["trace"][0][
            "status"
        ]
        == "error"
    )


def test_simulation_handles_desktop_kas_approval_and_limit_without_calls(store):
    flow = automation(
        dict(
            kind="desktop", mode="browser", review="owner", check="Proof", bot="mate", prompt="Read"
        ),
        dict(
            kind="kas",
            slot="project",
            project="/work",
            source="recipe",
            arguments='{"tag":"{{previous}}"}',
        ),
        dict(kind="approval", prompt="Accept {{previous}}?"),
    )
    result = simulate(store, flow, {}, {"2": {"answer": "abc"}, "3": {"answer": "done"}})
    assert result["simulation"]["approvals"] == 3
    assert "abc" in result["trace"][1]["detail"]
    assert result["trace"][2]["detail"] == "Accept done?"
    large = simulate(
        store,
        automation(dict(kind="each", bot="mate", path="event.items", prompt="Read")),
        {"items": [0] * 21},
    )
    assert large["trace"][0]["status"] == "error"


@pytest.mark.parametrize(
    "bad",
    [
        {"3": {"choice": "choice_1"}},
        {"2": {"choice": "bogus"}},
        {"2": {"answer": "off"}},
        {"2": {"choice": "choice_0", "action": "run"}},
        [True],
    ],
)
def test_invalid_examples_are_refused(store, bad):
    with pytest.raises(Invalid):
        simulate(store, automation(DECISION), {"title": "a"}, bad)


def test_filter_failure_never_marks_the_graph_as_executed(store):
    result = simulate(
        store, automation(DECISION, source="webhook", event="invoice"), {"type": "other"}
    )
    assert result["status"] == "event" and not result["trace"]


@pytest.mark.asyncio
async def test_pure_steps_produce_the_same_values_in_a_real_run(store):
    steps = [
        transform('{"a":"{{event.number}}"}'),
        dict(kind="condition", path="previous.a", value="2"),
        transform('{"value":"{{previous.a}}"}', branch="yes"),
    ]
    flow = start(store, *steps, body={"number": 2})
    trace = simulate(store, flow, {"number": 2})["trace"]
    await api.execute({}, store, store.claim())
    assert store.snapshot()["runs"][0]["result"] == trace[-1]["output"]


def test_composio_preview_accepts_a_placeholder_only_in_the_simulator(store):
    from kiro_crew.event_flows import classify

    flow = automation(
        transform('{"title":"{{event.data.title}}"}'),
        source="composio",
        event="EMAIL",
        triggerAccount="c" * 24,
    )
    sample = {
        "type": "composio.trigger.message",
        "metadata": {"trigger_slug": "EMAIL", "connected_account_id": "sample-account"},
        "data": {"title": "Hello"},
    }
    assert classify(flow, sample, "")[0] == "event"
    report = simulate(store, flow, sample)
    assert report["trace"][0]["output"] == '{"title": "Hello"}'
    assert report["sampleAccount"] is True
    sample["metadata"]["trigger_slug"] = "OTHER"
    assert simulate(store, flow, sample)["status"] == "event"
    assert flow["triggerAccount"] == "c" * 24


def test_repeated_per_item_answer_and_simulated_error_are_explicit(store):
    flow = automation(
        dict(kind="each", bot="mate", path="event.items", prompt="{{item}}", onError="branch"),
        transform('{"caught":"{{previous.error}}"}', branch="failure"),
    )
    preview = simulate(store, flow, {"items": [1, 2]}, {"2": {"answer": "yes"}})
    assert json.loads(preview["trace"][0]["output"]) == ["yes", "yes"]
    broken = simulate(store, flow, {"items": [1, 2]}, {"2": {"failure": True}})
    assert broken["trace"][0]["status"] == "mocked"
    assert broken["trace"][1]["status"] == "computed"


@pytest.mark.asyncio
async def test_latest_event_shape_only_returns_typed_placeholders_from_signed_inputs(store):
    event = {
        "customer": {"name": "Helena", "balance": 510.53, "active": True},
        "items": [{"sku": "L123", "paid": None}, {"sku": "F654", "qty": 38}],
        "contact-email": "test@example.org",
        "índice": 15,
        "unsupported.key": "other",
        "access_token": "private",
        "password": {"raw": "hidden"},
    }
    start(store, transform('{"title":"{{event.customer.name}}"}'), body=event)
    await api.execute({}, store, store.claim())
    before = store.snapshot()
    got = api.manage(store, {"op": "eventShape", "run": 1})
    assert got == {
        "eventShape": {
            "customer": {"name": "", "balance": 0, "active": False},
            "items": [{"sku": "", "paid": None}, {"sku": "", "qty": 0}],
            "contact-email": "",
            "índice": 0,
        }
    }
    assert store.snapshot() == before
    with store.transaction() as db:
        db.execute("UPDATE runs SET progress=progress || 'x' WHERE id=1")
    with pytest.raises(Invalid):
        api.manage(store, {"op": "eventShape", "run": 1})


@pytest.mark.asyncio
async def test_latest_event_shape_preserves_fields_after_the_inspection_cutoff(store):
    body = {
        "body": "x" * 7000,
        "pull_request": {"number": 42, "title": "private title", "draft": False},
        "sender": {"login": "private sender", "access_token": "private"},
    }
    start(store, transform("{}"), transform("{}"), body=body)
    request = {"op": "eventShape", "run": 1}
    assert api.manage(store, request) == {"eventShape": None}
    await api.execute({}, store, store.claim())
    assert api.manage(store, request)["eventShape"] == {
        "body": "",
        "pull_request": {"number": 0, "title": "", "draft": False},
        "sender": {"login": ""},
    }
    assert len(store.inspect_run(1)["2"]["input"]) == 6000
    with store.transaction() as db:
        row = db.execute("SELECT * FROM runs WHERE id=1").fetchone()
        assert row["payload"] is None
        assert row["progress"].count("pull_request") == 1
        assert "access_token" not in row["progress"] and "private" not in row["progress"]
    assert "pull_request" not in json.dumps(store.snapshot())
    assert "pull_request" not in json.dumps(store.inspect_run(1))


@pytest.mark.asyncio
async def test_first_approval_can_supply_fields_without_storing_its_event_values(store):
    start(store, dict(kind="approval", prompt="Review"), body={"id": 495, "label": "sensitive"})
    await api.execute({}, store, store.claim())
    assert api.manage(store, {"op": "eventShape", "run": 1})["eventShape"] == {"id": 0, "label": ""}
    assert "sensitive" not in json.dumps(store.snapshot())
    assert "sensitive" not in json.dumps(store.inspect_run(1))


@pytest.mark.asyncio
async def test_latest_event_shape_keeps_incomplete_and_oversized_structures_unavailable(store):
    start(store, transform("{}"), body={"messages": [{"value": "x"}] * 3000})
    await api.execute({}, store, store.claim())
    assert api.manage(store, {"op": "eventShape", "run": 1}) == {"eventShape": None}


@pytest.mark.parametrize("value", [True, "1", None, [], 123456, 2**70])
def test_latest_event_shape_rejects_unavailable_run_ids(store, value):
    with pytest.raises(Invalid):
        api.manage(store, {"op": "eventShape", "run": value})
