from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterator, TypeGuard

from kiro_crew.owner_only_files import mkdirs_owner_only
from kiro_crew.platform import redact_via_context as redact_turn

EVENTS = {
    "pr.opened",
    "pr.merged",
    "pr.updated",
    "pr.reviewRequested",
    "pr.ready",
    "pr.closed",
    "issue.opened",
    "issue.closed",
    "issue.labeled",
    "comment",
    "ci.failed",
}
MAX_QUEUE = 250
MAX_HISTORY = 1000
MAX_STEP_INPUT = 6000


class Invalid(ValueError):
    pass


class MissingFlow(Invalid):
    pass


def verify(secret: str, body: bytes, signature: str) -> bool:
    expected = "sha256=" + hmac.digest(secret.encode(), body, "sha256").hex()
    return signature.isascii() and hmac.compare_digest(expected, signature)


def verify_composio(secret: str, raw: bytes, delivery: str, stamp: str, signature: str) -> bool:
    if (
        not secret
        or not delivery
        or not stamp.isascii()
        or not stamp.isdecimal()
        or len(stamp) > 12
        or abs(time.time() - int(stamp)) > 300
    ):
        return False
    message = f"{delivery}.{stamp}.".encode() + raw
    expected = "v1," + base64.b64encode(hmac.digest(secret.encode(), message, "sha256")).decode()
    return any(part.isascii() and hmac.compare_digest(expected, part) for part in signature.split())


def bounded(value: object, size: int, required: bool = False) -> TypeGuard[str]:
    return (
        isinstance(value, str)
        and len(value) <= size
        and (not required or bool(value.strip()))
        and "\x00" not in value
    )


def branch_ids(step: dict) -> tuple[str, ...]:
    if step.get("kind") == "condition":
        return ("yes", "no")
    if step.get("kind") == "decision":
        return tuple(f"choice_{i}" for i in range(len(step["choices"])))
    return ("success", "failure") if step.get("onError") == "branch" else ()


