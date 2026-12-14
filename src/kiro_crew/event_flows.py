from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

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


class Invalid(ValueError):
    pass


def verify(secret: str, body: bytes, signature: str) -> bool:
    expected = "sha256=" + hmac.digest(secret.encode(), body, "sha256").hex()
    return signature.isascii() and hmac.compare_digest(expected, signature)


def bounded(value: object, size: int, required: bool = False) -> bool:
    return (
        isinstance(value, str)
        and len(value) <= size
        and (not required or bool(value.strip()))
        and "\x00" not in value
    )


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
    if not isinstance(flow, dict) or set(flow) - {"id", "revision", "canvas"} != fields:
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
    if flow["source"] not in {"github", "webhook", "manual", "poll"}:
        raise Invalid
    if flow["source"] in {"github", "poll"}:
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
    if not isinstance(steps, list) or not 1 <= len(steps) <= 8:
        raise Invalid
    for step in steps:
        if (
            not isinstance(step, dict)
            or set(step) != {"bot", "prompt"}
            or not bounded(step["prompt"], 4000, True)
            or not bounded(step["bot"], 180, True)
            or step["bot"] not in bots
        ):
            raise Invalid

    plan(flow)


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
            if len(points) < 2 or (
                item["kind"] in {"line", "arrow"} and len(points) != 2
            ):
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
        return [(i + 2, i + 1) for i in range(count)]
    canvas = flow["canvas"]
    if not isinstance(canvas, dict) or set(canvas) - {"items"} != {
        "positions",
        "parents",
    }:
        raise Invalid
    validate_items(canvas.get("items", []))
    positions = canvas["positions"]
    if not isinstance(positions, list) or len(positions) != count + 2:
        raise Invalid
    for point in positions:
        if (
            not isinstance(point, dict)
            or set(point) != {"x", "y"}
            or not all(
                type(n) in (int, float) and -100000 <= n <= 100000
                for n in point.values()
            )
        ):
            raise Invalid
    parents = canvas["parents"]
    if (
        not isinstance(parents, list)
        or len(parents) != count
        or not all(type(n) is int and 1 <= n < count + 2 for n in parents)
    ):
        raise Invalid
    pending = dict(enumerate(parents, 2))
    order = []
    while pending:
        ready = [i for i, parent in pending.items() if parent not in pending]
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
    if flow["source"] in {"github", "poll"}:
        if kind == "ping":
            return "ping", "GitHub"
        repo = obj(body.get("repository")).get("full_name")
        if not bounded(repo, 160, True) or repo.lower() not in {
            r.lower() for r in flow["repos"]
        }:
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
        if (
            flow["source"] == "webhook"
            and flow["event"]
            and body.get("type") != flow["event"]
        ):
            return "event", ref
    if flow["path"]:
        value = body
        for part in flow["path"].split("."):
            value = obj(value).get(part)
        if (
            not isinstance(value, (str, int, float))
            or str(value if not isinstance(value, bool) else json.dumps(value))
            != flow["equals"]
        ):
            return "condition", ref
    return "queued", ref


