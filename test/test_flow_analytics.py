import json

import pytest
import test_flow_recovery as recovery
from test_flow_recovery import automation, start

from kiro_crew import event_flows
from kiro_crew.dashboard.handlers import event_flows as api
from kiro_crew.event_flows import Invalid

store = recovery.store


@pytest.fixture(autouse=True)
def available(_floor_monkeypatch):
    _floor_monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Mate", "backup": "Second"})


def analytics(db, days=1, flow_id=""):
    return api.manage(db, {"op": "analytics", "days": days, "flowId": flow_id})["analytics"]


def record(db, clock, run, account, metrics, status="completed", bot="mate"):
    now = clock.time()
    values = dict(accountId=account, account="Shared", backend="test", model="active") | metrics
    turn = dict(
        started=now,
        session=account + str(run) + str(now),
        bot=bot,
        status="running",
        prompt="payload secret",
        answer="answer secret",
    )
    db.record_turn(run, 2, turn)
    clock.advance(2)
    if status != "running":
        db.record_turn(
            run, 2, turn | {"status": status, "finished": clock.time(), "metrics": values}
        )


def test_period_totals_keep_coverage_units_and_attempts_separate(store, manual_clock):
    first = start(
        store,
        dict(bot="mate", prompt="hidden task"),
        budget=dict(dailyCents=100, monthlyCents=200, reserveCents=10),
    )
    run = store.claim()["id"]
    record(
        store,
        manual_clock,
        run,
        "a",
        dict(
            costUsd=0.023,
            costSource="provider",
            firstVisibleMs=25,
            input=50,
            output=10,
            credits=0.5,
        ),
    )
    record(
        store,
        manual_clock,
        run,
        "b",
        dict(costUsd=0.01, costSource="catalog", firstVisibleMs=75, input=90, output=15),
        "degraded",
    )
    record(store, manual_clock, run, "b", dict(input=2, cacheRead=100), "failed")
    store.finish(run, "completed", "private response")
    second = start(store, dict(bot="backup", prompt="other"))
    record(
        store,
        manual_clock,
        store.claim()["id"],
        "a",
        dict(costUsd=0, costSource="catalog"),
        bot="backup",
    )
    store.finish(2, "failed", "")
    report = analytics(store)
    total = report["totals"]
    assert total["attempts"] == 4 and total["completed"] == 2 and total["degraded"] == 1
    assert total["reportedUsd"] == pytest.approx(0.023) and total["estimatedUsd"] == pytest.approx(
        0.01
    )
    assert total["unknown"] == 1 and total["estimated"] == 2 and total["reported"] == 1
    assert total["tokens"] == 167 and total["cached"] == 100 and total["credits"] == 0.5
    assert total["medianFirstMs"] == 50 and total["p95FirstMs"] == 75
    assert total["durationMs"] == 8000
    assert report["runs"] == dict(completed=1, failed=1, active=0, rejected=0)
    assert len(report["accounts"]) == 2 and len(report["bots"]) == 2
    assert sum(b["metrics"]["attempts"] for b in report["series"]) == 4
    assert report["budgets"][0]["monthUsd"] == pytest.approx(0.133)
    assert report["budgets"][0]["dayUsd"] == pytest.approx(0.133)
    assert "secret" not in json.dumps(report) and "private" not in json.dumps(report)
    assert analytics(store, 7, first["id"])["totals"]["attempts"] == 3
    assert analytics(store, 7, second["id"])["totals"]["attempts"] == 1
    manual_clock.advance(86401)
    assert analytics(store)["totals"]["attempts"] == 0
    assert analytics(store, 7)["totals"]["attempts"] == 4
    manual_clock.advance(7 * 86400)
    assert analytics(store, 7)["totals"]["attempts"] == 0
    assert analytics(store, 30)["totals"]["attempts"] == 4


def test_archived_outcomes_outlive_history_and_are_removed_with_the_flow(
    store, monkeypatch, manual_clock
):
    monkeypatch.setattr(event_flows, "MAX_HISTORY", 1)
    first = start(store, dict(bot="mate", prompt="A"))
    run = store.claim()["id"]
    record(store, manual_clock, run, "sample", {})
    store.finish(run, "completed", "message")
    assert store.enqueue(first["id"], {}, "", "next", manual=True) == "queued"
    store.finish(store.claim()["id"], "completed", "more")
    assert store.enqueue(first["id"], {}, "", "third", manual=True) == "queued"
    assert len(store.snapshot()["runs"]) == 2
    report = analytics(store)
    assert report["runs"]["completed"] == 2 and report["runs"]["active"] == 1
    api.manage(store, {"op": "remove", "id": first["id"], "revision": first["revision"]})
    assert analytics(store)["totals"]["attempts"] == 0
    assert not sum(analytics(store)["runs"].values())