def validate(flow: dict, bots: set[str]) -> None:
    fields = {
        "name",
        "source",
        "event",
        "repos",
        "branch",
        "labels",
        "humans",
        "ready",
        "active",
        "path",
        "equals",
        "steps",
    }
    if isinstance(flow, dict) and flow.get("source") == "wake":
        fields.update(("wakeBot", "wakeCaller"))
        if (
            not bounded(flow.get("wakeBot"), 180, True)
            or flow["wakeBot"] not in bots
            or not bounded(flow.get("wakeCaller"), 24, True)
            or not re.fullmatch(r"owner|[0-9a-f]{24}", flow["wakeCaller"])
        ):
            raise Invalid
    if isinstance(flow, dict) and flow.get("source") == "schedule":
        fields.add("minutes")
        if type(flow.get("minutes")) is not int or not 1 <= flow["minutes"] <= 43200:
            raise Invalid
    if isinstance(flow, dict) and flow.get("source") == "githubApp":
        fields.add("installation")
        if not bounded(flow.get("installation"), 18, True) or not re.fullmatch(
            "[1-9][0-9]{0,17}", flow["installation"]
        ):
            raise Invalid
    if isinstance(flow, dict) and flow.get("source") == "composio":
        fields.add("triggerAccount")
        if not bounded(flow.get("triggerAccount"), 24, True) or not bounded(
            flow.get("event"), 180, True
        ):
            raise Invalid
    if (
        not isinstance(flow, dict)
        or set(flow) - {"id", "revision", "canvas", "budget", "routing", "botRoutes"} != fields
    ):
        raise Invalid
    if not all(
        bounded(flow[k], 180, k == "name")
        for k in ("name", "event", "branch", "path", "equals", "source")
    ):
        raise Invalid
    if not all(isinstance(flow[k], bool) for k in ("humans", "ready", "active")):
        raise Invalid
    for key in ("repos", "labels"):
        if (
            not isinstance(flow[key], list)
            or len(flow[key]) > 30
            or not all(bounded(x, 150, True) for x in flow[key])
        ):
            raise Invalid
    if flow["source"] == "sketch":
        if flow["steps"] != [] or flow["active"] or "canvas" not in flow:
            raise Invalid
        plan(flow)
        return
    if flow["source"] not in {
        "githubApp",
        "github",
        "webhook",
        "manual",
        "schedule",
        "wake",
        "poll",
        "composio",
    }:
        raise Invalid
    if flow["source"] in {"githubApp", "github", "poll"}:
        if (
            flow["event"] not in EVENTS
            or not flow["repos"]
            or not all(
                re.fullmatch(r"[a-zA-Z0-9-]+/[a-zA-Z0-9._-]+", r)
                and r.split("/")[1] not in {".", ".."}
                for r in flow["repos"]
            )
        ):
            raise Invalid
        if flow["source"] == "poll" and flow["event"] not in {"pr.opened", "pr.merged"}:
            raise Invalid
    steps = flow["steps"]
    if not isinstance(steps, list) or not 1 <= len(steps) <= 16:
        raise Invalid
    order = plan(flow)
    for node, parent in order:
        step = steps[node - 2]
        if not isinstance(step, dict):
            raise Invalid
        kind = step.get("kind", "bot")
        fields_by_type = {
            "bot": ["bot", "prompt"],
            "each": ["bot", "prompt", "path"],
            "join": ["inputs"],
            "subflow": ["flow", "revision"],
            "wait": ["seconds"],
            "approval": ["prompt"],
            "condition": ["path", "value"],
            "decision": ["path", "prompt", "choices", "threshold"],
            "desktop": ["bot", "mode", "prompt", "check", "review"],
            "kas": ["slot", "project", "source", "arguments"],
            "transform": ["arguments"],
            "remember": ["key", "path"],
            "recall": ["key"],
            "composio": ["bot", "app", "account", "tool", "arguments"],
        }
        if (
            not isinstance(kind, str)
            or kind not in fields_by_type
            or set(step) - {"kind", "branch", "retries", "onError", "automatic"}
            != set(fields_by_type[kind])
        ):
            raise Invalid
        if "retries" in step and (
            kind not in ("bot", "each")
            or type(step["retries"]) is not int
            or not 0 <= step["retries"] <= 3
        ):
            raise Invalid
        if "automatic" in step:
            offer = step["automatic"]
            if (
                kind != "composio"
                or not isinstance(offer, dict)
                or set(offer) != {"mode", "fingerprint"}
                or offer["mode"] not in ("read", "draft")
                or not bounded(offer["fingerprint"], 64, True)
                or not re.fullmatch("[0-9a-f]{64}", offer["fingerprint"])
            ):
                raise Invalid
        if "onError" in step and (
            kind not in ("bot", "each", "recall", "transform", "composio", "subflow")
            or step["onError"] != "branch"
            or not any(
                p == node
                and isinstance(steps[i - 2], dict)
                and steps[i - 2].get("branch") == "failure"
                for i, p in order
            )
        ):
            raise Invalid
        if kind in ("recall", "remember") and (
            not bounded(step["key"], 80, True) or not re.fullmatch(r"[A-Za-z0-9_.-]+", step["key"])
        ):
            raise Invalid
        if kind == "desktop" and (
            step["mode"] not in ("browser", "computer")
            or step["review"] not in ("owner", "smart")
            or not bounded(step["check"], 1000, True)
        ):
            raise Invalid
        if kind == "decision" and (
            type(step["threshold"]) is not int
            or not 0 <= step["threshold"] <= 100
            or not isinstance(step["choices"], list)
            or not 2 <= len(step["choices"]) <= 8
            or not all(bounded(choice, 120, True) for choice in step["choices"])
            or len({choice.strip().casefold() for choice in step["choices"]})
            != len(step["choices"])
        ):
            raise Invalid
        if kind in ("each", "decision", "remember") and (
            not bounded(step["path"], 180, True)
            or step["path"].split(".")[0] not in ("event", "previous")
        ):
            raise Invalid
        if kind == "subflow" and not all(bounded(step[k], 40, True) for k in ("flow", "revision")):
            raise Invalid
        branches = branch_ids(steps[parent - 2]) if parent >= 2 else ()
        if (branches and step.get("branch") not in branches) or (not branches and "branch" in step):
            raise Invalid
        if "bot" in step and (not bounded(step["bot"], 180, True) or step["bot"] not in bots):
            raise Invalid
        if "prompt" in step and not bounded(step["prompt"], 4000, True):
            raise Invalid
        if kind == "wait" and (
            type(step["seconds"]) is not int or not 1 <= step["seconds"] <= 86400
        ):
            raise Invalid
        if kind == "condition" and (
            not bounded(step["path"], 180, True)
            or step["path"].split(".")[0] not in ("event", "previous")
            or not bounded(step["value"], 500)
        ):
            raise Invalid
        if kind == "kas":
            if not (
                bounded(step["slot"], 256, True)
                and bounded(step["project"], 4096, True)
                and bounded(step["source"], 4096, True)
                and bounded(step["arguments"], 16000, True)
            ):
                raise Invalid
            try:
                inputs = json.loads(step["arguments"])
            except (ValueError, RecursionError) as exc:
                raise Invalid from exc
            if not isinstance(inputs, dict) or not all(
                bounded(k, 180, True) and isinstance(v, str) for k, v in inputs.items()
            ):
                raise Invalid
        if kind in ("composio", "transform"):
            if not all(
                bounded(step[k], 16000 if k == "arguments" else 180, True)
                for k in fields_by_type[kind]
            ):
                raise Invalid
            try:
                if not isinstance(json.loads(step["arguments"]), dict):
                    raise Invalid
            except (ValueError, RecursionError) as exc:
                raise Invalid from exc

    if any(key in flow for key in ("routing", "botRoutes", "budget")):
        from kiro_crew.flow_routing import validate_settings

        validate_settings(flow)