class Flows:
    def __init__(self, root: Path, key: bytes):
        folder = root / "event-flows"
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.path = folder / "flows.sqlite"
        self.key = key
        with self.transaction() as db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS flows(id TEXT PRIMARY KEY, spec TEXT, salt TEXT, mac TEXT, since REAL, error TEXT)"
            )
            db.execute(
                """CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY, flow TEXT, revision TEXT, created REAL, delivery TEXT, digest TEXT, ref TEXT, status TEXT, payload TEXT, result TEXT DEFAULT '', step INTEGER DEFAULT 0, UNIQUE(flow,delivery))"""
            )
            db.execute("CREATE INDEX IF NOT EXISTS receipts ON runs(flow,digest)")

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("BEGIN IMMEDIATE")
                yield db
        finally:
            db.close()

    def sign(self, text: str) -> str:
        return hmac.digest(self.key, text.encode(), "sha256").hex()

    def read(self, row: sqlite3.Row) -> dict:
        if not row or not hmac.compare_digest(
            row["mac"], self.sign(row["salt"] + row["spec"])
        ):
            raise Invalid
        flow = json.loads(row["spec"])
        if flow["id"] != row["id"]:
            raise Invalid
        return flow

    def lookup(self, key: str) -> tuple[dict, str]:
        with self.transaction() as db:
            row = db.execute("SELECT * FROM flows WHERE id=?", (key,)).fetchone()
            flow = self.read(row)
            return flow, self.sign("secret:" + key + row["salt"])

    def save(self, item: dict, bots: set[str], rotate: bool = False) -> dict:
        validate(item, bots)
        key = item.get("id")
        with self.transaction() as db:
            salt = secrets.token_hex(16)
            if key is not None:
                if not bounded(key, 40, True):
                    raise Invalid
                row = db.execute("SELECT * FROM flows WHERE id=?", (key,)).fetchone()
                old = self.read(row)
                if old["revision"] != item.get("revision"):
                    raise Invalid
                if not rotate and old["source"] == item["source"]:
                    salt = row["salt"]
                    if (old | {"canvas": None}) == (item | {"canvas": None}) and plan(
                        old
                    ) == plan(item):
                        spec = json.dumps(item)
                        db.execute(
                            "UPDATE flows SET spec=?,mac=? WHERE id=?",
                            (spec, self.sign(salt + spec), key),
                        )
                        return item
                db.execute(
                    "UPDATE runs SET status='changed', payload=NULL WHERE flow=? AND status='queued'",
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

    def snapshot(self) -> dict:
        with self.transaction() as db:
            return {
                "flows": [
                    self.read(r)
                    for r in db.execute("SELECT * FROM flows ORDER BY rowid DESC")
                ],
                "errors": {
                    r["id"]: r["error"]
                    for r in db.execute("SELECT * FROM flows WHERE error!=''")
                },
                "runs": [
                    dict(r)
                    for r in db.execute(
                        "SELECT id,flow,created,ref,status,result,step FROM runs ORDER BY id DESC LIMIT 100"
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
            flow = self.read(
                db.execute("SELECT * FROM flows WHERE id=?", (key,)).fetchone()
            )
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
                    "SELECT count(*) FROM runs WHERE flow=? AND ref=? AND created>? AND status IN ('queued','running','completed','failed')",
                    (key, ref, time.time() - 600),
                ).fetchone()[0]
                >= 3
            ):
                status = "cycle"
            if (
                status == "queued"
                and db.execute(
                    "SELECT count(*) FROM runs WHERE status='queued'"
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
            db.execute(
                "DELETE FROM runs WHERE id IN (SELECT id FROM runs WHERE status NOT IN ('running','queued') ORDER BY id DESC LIMIT -1 OFFSET ?)",
                (MAX_HISTORY,),
            )
            return status

    def seal(self, flow: dict, delivery: str, raw: str) -> str:
        prefix = json.dumps(["delivery", flow["id"], flow["revision"], delivery])
        return self.sign(prefix + raw) + raw

    def claim(self) -> dict | None:
        with self.transaction() as db:
            row = db.execute("""SELECT r.* FROM runs r WHERE status='queued' AND NOT EXISTS
                (SELECT 1 FROM runs s WHERE s.flow=r.flow AND s.ref=r.ref AND s.status='running') ORDER BY id LIMIT 1""").fetchone()
            if not row:
                return None
            flow = self.read(
                db.execute("SELECT * FROM flows WHERE id=?", (row["flow"],)).fetchone()
            )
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
            db.execute(
                "UPDATE runs SET status='running',payload=NULL WHERE id=?", (row["id"],)
            )
            return {"id": row["id"], "flow": flow, "body": json.loads(raw)}

    def finish(self, run: int, status: str, result: str, step: int = 0) -> None:
        with self.transaction() as db:
            db.execute(
                "UPDATE runs SET status=?, result=?, step=? WHERE id=?",
                (status, result[:6000], step, run),
            )

    def recover(self) -> None:
        with self.transaction() as db:
            db.execute("UPDATE runs SET status='interrupted' WHERE status='running'")
