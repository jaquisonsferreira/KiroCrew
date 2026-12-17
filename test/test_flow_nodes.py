from unittest.mock import AsyncMock

import pytest
import test_flow_recovery as recovery
from test_flow_recovery import automation, start

from kiro_crew.dashboard.handlers import event_flows as api
from kiro_crew.decisions import consent, gate
from kiro_crew.decisions.types import Answer
from kiro_crew.event_flows import Invalid

DECISION = dict(
    kind="decision",
    prompt="Qual é o assunto?",
    path="event.title",
    choices=["Vendas", "Suporte", "Outros"],
    threshold=80,
)

store = recovery.store


def transform(arguments, **values):
    return dict(kind="transform", arguments=arguments, **values)


def branches(*parents):
    return dict(parents=list(parents), positions=[dict(x=i, y=1) for i in range(len(parents) + 2)])


@pytest.mark.asyncio
async def test_only_selected_field_is_sent_and_exactly_one_branch_runs(store, monkeypatch):
    decide = AsyncMock(return_value={"route": Answer("route", "choice_1", 0.94)})
    monkeypatch.setattr(gate, "decide", decide)
    start(
        store,
        DECISION,
        transform('{"skip":true}', branch="choice_0"),
        transform('{"n":"{{event.number}}","route":"{{previous.value}}"}', branch="choice_1"),
        body={"title": "Sem acesso", "private": "hidden", "number": 7},
        canvas=branches(1, 2, 2),
    )
    await api.execute({"state": None}, store, store.claim())
    run = store.snapshot()["runs"][0]
    assert run["status"] == "completed"
    assert run["result"] == '{"n": 7, "route": "Suporte"}'
    assert run["nodes"]["2"]["score"] == 94
    assert run["nodes"]["3"]["status"] == "skipped"
    assert decide.await_args.args[:2] == ("flow.route", {"input": "Sem acesso"})
    assert "hidden" not in str(decide.await_args)


@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [None, ("choice_0", 0.79), ("anything", 1), ("review", 1)])
async def test_manual_resolution_is_bound_to_pending_choices(store, monkeypatch, answer):
    decide = AsyncMock(return_value={"route": Answer("route", *answer)} if answer else None)
    monkeypatch.setattr(gate, "decide", decide)
    start(store, DECISION, transform('{"ok":true}', branch="choice_2"), body={"title": "Olá"})
    await api.execute({"state": None}, store, store.claim())
    node = store.snapshot()["runs"][0]["nodes"]["2"]
    assert node["status"] == "approval"
    assert node["choices"] == DECISION["choices"]
    for op, value in (
        ("approve", None),
        ("resolveDecision", "choice_9"),
        ("resolveDecision", True),
    ):
        with pytest.raises(Invalid):
            api.manage(store, dict(op=op, run=1, node=2, choice=value))
    api.manage(store, dict(op="resolveDecision", run=1, node=2, choice="choice_2"))
    with pytest.raises(Invalid):
        api.manage(store, dict(op="resolveDecision", run=1, node=2, choice="choice_0"))
    await api.execute({"state": None}, store, store.claim())
    assert store.snapshot()["runs"][0]["result"] == '{"ok": true}'
    assert decide.await_count == 1


@pytest.mark.asyncio
async def test_missing_input_stops_before_decision_egress(store, monkeypatch):
    decide = AsyncMock()
    monkeypatch.setattr(gate, "decide", decide)
    start(store, DECISION)
    await api.execute({"state": None}, store, store.claim())
    assert store.snapshot()["runs"][0]["nodes"]["2"]["reason"] == "missing_input"
    decide.assert_not_called()


@pytest.mark.parametrize(
    "change",
    [
        dict(threshold=True),
        dict(threshold=101),
        dict(choices=["A", "a"]),
        dict(choices=["A"]),
        dict(path="secret"),
    ],
)
def test_rejects_invalid_decisions(store, change):
    with pytest.raises(Invalid):
        store.save(automation(DECISION | change), set())


@pytest.mark.asyncio
async def test_error_branch_handles_only_known_failures(store):
    start(
        store,
        transform('{"value":"{{event.missing}}"}', onError="branch"),
        transform('{"done":true}', branch="success"),
        transform('{"reason":"{{previous.error}}"}', branch="failure"),
        canvas=branches(1, 2, 2),
    )
    await api.execute({"state": None}, store, store.claim())
    run = store.snapshot()["runs"][0]
    assert run["nodes"]["3"]["status"] == "skipped"
    assert run["result"] == '{"reason": "Invalid"}'


@pytest.mark.asyncio
async def test_flow_memory_is_signed_private_and_only_written_after_approval(store):
    read = dict(kind="recall", key="last")
    write = dict(kind="remember", key="last", path="event.id")
    item = start(store, write, read, body={"id": "pedido-1"})
    await api.execute({"state": None}, store, store.claim())
    assert store.snapshot()["runs"][0]["status"] == "approval"
    with pytest.raises(Invalid):
        store.recall(item["id"], "last")
    store.respond(1, 2, "approve")
    await api.execute({"state": None}, store, store.claim())
    assert store.snapshot()["runs"][0]["result"] == "pedido-1"
    with pytest.raises(Invalid):
        store.recall("another", "last")
    with store.transaction() as db:
        db.execute("UPDATE flow_memory SET value='tampered'")
    with pytest.raises(Invalid):
        store.recall(item["id"], "last")


def test_selected_data_consent_requires_explicit_grant_and_clears_on_rebind(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "kiro_crew.config.loader.decisions_consent_path", lambda: tmp_path / "test.json"
    )
    endpoint = "https://example.org/decide"
    assert gate.POINT_SCOPE_KEYS["flow.route"] == "flow_data"
    assert not consent.consented_flow_data({"flow_data": 1})
    with pytest.raises(ValueError):
        consent.save_enabled(True, endpoint=endpoint, flow_data=1)
    consent.save_enabled(True, endpoint=endpoint, flow_data=True)
    consent.save_enabled(consent.KEEP_ENABLED, endpoint=endpoint, flow_data=consent.KEEP_FLOW_DATA)
    assert gate._point_scope_granted("flow.route", consent.load_state())
    consent.rebind_if_enabled("https://elsewhere.example.org/decide")
    assert not consent.consented_flow_data()
    consent.save_enabled(True, endpoint=endpoint, flow_data=True)
    consent.save_enabled(False, endpoint=endpoint, flow_data=consent.KEEP_FLOW_DATA)
    assert not consent.consented_flow_data()
