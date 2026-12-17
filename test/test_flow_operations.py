import json

import pytest
import test_flow_recovery as recovery
from test_flow_recovery import automation, responses, start

from kiro_crew import running_bot_turns
from kiro_crew.dashboard import flow_turns
from kiro_crew.dashboard.handlers import event_flows as api

store = recovery.store


def live(monkeypatch):
    monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Alpha", "backup": "Beta"})
    monkeypatch.setattr(running_bot_turns, "running_member_ids", lambda: {"backup"})


@pytest.mark.asyncio
async def test_operations_activity_uses_signed_flow_turns_not_prompt_or_payload(
    store, monkeypatch, manual_clock
):
    live(monkeypatch)
    responses(monkeypatch, ("completed", "sensitive answer"))
    item = start(
        store,
        dict(bot="mate", prompt="sensitive prompt"),
        dict(kind="approval", prompt="Confirma?"),
        body={"secret": "sensitive payload"},
    )
    await api.execute({"state": None}, store, store.claim())
    assert store.enqueue(item["id"], {}, "", "new", manual=True) == "queued"
    result = api.manage(store, {"op": "operations"})["operations"]
    alpha = result["bots"]["mate"]
    assert result["bots"]["backup"]["busy"] is True
    assert alpha["busy"] is False and alpha["queued"] == 1
    assert alpha["flows"] == [item["id"]]
    assert alpha["attempts"] == 1
    assert result["attention"] == [1]
    assert alpha["activity"][0]["status"] == "completed"
    assert "sensitive" not in json.dumps(result)
    assert store.claim() is None
    manual_clock.advance(86500)
    assert api.manage(store, {"op": "operations"})["operations"]["bots"]["mate"]["attempts"] == 0


def test_schedule_and_queue_are_counted_once_per_bot(store, monkeypatch, manual_clock):
    live(monkeypatch)
    item = store.save(
        automation(
            dict(bot="mate", prompt="A"),
            dict(bot="mate", prompt="B"),
            source="schedule",
            minutes=15,
            active=True,
        ),
        {"mate"},
    )
    result = api.manage(store, {"op": "operations"})["operations"]
    assert result["bots"]["mate"]["next"] == manual_clock.time() + 900
    assert result["bots"]["backup"]["next"] is None
    assert result["bots"]["mate"]["flows"] == [item["id"]]
    manual_clock.advance(901)
    store.tick()
    assert api.manage(store, {"op": "operations"})["operations"]["bots"]["mate"]["queued"] == 1


def test_first_visible_ignores_blank_chunks_and_other_sessions(monkeypatch):
    ticks = iter([3.2, 4.0])
    monkeypatch.setattr(flow_turns, "time", type("Clock", (), {"monotonic": lambda: next(ticks)}))
    with flow_turns.track("turn", flow_turns.Attempt("turn", start=3.0)) as attempt:
        flow_turns.first_visible("turn", "   ")
        flow_turns.first_visible("other", "wrong")
        assert "firstVisibleMs" not in attempt.metrics
        flow_turns.first_visible("turn", "initial")
        flow_turns.first_visible("turn", "more")
        assert attempt.metrics["firstVisibleMs"] == 200


def test_operations_keeps_every_review_in_reach_outside_recent_history(store, monkeypatch):
    live(monkeypatch)
    item = start(store, dict(bot="mate", prompt="Review"))
    work = store.claim()
    store.checkpoint(work["id"], {"2": {"status": "failed"}}, "failed", 1)
    for number in range(101):
        store.enqueue(item["id"], {}, "", f"run-{number}", manual=True)
        store.finish(store.claim()["id"], "completed", "")
    review_ids = api.manage(store, {"op": "operations"})["operations"]["attention"]
    visible = {run["id"] for run in store.snapshot()["runs"]}
    assert review_ids == [1]
    assert set(review_ids) <= visible
    assert len(visible) == 101
    store.respond(1, 2, "reject")
    assert not api.manage(store, {"op": "operations"})["operations"]["attention"]