def test_skipped_triggers_are_excluded_and_older_interrupted_turns_are_not_active(
    store, manual_clock
):
    first = store.save(
        automation(dict(bot="mate", prompt="A"), source="webhook", event="yes", active=True),
        {"mate"},
    )
    assert store.enqueue(first["id"], {"type": "no"}, "", "ignored") == "event"
    assert store.enqueue(first["id"], {"type": "yes"}, "", "delivered") == "queued"
    work = store.claim()
    record(store, manual_clock, work["id"], "s", {}, "running")
    store.checkpoint(work["id"], {"2": {"status": "running"}}, "running", 1)
    assert analytics(store)["totals"]["running"] == 1
    store.recover()
    report = analytics(store)
    assert report["runs"]["failed"] == 1 and sum(report["runs"].values()) == 1
    assert report["totals"]["running"] == 0 and report["totals"]["interrupted"] == 1
    assert report["totals"]["medianFirstMs"] is None


@pytest.mark.parametrize("days", [0, 2, False, True, "7", 31, None])
def test_only_available_windows_are_accepted(store, days):
    with pytest.raises(Invalid):
        analytics(store, days)


def test_report_rejects_nonexistent_flow_or_tampered_usage(store, manual_clock):
    with pytest.raises(Invalid):
        analytics(store, 7, "not-a-flow")
    start(store, dict(bot="mate", prompt="task"))
    record(store, manual_clock, store.claim()["id"], "s", {})
    with store.transaction() as conn:
        conn.execute("UPDATE flow_usage SET data='{}'")
    with pytest.raises(Invalid):
        analytics(store)


def test_exact_cost_does_not_block_the_last_budget_reservation(store, manual_clock):
    start(
        store,
        dict(bot="mate", prompt="Review"),
        budget=dict(dailyCents=404, monthlyCents=404, reserveCents=1),
    )
    run = store.claim()["id"]
    record(store, manual_clock, run, "a", dict(costSource="provider", costUsd=4.03))
    record(store, manual_clock, run, "b", {}, status="running")
    assert sum(row["budgetMicros"] for row in store.usage_since(0)) == 4_040_000
    with pytest.raises(Invalid, match="budget"):
        record(store, manual_clock, run, "c", {}, status="running")


@pytest.mark.parametrize(
    ("rate", "micros"),
    [(0.0001, 300), (0.000005, 15), (0.0000001, 1), (0.0, 0)],
)
def test_catalog_rounds_up_only_real_fractions_of_one_microdollar(
    store, manual_clock, rate, micros
):
    from kiro_crew.flow_routing import Candidate

    start(store, dict(bot="mate", prompt="Review"))
    run = store.claim()["id"]
    candidate = Candidate("account", "Conta", "model", input_usd=rate, output_usd=0.0)
    record(
        store,
        manual_clock,
        run,
        "account",
        dict(costSource="catalog", costUsd=candidate.estimate(3, 0)),
    )
    assert store.usage_since(0)[0]["budgetMicros"] == micros


def test_budget_renews_on_sao_paulo_midnight_and_first_day(store, manual_clock):
    from datetime import datetime

    before_midnight = datetime.fromisoformat("2026-02-27T02:59:58+00:00")
    manual_clock.advance(before_midnight.timestamp() - manual_clock.time())
    start(
        store,
        dict(bot="mate", prompt="Review"),
        budget=dict(dailyCents=1, monthlyCents=2, reserveCents=1),
    )
    run = store.claim()["id"]
    record(store, manual_clock, run, "a", dict(costSource="provider", costUsd=0.01))
    assert analytics(store)["budgets"][0]["dayUsd"] == 0
    record(store, manual_clock, run, "b", dict(costSource="provider", costUsd=0.01))
    manual_clock.advance(86400 - 2)
    assert analytics(store)["budgets"][0]["dayUsd"] == 0
    with pytest.raises(Invalid, match="budget"):
        record(store, manual_clock, run, "c", {})
    manual_clock.advance(86400)
    assert analytics(store)["budgets"][0]["monthUsd"] == 0
    record(store, manual_clock, run, "d", dict(costSource="provider", costUsd=0.01))
    assert analytics(store)["budgets"][0]["monthUsd"] == 0.01
