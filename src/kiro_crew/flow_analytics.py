from __future__ import annotations

import hashlib
import hmac
import json
import math
from collections import Counter, defaultdict
from statistics import median

from kiro_crew import flow_usage
from kiro_crew.event_flows import Flows, Invalid

DAY = 86400


def totals(attempts: list[dict]) -> dict:
    statuses = Counter(item["status"] for item in attempts)
    metrics = [item["metrics"] for item in attempts]
    visible = sorted(m["firstVisibleMs"] for m in metrics if "firstVisibleMs" in m)
    reported = [
        m["costUsd"] for m in metrics if "costUsd" in m and m.get("costSource") == "provider"
    ]
    estimated = [
        m["costUsd"] for m in metrics if "costUsd" in m and m.get("costSource") == "catalog"
    ]
    durations = [
        max(0, item["finished"] - item["started"])
        for item in attempts
        if item.get("finished") is not None
    ]
    return dict(
        attempts=len(attempts),
        completed=statuses["completed"],
        running=statuses["running"],
        failed=statuses["failed"],
        degraded=statuses["degraded"],
        interrupted=statuses["interrupted"],
        tokens=sum(m.get("input", 0) + m.get("output", 0) for m in metrics),
        cached=sum(m.get("cacheRead", 0) + m.get("cacheWrite", 0) for m in metrics),
        credits=math.fsum(m.get("credits", 0) for m in metrics),
        reportedUsd=math.fsum(reported),
        estimatedUsd=math.fsum(estimated),
        reported=len(reported),
        estimated=len(estimated),
        unknown=len(metrics) - len(reported) - len(estimated),
        medianFirstMs=median(visible) if visible else None,
        p95FirstMs=visible[math.ceil(0.95 * len(visible)) - 1] if visible else None,
        visible=len(visible),
        durationMs=round(math.fsum(durations) * 1000),
        quota=sum(item.get("reason") == "usage_limit" for item in attempts),
    )


def run_counts(statuses: list[str]) -> dict:
    counts = Counter(statuses)
    return dict(
        completed=counts["completed"],
        failed=counts["failed"] + counts["interrupted"],
        active=sum(counts[key] for key in ("queued", "running", "waiting", "approval")),
        rejected=counts["rejected"],
    )


def report(store: Flows, now: float, days: int, flow_id: str = "") -> dict:
    if type(days) is not int or days not in (1, 7, 30) or not isinstance(flow_id, str):
        raise Invalid
    since = now - days * DAY
    day, month = flow_usage.period_starts(now)
    with store.transaction() as db:
        flows = {
            row["id"]: store.read(row)
            for row in db.execute("SELECT * FROM flows")
            if not flow_id or row["id"] == flow_id
        }
        if flow_id and not flows:
            raise Invalid
        entries = flow_usage.read(
            db,
            store.sign,
            min(month, since) if any(f.get("budget") for f in flows.values()) else since,
            flow_id,
        )
        runs = db.execute(
            "SELECT id,flow,created,status FROM runs WHERE created>=? OR status='running'", (since,)
        ).fetchall()
        archived = db.execute(
            "SELECT * FROM flow_outcomes WHERE created>=? AND created<=?", (since, now)
        ).fetchall()
    active = {(r["flow"], r["id"]) for r in runs if r["status"] == "running"}
    statuses: dict[str, list[str]] = defaultdict(list)
    for r in archived:
        if not hmac.compare_digest(r["mac"], flow_usage.outcome_mac(store.sign, r)):
            raise Invalid
        if r["flow"] in flows:
            statuses[r["flow"]].append(r["status"])
    for r in runs:
        if r["flow"] in flows and since <= r["created"] <= now:
            statuses[r["flow"]].append(r["status"])
    attempts: list[dict] = []
    by_flow: dict[str, list[dict]] = defaultdict(list)
    by_bot: dict[str, list[dict]] = defaultdict(list)
    by_account: dict[str, list[dict]] = defaultdict(list)
    groups: dict[str, dict] = {}
    budget_day: Counter[str] = Counter()
    budget_month: Counter[str] = Counter()
    count = 6 if days == 1 else days
    size = days * DAY // count
    buckets: list[list[dict]] = [[] for _ in range(count)]
    for entry in entries:
        flow = entry["flow"]
        if flow not in flows or entry["started"] > now:
            continue
        if entry["started"] >= month:
            budget_month[flow] += entry["budgetMicros"]
        if entry["started"] >= day:
            budget_day[flow] += entry["budgetMicros"]
        if entry["started"] < since:
            continue
        if entry["status"] == "running" and (flow, entry["run"]) not in active:
            entry = entry | {"status": "interrupted"}
        attempts.append(entry)
        by_flow[flow].append(entry)
        by_bot[entry["bot"]].append(entry)
        metrics = entry["metrics"]
        key = [metrics.get(k, "") for k in ("backend", "accountId", "model")]
        uid = hashlib.sha256(json.dumps(key).encode()).hexdigest()[:24]
        groups.setdefault(
            uid,
            {"id": uid, "backend": key[0], "account": metrics.get("account", ""), "model": key[2]},
        )
        by_account[uid].append(entry)
        bucket = min(count - 1, int((entry["started"] - since) // size))
        buckets[bucket].append(entry)
    budgets = [
        dict(
            flow=key,
            dayUsd=budget_day[key] / 1_000_000,
            monthUsd=budget_month[key] / 1_000_000,
            dailyUsd=flow["budget"]["dailyCents"] / 100,
            monthlyUsd=flow["budget"]["monthlyCents"] / 100,
            reserveUsd=flow["budget"]["reserveCents"] / 100,
        )
        for key, flow in flows.items()
        if flow.get("budget")
    ]
    return dict(
        since=since,
        until=now,
        totals=totals(attempts),
        runs=run_counts([status for values in statuses.values() for status in values]),
        budgets=budgets,
        bots=[dict(id=key, metrics=totals(rows)) for key, rows in by_bot.items()],
        flows=[
            dict(id=key, metrics=totals(by_flow[key]), runs=run_counts(statuses[key]))
            for key in flows
            if key in by_flow or key in statuses
        ],
        accounts=[groups[key] | {"metrics": totals(rows)} for key, rows in by_account.items()],
        series=[
            dict(start=since + i * size, end=since + (i + 1) * size, metrics=totals(rows))
            for i, rows in enumerate(buckets)
        ],
    )