def validate_items(items: object) -> None:
    kinds = {
        "note",
        "text",
        "sticker",
        "rectangle",
        "circle",
        "ellipse",
        "diamond",
        "triangle",
        "inverted",
        "star",
        "pen",
        "marker",
        "arrow",
        "line",
    }
    colors = {"lemon", "peach", "rose", "violet", "sky", "mint", "ink"}
    if not isinstance(items, list) or len(items) > 300:
        raise Invalid
    ids = set()
    for item in items:
        if not isinstance(item, dict) or set(item) != {
            "id",
            "kind",
            "color",
            "text",
            "x",
            "y",
            "width",
            "height",
            "points",
            "comments",
        }:
            raise Invalid
        if (
            not bounded(item["id"], 64, True)
            or not re.fullmatch("[a-zA-Z0-9_-]+", item["id"])
            or item["id"] in ids
        ):
            raise Invalid
        ids.add(item["id"])
        if (
            not bounded(item["kind"], 20)
            or item["kind"] not in kinds
            or not bounded(item["color"], 20)
            or item["color"] not in colors
            or not bounded(item["text"], 2000)
        ):
            raise Invalid
        for key in ("x", "y", "width", "height"):
            n = item[key]
            low, high = (-100000, 100000) if key in ("x", "y") else (1, 12000)
            if type(n) not in (int, float) or not low <= n <= high:
                raise Invalid
        comments = item["comments"]
        if (
            not isinstance(comments, list)
            or len(comments) > 50
            or not all(bounded(c, 1000, True) for c in comments)
        ):
            raise Invalid
        points = item["points"]
        if not isinstance(points, list) or len(points) > 2048:
            raise Invalid
        if item["kind"] in {"pen", "marker", "line", "arrow"}:
            if len(points) < 2 or (item["kind"] in {"line", "arrow"} and len(points) != 2):
                raise Invalid
        elif points:
            raise Invalid
        for point in points:
            if (
                not isinstance(point, list)
                or len(point) != 2
                or not all(type(n) in (float, int) and 0 <= n <= 1 for n in point)
            ):
                raise Invalid


def plan(flow: dict) -> list[tuple[int, int]]:
    count = len(flow["steps"])
    if "canvas" not in flow:
        return ordered(flow["steps"], list(range(1, count + 1)))
    canvas = flow["canvas"]
    if not isinstance(canvas, dict) or set(canvas) - {"items", "locked", "layers"} != {
        "positions",
        "parents",
    }:
        raise Invalid
    validate_items(canvas.get("items", []))
    identifiers = {str(i) for i in range(count + 2)} if count else set()
    identifiers.update("art-" + item["id"] for item in canvas.get("items", []))
    for key in ("locked", "layers"):
        ids = canvas.get(key, [])
        if (
            not isinstance(ids, list)
            or len(ids) > len(identifiers)
            or not all(isinstance(i, str) and i in identifiers for i in ids)
            or len(set(ids)) != len(ids)
        ):
            raise Invalid
    positions = canvas["positions"]
    if not isinstance(positions, list) or len(positions) != count + 2:
        raise Invalid
    for point in positions:
        if (
            not isinstance(point, dict)
            or set(point) != {"x", "y"}
            or not all(type(n) in (int, float) and -100000 <= n <= 100000 for n in point.values())
        ):
            raise Invalid
    parents = canvas["parents"]
    if (
        not isinstance(parents, list)
        or len(parents) != count
        or not all(type(n) is int and 1 <= n < count + 2 for n in parents)
    ):
        raise Invalid
    return ordered(flow["steps"], parents)


def ordered(steps: list, parents: list) -> list[tuple[int, int]]:
    pending = dict(enumerate(parents, 2))
    extras = {}
    for node, parent in pending.items():
        step = steps[node - 2]
        if isinstance(step, dict) and step.get("kind") == "join":
            inputs = step.get("inputs")
            if (
                not isinstance(inputs, list)
                or not 1 <= len(inputs) < len(steps)
                or not all(
                    type(i) is int and 2 <= i < len(steps) + 2 and i != parent for i in inputs
                )
                or len(set(inputs)) != len(inputs)
                or parent < 2
            ):
                raise Invalid
            extras[node] = inputs
    order = []
    while pending:
        ready = [
            i
            for i, parent in pending.items()
            if parent not in pending and not any(dep in pending for dep in extras.get(i, []))
        ]
        if not ready:
            raise Invalid
        for i in ready:
            order.append((i, pending.pop(i)))
    return order


