from __future__ import annotations

import hmac
import json
import math
import sqlite3
from collections.abc import Callable
from datetime import datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

from kiro_crew.event_flows import Invalid


class BudgetExceeded(Invalid):
    pass


def setup(db: sqlite3.Connection) -> None:
    db.execute("""CREATE TABLE IF NOT EXISTS flow_usage(
        session TEXT PRIMARY KEY, flow TEXT, started REAL, data TEXT, mac TEXT)""")
    db.execute("CREATE INDEX IF NOT EXISTS flow_usage_period ON flow_usage(flow,started)")
    db.execute("CREATE INDEX IF NOT EXISTS usage_started ON flow_usage(started)")
    db.execute("""CREATE TABLE IF NOT EXISTS flow_outcomes(
        flow TEXT, created REAL, status TEXT, mac TEXT)""")
    db.execute("CREATE INDEX IF NOT EXISTS outcomes_created ON flow_outcomes(created)")


def outcome_mac(sign: Callable[[str], str], row: sqlite3.Row) -> str:
    return sign(json.dumps(["outcome", row["flow"], row["created"], row["status"]]))


def compact(db: sqlite3.Connection, sign: Callable[[str], str], limit: int, now: float) -> None:
    old = db.execute(
        """SELECT id,flow,created,status FROM runs
        WHERE status NOT IN ('running','queued','waiting','approval','interrupted')
        ORDER BY id DESC LIMIT -1 OFFSET ?""",
        (limit,),
    ).fetchall()
    db.executemany(
        "INSERT INTO flow_outcomes VALUES(?,?,?,?)",
        [
            (r["flow"], r["created"], r["status"], outcome_mac(sign, r))
            for r in old
            if r["status"] in {"completed", "failed", "rejected"}
        ],
    )
    db.executemany("DELETE FROM runs WHERE id=?", [(r["id"],) for r in old])
    db.execute("DELETE FROM flow_outcomes WHERE created<?", (now - 366 * 86400,))


def _decode(row: sqlite3.Row, sign: Callable[[str], str]) -> dict:
    if not hmac.compare_digest(row["mac"], sign("usage:" + row["data"])):
        raise Invalid
    record = json.loads(row["data"])
    if any(row[field] != record[field] for field in ("session", "flow", "started")):
        raise Invalid
    return record


def read(
    db: sqlite3.Connection, sign: Callable[[str], str], since: float, flow: str = ""
) -> list[dict]:
    rows = db.execute(
        "SELECT * FROM flow_usage WHERE started >= ?"
        + (" AND flow=?" if flow else "")
        + " ORDER BY started DESC",
        (since, flow) if flow else (since,),
    )
    return [_decode(row, sign) for row in rows]


def period_starts(now: float) -> tuple[float, float]:
    day = datetime.fromtimestamp(now, ZoneInfo("America/Sao_Paulo")).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return day.timestamp(), day.replace(day=1).timestamp()


def admit(db: sqlite3.Connection, sign: Callable[[str], str], flow: dict, now: float) -> int:
    budget = flow.get("budget")
    if not budget:
        return 0
    day, month = period_starts(now)
    previous = read(db, sign, month, flow["id"])
    reserve = budget["reserveCents"] * 10000
    for start, key in ((day, "dailyCents"), (month, "monthlyCents")):
        spent = sum(item["budgetMicros"] for item in previous if item["started"] >= start)
        if spent + reserve > budget[key] * 10000:
            raise BudgetExceeded("budget")
    return reserve


def record(
    db: sqlite3.Connection, sign: Callable[[str], str], flow: dict, run: int, node: int, turn: dict
) -> None:
    session = turn["session"]
    now = turn["started"]
    prior = db.execute("SELECT * FROM flow_usage WHERE session=?", (session,)).fetchone()
    if prior:
        existing = _decode(prior, sign)
        if (existing["flow"], existing["run"], existing["node"], existing["started"]) != (
            flow["id"],
            run,
            node,
            now,
        ):
            raise Invalid
        reserve = existing["reservedMicros"]
    else:
        reserve = admit(db, sign, flow, now)
    metrics = turn.get("metrics", {})
    amount = metrics.get("costUsd")
    charge = reserve
    if type(amount) in (int, float) and math.isfinite(amount) and amount >= 0:
        charge = math.ceil(Decimal(str(amount)) * 1_000_000)
    elif (
        turn.get("reason") == "usage_limit"
        and metrics.get("hasNext")
        and not metrics.get("dispatched")
    ):
        charge = 0
    record = {
        "session": session,
        "flow": flow["id"],
        "run": run,
        "node": node,
        "bot": turn.get("bot", ""),
        "started": now,
        "finished": turn.get("finished"),
        "status": turn["status"],
        "reason": turn.get("reason", ""),
        "metrics": metrics,
        "reservedMicros": reserve,
        "budgetMicros": charge,
    }
    data = json.dumps(record, allow_nan=False)
    db.execute(
        "INSERT OR REPLACE INTO flow_usage VALUES(?,?,?,?,?)",
        (session, flow["id"], now, data, sign("usage:" + data)),
    )
    db.execute("DELETE FROM flow_usage WHERE started < ?", (now - 366 * 86400,))
