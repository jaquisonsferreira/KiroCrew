from __future__ import annotations

from typing import TypedDict

from kiro_crew import flow_usage, running_bot_turns
from kiro_crew.event_flows import Flows


class BotActivity(TypedDict, total=False):
    busy: bool
    queued: int
    current: str
    next: float | None
    flows: list[str]
    attempts: int
    tokens: int
    credits: float
    costUsd: float
    activity: list[dict]
    unknown: int
    estimated: int


def overview(store: Flows, names: dict[str, str], now: float) -> dict:
    running = running_bot_turns.running_member_ids()
    bots: dict[str, BotActivity] = {
        bot: BotActivity(
            busy=bot in running,
            queued=0,
            next=None,
            flows=[],
            attempts=0,
            tokens=0,
            credits=0.0,
            activity=[],
            unknown=0,
            estimated=0,
        )
        for bot in names
    }
    attention = []
    queued = 0
    with store.transaction() as db:
        linked = {}
        flows = {}
        for row in db.execute("SELECT * FROM flows ORDER BY rowid DESC"):
            flow = store.read(row)
            flows[flow["id"]] = flow
            members = {s.get("bot") for s in flow["steps"]} & set(bots)
            if flow.get("wakeBot") in bots:
                members.add(flow["wakeBot"])
            linked[flow["id"]] = members
            for bot in members:
                entry = bots[bot]
                entry["flows"].append(flow["id"])
                if flow["source"] == "schedule" and flow["active"]:
                    due = row["since"] + flow["minutes"] * 60
                    entry["next"] = min(entry["next"] or due, due)
        for row in db.execute("""SELECT id,status,flow,revision,delivery,progress FROM runs
               WHERE status IN ('running','queued','waiting','approval','failed','interrupted')
               ORDER BY id DESC"""):
            origin = flows.get(row["flow"])
            if not origin or origin["revision"] != row["revision"]:
                continue
            if row["status"] == "queued":
                queued += 1
                for bot in linked[row["flow"]]:
                    bots[bot]["queued"] += 1
                continue
            nodes = store.nodes(row)
            if row["status"] != "running" and any(
                node["status"] in ("approval", "failed", "running") for node in nodes.values()
            ):
                attention.append(row["id"])
            for number, state in nodes.items():
                bot = (
                    origin.get("wakeBot")
                    if number == "1"
                    else origin["steps"][int(number) - 2].get("bot")
                )
                if bot not in bots:
                    continue
                if row["status"] == "running" and state["status"] == "running":
                    bots[bot]["busy"] = True
                    bots[bot]["current"] = row["flow"]
                elif state["status"] == "waiting" and state.get("wake"):
                    due = state["wake"]
                    bots[bot]["next"] = min(bots[bot]["next"] or due, due)
        attempts = flow_usage.read(db, store.sign, now - 86400)

    for attempt in attempts:
        bot = attempt["bot"]
        if bot not in bots:
            continue
        entry = bots[bot]
        metrics = attempt["metrics"]
        entry["attempts"] += 1
        entry["tokens"] += metrics.get("input", 0) + metrics.get("output", 0)
        entry["credits"] += metrics.get("credits", 0)
        if "costUsd" in metrics:
            entry["costUsd"] = entry.get("costUsd", 0) + metrics["costUsd"]
            entry["estimated"] += int(metrics.get("costSource") == "catalog")
        else:
            entry["unknown"] += 1
        if len(entry["activity"]) < 8:
            activity = {
                k: attempt[k]
                for k in ("run", "node", "flow", "started", "finished", "status", "metrics")
            }
            if activity["status"] == "running" and not entry["busy"]:
                activity["status"] = "interrupted"
            entry["activity"].append(activity)
    return {"bots": bots, "attention": attention, "queued": queued}