def obj(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def classify(flow: dict, body: dict, kind: str) -> tuple[str, str]:
    if not isinstance(body, dict):
        raise Invalid
    if flow["source"] in {"githubApp", "github", "poll"}:
        if kind == "ping":
            return "ping", "GitHub"
        repo = obj(body.get("repository")).get("full_name")
        if not bounded(repo, 160, True) or repo.lower() not in {r.lower() for r in flow["repos"]}:
            return "repository", ""
        action = body.get("action")
        item = obj(body.get("pull_request" if kind == "pull_request" else "issue"))
        event = ""
        if kind == "pull_request" and isinstance(action, str):
            event = {
                "opened": "pr.opened",
                "closed": "pr.merged" if item.get("merged") is True else "pr.closed",
                "synchronize": "pr.updated",
                "review_requested": "pr.reviewRequested",
                "ready_for_review": "pr.ready",
            }.get(action, "")
        elif kind == "issues" and action in ("opened", "closed", "labeled"):
            event = f"issue.{action}"
        elif kind == "issue_comment" and action == "created":
            event = "comment"
        elif kind == "workflow_run" and action == "completed":
            item = obj(body.get("workflow_run"))
            if item.get("conclusion") == "failure":
                event = "ci.failed"
        number = item.get("number", item.get("id"))
        ref = f"{repo} #{number}" if type(number) is int else repo
        if event != flow["event"] or type(number) is not int:
            return "event", ref
        if flow["humans"] and any(
            obj(user).get("type") == "Bot"
            for user in (body.get("sender"), item.get("user"), item.get("actor"))
        ):
            return "bot", ref
        if flow["ready"] and item.get("draft"):
            return "draft", ref
        if flow["branch"] and flow["branch"] != obj(item.get("base")).get(
            "ref", item.get("head_branch")
        ):
            return "branch", ref
        labels = item.get("labels")
        if flow["labels"] and (
            not isinstance(labels, list)
            or not any(obj(label).get("name") in flow["labels"] for label in labels)
        ):
            return "label", ref
    else:
        ref = flow["event"] or flow["source"]
        if flow["source"] == "wake":
            from kiro_crew.dashboard.handlers.members_app import is_wake_ref

            if (
                set(body) != {"ref", "bot"}
                or not is_wake_ref(body.get("ref"))
                or body["bot"] != flow["wakeBot"]
            ):
                return "event", ref
            ref = body["ref"]
        if flow["source"] == "composio":
            meta = obj(body.get("metadata"))
            account = meta.get("connected_account_id")
            if (
                body.get("type") != "composio.trigger.message"
                or meta.get("trigger_slug") != ref
                or not isinstance(account, str)
                or hashlib.sha256(account.encode()).hexdigest()[:24] != flow["triggerAccount"]
            ):
                return "event", ref
        if flow["source"] == "webhook" and flow["event"] and body.get("type") != flow["event"]:
            return "event", ref
    if flow["path"]:
        value: object = body
        for part in flow["path"].split("."):
            value = obj(value).get(part)
        if (
            not isinstance(value, (str, int, float))
            or str(value if not isinstance(value, bool) else json.dumps(value)) != flow["equals"]
        ):
            return "condition", ref
    return "queued", ref


class Flows:
    def __init__(self, root: Path, key: bytes):
        folder = root / "event-flows"
        mkdirs_owner_only(folder)
        self.path = folder / "flows.sqlite"
        self.key = key
        self.on_change: Callable[[], None] | None = None
        with self.transaction() as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS flows(id TEXT PRIMARY KEY, spec TEXT, salt TEXT, mac TEXT, since REAL, error TEXT)"
            )
            db.execute(
                """CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY, flow TEXT, revision TEXT, created REAL, delivery TEXT, digest TEXT, ref TEXT, status TEXT, payload TEXT, result TEXT DEFAULT '', step INTEGER DEFAULT 0, UNIQUE(flow,delivery))"""
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS flow_versions(id TEXT,spec TEXT,salt TEXT,mac TEXT,created REAL)"
            )
            from kiro_crew import flow_usage

            flow_usage.setup(db)
            db.execute(
                "CREATE TABLE IF NOT EXISTS desktop_notes(bot TEXT PRIMARY KEY, note TEXT, mac TEXT)"
            )
            db.execute("""CREATE TABLE IF NOT EXISTS flow_memory(
                flow TEXT, name TEXT, value TEXT, mac TEXT, PRIMARY KEY(flow,name))""")
            db.execute("""CREATE TABLE IF NOT EXISTS flow_turns(
                run INTEGER REFERENCES runs(id) ON DELETE CASCADE, node INTEGER,
                session TEXT, data TEXT, mac TEXT, PRIMARY KEY(run,node,session))""")
            columns = {r["name"] for r in db.execute("PRAGMA table_info(runs)")}
            if "progress" not in columns:
                db.execute("ALTER TABLE runs ADD COLUMN progress TEXT")
                db.execute("ALTER TABLE runs ADD COLUMN wake REAL")
            db.execute("CREATE INDEX IF NOT EXISTS receipts ON runs(flow,digest)")

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                db.execute("BEGIN IMMEDIATE")
                yield db
            if db.total_changes and self.on_change:
                self.on_change()
        finally:
            db.close()

    def sign(self, text: str) -> str:
        return hmac.digest(self.key, text.encode(), "sha256").hex()

    def read(self, row: sqlite3.Row) -> dict:
        if not row or not hmac.compare_digest(row["mac"], self.sign(row["salt"] + row["spec"])):
            raise Invalid
        flow = json.loads(row["spec"])
        if flow["id"] != row["id"]:
            raise Invalid
        return flow

    def lookup(self, key: str) -> tuple[dict, str]:
        with self.transaction() as db:
            row = db.execute("SELECT * FROM flows WHERE id=?", (key,)).fetchone()
            if row is None:
                raise MissingFlow
            flow = self.read(row)
            return flow, self.sign("secret:" + key + row["salt"])

    def save(self, item: dict, bots: set[str], rotate: bool = False) -> dict:
        validate(item, bots)
        key = item.get("id")
        with self.transaction() as db:
            for step in item["steps"]:
                if step.get("kind") == "subflow":
                    child = self.read(
                        db.execute("SELECT * FROM flows WHERE id=?", (step["flow"],)).fetchone()
                    )
                    if (
                        child["id"] == key
                        or child["source"] != "manual"
                        or child["revision"] != step["revision"]
                        or any(x.get("kind") == "subflow" for x in child["steps"])
                    ):
                        raise Invalid
            salt = secrets.token_hex(16)
            if key is not None:
                if not bounded(key, 40, True):
                    raise Invalid
                row = db.execute("SELECT * FROM flows WHERE id=?", (key,)).fetchone()
                old = self.read(row)
                if old["revision"] != item.get("revision"):
                    raise Invalid
                if item != old:
                    db.execute(
                        "INSERT INTO flow_versions SELECT id,spec,salt,mac,? FROM flows WHERE id=?",
                        (time.time(), key),
                    )
                    db.execute(
                        "DELETE FROM flow_versions WHERE id=? AND rowid NOT IN (SELECT rowid FROM flow_versions WHERE id=? ORDER BY rowid DESC LIMIT 20)",
                        (key, key),
                    )
                if not rotate and old["source"] == item["source"]:
                    salt = row["salt"]
                    if (old | {"canvas": None}) == (item | {"canvas": None}) and plan(old) == plan(
                        item
                    ):
                        spec = json.dumps(item)
                        db.execute(
                            "UPDATE flows SET spec=?,mac=? WHERE id=?",
                            (spec, self.sign(salt + spec), key),
                        )
                        return item
                db.execute(
                    "UPDATE runs SET status='changed', payload=NULL WHERE flow=? AND status IN ('queued','waiting','approval','failed','interrupted') AND payload IS NOT NULL",
                    (key,),
                )
            else:
                key = secrets.token_hex(16)
            flow = item | {"id": key, "revision": secrets.token_hex(12)}
            spec = json.dumps(flow)
            db.execute(
                "INSERT OR REPLACE INTO flows VALUES(?,?,?,?,?,?)",
                (key, spec, salt, self.sign(salt + spec), time.time(), ""),
            )
            return flow

    def versions(self, key: str) -> list[dict]:
        with self.transaction() as db:
            return [
                {"flow": self.read(row), "created": row["created"]}
                for row in db.execute(
                    "SELECT * FROM flow_versions WHERE id=? ORDER BY rowid DESC", (key,)
                )
            ]

    def tick(self) -> None:
        now = time.time()
        with self.transaction() as db:
            items = [(self.read(row), row["since"]) for row in db.execute("SELECT * FROM flows")]
        for item, since in items:
            if item["source"] != "schedule" or not item["active"]:
                continue
            seconds = item["minutes"] * 60
            if now - since < seconds:
                continue
            at = since + int((now - since) // seconds) * seconds
            self.enqueue(
                item["id"],
                {"scheduled_at": at},
                "",
                "tick:" + item["revision"] + ":" + str(at),
                item["revision"],
            )
            with self.transaction() as db:
                db.execute(
                    "UPDATE flows SET since=? WHERE id=? AND since=?",
                    (at, item["id"], since),
                )

    def child(self, step: dict, delivery: str, data: dict, started: bool) -> tuple[str, str]:
        flow, _ = self.lookup(step["flow"])
        if flow["revision"] != step["revision"] or flow["source"] != "manual":
            raise Invalid
        if not started:
            self.enqueue(step["flow"], data, "", delivery, step["revision"], manual=True)
        with self.transaction() as db:
            row = db.execute(
                "SELECT status,result FROM runs WHERE flow=? AND delivery=?",
                (step["flow"], delivery),
            ).fetchone()
        if not row:
            raise Invalid
        return row["status"], row["result"]

    def usage_since(self, since: float, flow: str = "") -> list[dict]:
        from kiro_crew import flow_usage

        with self.transaction() as db:
            return flow_usage.read(db, self.sign, since, flow)

    def record_turn(self, run: int, node: int, turn: dict) -> None:
        answer = redact_turn(turn["answer"])
        data = json.dumps(
            {
                **turn,
                "prompt": redact_turn(turn["prompt"]),
                "answer": answer[:64000],
                "truncated": len(answer) > 64000,
            }
        )
        with self.transaction() as db:
            row = db.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
            if not row:
                raise Invalid
            from kiro_crew import flow_usage

            flow = self.read(
                db.execute("SELECT * FROM flows WHERE id=?", (row["flow"],)).fetchone()
            )
            if turn["status"] == "running" and (
                flow["revision"] != row["revision"] or row["status"] != "running"
            ):
                raise Invalid
            flow_usage.record(db, self.sign, flow, run, node, turn)
            session = turn["session"]
            mac = self.sign(
                json.dumps(["turn", run, row["delivery"], row["revision"], node, session]) + data
            )
            db.execute(
                """INSERT INTO flow_turns VALUES(?,?,?,?,?)
                ON CONFLICT(run,node,session) DO UPDATE SET data=excluded.data,mac=excluded.mac""",
                (run, node, session, data, mac),
            )

    def sessions(self, run: int, node: int) -> list[dict]:
        if (
            type(run) is not int
            or type(node) is not int
            or not 0 < run < 2**63
            or not 1 < node < 2**31
        ):
            raise Invalid
        with self.transaction() as db:
            row = db.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
            if not row or str(node) not in self.nodes(row):
                raise Invalid
            turns = []
            for record in db.execute(
                "SELECT * FROM flow_turns WHERE run=? AND node=? ORDER BY rowid",
                (run, node),
            ):
                mac = self.sign(
                    json.dumps(
                        [
                            "turn",
                            run,
                            row["delivery"],
                            row["revision"],
                            node,
                            record["session"],
                        ]
                    )
                    + record["data"]
                )
                if not hmac.compare_digest(mac, record["mac"]):
                    raise Invalid
                turn = json.loads(record["data"])
                if turn["status"] == "running" and row["status"] != "running":
                    turn["status"] = "interrupted"
                turns.append(turn)
            return turns

    def _run_progress(self, run: int) -> dict:
        if type(run) is not int:
            raise Invalid
        with self.transaction() as db:
            row = db.execute("SELECT * FROM runs WHERE id=?", (run,)).fetchone()
            if not row:
                raise Invalid
            return self.nodes(row)

    def inspect_run(self, run: int) -> dict:
        return {
            k: {
                name: v
                for name, v in n.items()
                if name in ("input", "output", "session", "attempt", "child")
            }
            for k, n in self._run_progress(run).items()
        }

    def event_shape(self, run: int) -> dict | None:
        from kiro_crew.flow_simulation import event_shape

        return event_shape(self._run_progress(run))

    def snapshot(self) -> dict:
        with self.transaction() as db:
            return {
                "flows": [
                    self.read(r) for r in db.execute("SELECT * FROM flows ORDER BY rowid DESC")
                ],
                "errors": {
                    r["id"]: r["error"] for r in db.execute("SELECT * FROM flows WHERE error!=''")
                },
                "runs": [
                    self.public_run(r)
                    for r in db.execute(
                        "SELECT id,flow,revision,delivery,progress,created,ref,status,result,step FROM runs WHERE id IN (SELECT id FROM runs ORDER BY id DESC LIMIT 100) OR status IN ('running','approval','waiting','interrupted') OR (status='failed' AND progress IS NOT NULL AND payload IS NOT NULL) ORDER BY id DESC"
                    )
                ],
            }

    def enqueue(
        self,
        key: str,
        body: dict,
        kind: str,
        delivery: str,
        revision: str = "",
        manual: bool = False,
    ) -> str:
        if not bounded(delivery, 160, True) or not isinstance(body, dict):
            raise Invalid
        raw = json.dumps(body, sort_keys=True, separators=(",", ":"), allow_nan=False)
        digest = hashlib.sha256(raw.encode()).hexdigest()
        with self.transaction() as db:
            flow = self.read(db.execute("SELECT * FROM flows WHERE id=?", (key,)).fetchone())
            if flow["source"] == "sketch":
                raise Invalid
            if revision and flow["revision"] != revision:
                raise Invalid
            status, ref = classify(flow, body, kind)
            if manual:
                status, ref = "queued", "manual"
                digest = delivery
            elif not flow["active"]:
                status = "paused"
            if db.execute(
                "SELECT 1 FROM runs WHERE flow=? AND (delivery=? OR digest=?)",
                (key, delivery, digest),
            ).fetchone():
                return "duplicate"
            if (
                status == "queued"
                and not manual
                and obj(body.get("sender")).get("type") == "Bot"
                and db.execute(
                    "SELECT count(*) FROM runs WHERE flow=? AND ref=? AND created>? AND status IN ('queued','running','completed','failed','waiting','approval')",
                    (key, ref, time.time() - 600),
                ).fetchone()[0]
                >= 3
            ):
                status = "cycle"
            if (
                status == "queued"
                and db.execute(
                    "SELECT count(*) FROM runs WHERE status IN ('queued','waiting','approval')"
                ).fetchone()[0]
                >= MAX_QUEUE
            ):
                raise OverflowError
            db.execute(
                "INSERT INTO runs(flow,revision,created,delivery,digest,ref,status,payload) VALUES(?,?,?,?,?,?,?,?)",
                (
                    key,
                    flow["revision"],
                    time.time(),
                    delivery,
                    digest,
                    ref,
                    status,
                    self.seal(flow, delivery, raw) if status == "queued" else None,
                ),
            )
            from kiro_crew import flow_usage

            flow_usage.compact(db, self.sign, MAX_HISTORY, time.time())
            return status

    def seal(self, flow: dict, delivery: str, raw: str) -> str:
        prefix = json.dumps(["delivery", flow["id"], flow["revision"], delivery])
        return self.sign(prefix + raw) + raw

    def signed_progress(self, row: sqlite3.Row, raw: str) -> str:
        return (
            self.sign(
                json.dumps(
                    [
                        "progress",
                        row["flow"],
                        row["revision"],
                        row["delivery"],
                        row["id"],
                    ]
                )
                + raw
            )
            + raw
        )

    def nodes(self, row: sqlite3.Row) -> dict:
        encoded = row["progress"]
        if encoded is None:
            return {}
        if not hmac.compare_digest(
            encoded.encode(), self.signed_progress(row, encoded[64:]).encode()
        ):
            raise Invalid
        return json.loads(encoded[64:])

    def public_run(self, row: sqlite3.Row) -> dict:
        result = dict(row)
        del result["delivery"], result["progress"]
        try:
            nodes = self.nodes(row)
        except Invalid:
            return result | {"status": "invalid", "nodes": {}}
        result["nodes"] = {
            n: {
                k: v
                for k, v in data.items()
                if k not in ("output", "input", "results", "launch", "eventFields")
            }
            for n, data in nodes.items()
        }
        return result

    def update(
        self,
        db: sqlite3.Connection,
        row: sqlite3.Row,
        nodes: dict,
        status: str,
        result: str,
        step: int,
    ) -> None:
        progress = self.signed_progress(row, json.dumps(nodes))
        wake = min(
            (n["wake"] for n in nodes.values() if n["status"] == "waiting"),
            default=None,
        )
        db.execute(
            "UPDATE runs SET progress=?,wake=?,status=?,result=?,step=?,payload=CASE WHEN ? IN ('completed','rejected','changed') THEN NULL ELSE payload END WHERE id=?",
            (progress, wake, status, result[:6000], step, status, row["id"]),
        )

    def checkpoint(self, run: int, nodes: dict, status: str, step: int, result: str = "") -> None:
        with self.transaction() as db:
            row = db.execute(
                "SELECT * FROM runs WHERE id=? AND status='running'", (run,)
            ).fetchone()
            if not row:
                raise Invalid
            flow = self.read(
                db.execute("SELECT * FROM flows WHERE id=?", (row["flow"],)).fetchone()
            )
            if flow["revision"] != row["revision"]:
                status = "changed"
            self.update(db, row, nodes, status, result, step)
        if status == "changed":
            raise Invalid

    def _memory_mac(self, flow: str, name: str, value: str) -> str:
        return self.sign(json.dumps(["memory", flow, name, value]))

    def recall(self, flow: str, name: str) -> str:
        with self.transaction() as db:
            item = db.execute(
                "SELECT * FROM flow_memory WHERE flow=? AND name=?", (flow, name)
            ).fetchone()
            if not item or not hmac.compare_digest(
                item["mac"], self._memory_mac(flow, name, item["value"])
            ):
                raise Invalid
            return item["value"]

    def respond(self, run: int, node: int, op: str, choice: str | None = None) -> None:
        if (
            type(run) is not int
            or type(node) is not int
            or op
            not in (
                "approve",
                "reject",
                "retry",
                "retryConfirmed",
                "acceptPartial",
                "resolveDecision",
            )
        ):
            raise Invalid
        with self.transaction() as db:
            row = db.execute(
                "SELECT * FROM runs WHERE id=? AND payload IS NOT NULL", (run,)
            ).fetchone()
            if not row or row["status"] not in (
                "approval",
                "waiting",
                "failed",
                "interrupted",
            ):
                raise Invalid
            nodes = self.nodes(row)
            current = nodes.get(str(node), {})
            status = "queued"
            partial = current.get("reason") == "degraded" and current.get("status") == "approval"
            if op == "acceptPartial":
                if not partial or not current.get("output"):
                    raise Invalid
                nodes[str(node)] = {
                    "status": "retry",
                    "session": current["session"],
                    "results": [*current["results"], current["output"]],
                }
            elif op in ("retry", "retryConfirmed"):
                if not partial and current.get("status") not in ("failed", "running"):
                    raise Invalid
                if (op == "retryConfirmed") != bool(
                    current.get("uncertain") or current.get("status") == "running"
                ):
                    raise Invalid
                if "results" in current:
                    nodes[str(node)] = {
                        "status": "retry",
                        "results": current["results"],
                    }
                else:
                    del nodes[str(node)]
            elif op == "reject" and (
                current.get("status") in ("approval", "failed")
                or (row["status"] == "interrupted" and current.get("status") == "running")
            ):
                current["status"] = status = "rejected"
            elif current.get("status") != "approval":
                raise Invalid
            elif current.get("reason") == "kas_launch":
                raise Invalid
            elif current.get("choices"):
                from kiro_crew.decisions.points import flow_route

                choices = current["choices"]
                if (
                    op != "resolveDecision"
                    or not isinstance(choice, str)
                    or choice not in flow_route.options(choices)
                ):
                    raise Invalid
                current.update(flow_route.resolved(choices, choice, "owner"))
                current.pop("detail", None)
            elif partial or op != "approve":
                raise Invalid
            elif current.get("reason") == "desktop_review":
                current.update(status="completed", origin="owner")
                current.pop("detail", None)
            elif current.get("reason") == "remember":
                key = current["key"]
                value = current["output"]
                db.execute(
                    "INSERT OR REPLACE INTO flow_memory VALUES(?,?,?,?)",
                    (row["flow"], key, value, self._memory_mac(row["flow"], key, value)),
                )
                current["status"] = "completed"
                current.pop("detail", None)
            else:
                current["status"] = "approved"
            self.update(db, row, nodes, status, "", node - 1)

    def claim(self) -> dict | None:
        with self.transaction() as db:
            row = db.execute(
                """SELECT r.* FROM runs r WHERE (status='queued' OR (status='waiting' AND wake<=?)) AND NOT EXISTS
                (SELECT 1 FROM runs s WHERE s.flow=r.flow AND s.ref=r.ref AND (s.status='running' OR (s.id<r.id AND s.status IN ('waiting','approval')))) ORDER BY id LIMIT 1""",
                (time.time(),),
            ).fetchone()
            if not row:
                return None
            flow = self.read(
                db.execute("SELECT * FROM flows WHERE id=?", (row["flow"],)).fetchone()
            )
            try:
                nodes = self.nodes(row)
            except Invalid:
                db.execute(
                    "UPDATE runs SET status='invalid',payload=NULL,progress=NULL WHERE id=?",
                    (row["id"],),
                )
                return None
            sealed = row["payload"] or ""
            raw = sealed[64:]
            if not hmac.compare_digest(
                self.seal(flow, row["delivery"], raw).encode(), sealed.encode()
            ):
                db.execute(
                    "UPDATE runs SET status='invalid', payload=NULL WHERE id=?",
                    (row["id"],),
                )
                return None
            db.execute("UPDATE runs SET status='running' WHERE id=?", (row["id"],))
            return {
                "id": row["id"],
                "flow": flow,
                "body": json.loads(raw),
                "nodes": nodes,
            }

    def _settle_run(
        self, db: sqlite3.Connection, row: sqlite3.Row, status: str, result: str, step: int
    ) -> None:
        try:
            nodes = self.nodes(row)
        except Invalid:
            db.execute(
                "UPDATE runs SET status='invalid',payload=NULL,progress=NULL WHERE id=?",
                (row["id"],),
            )
            return
        for state in nodes.values():
            if state["status"] == "running":
                state.update(reason="interrupted", uncertain=True)
                status = "interrupted"
        self.update(db, row, nodes, status, result, step)

    def finish(self, run: int, status: str, result: str, step: int = 0) -> None:
        with self.transaction() as db:
            row = db.execute(
                "SELECT * FROM runs WHERE id=? AND status='running'", (run,)
            ).fetchone()
            if row:
                self._settle_run(db, row, status, result, step)

    def recover(self) -> None:
        with self.transaction() as db:
            rows = db.execute("SELECT * FROM runs WHERE status='running'").fetchall()
            for row in rows:
                self._settle_run(db, row, "queued", "", row["step"])
