import hashlib
import hmac
import json

import pytest

from kiro_crew.event_flows import Flows, Invalid, classify, plan, verify


def flow(**changes):
    return dict(
        {
            "name": "Review",
            "source": "github",
            "event": "pr.opened",
            "repos": ["org/app"],
            "branch": "main",
            "labels": [],
            "humans": True,
            "ready": True,
            "active": True,
            "path": "",
            "equals": "",
            "steps": [{"bot": "mate", "prompt": "Review"}],
        },
        **changes,
    )


def payload(action="opened", merged=False):
    return {
        "action": action,
        "repository": {"full_name": "Org/App"},
        "sender": {"type": "User"},
        "pull_request": {
            "number": 12,
            "base": {"ref": "main"},
            "merged": merged,
            "head": {"sha": "abc"},
            "title": "title",
            "user": {"type": "User"},
        },
    }


def test_filters():
    assert classify(flow(), payload(), "pull_request")[0] == "queued"
    merged = flow(event="pr.merged")
    assert classify(merged, payload("closed"), "pull_request")[0] == "event"
    assert classify(merged, payload("closed", True), "pull_request")[0] == "queued"
    assert classify(flow(branch="dev"), payload(), "pull_request")[0] == "branch"
    assert (
        classify(flow(), payload() | {"sender": {"type": "Bot"}}, "pull_request")[0]
        == "bot"
    )
    assert classify(flow(labels=["qa"]), payload(), "pull_request")[0] == "label"
    assert classify(flow(repos=["a/b"]), payload(), "pull_request")[0] == "repository"
    assert classify(flow(), payload(), "ping")[0] == "ping"
    custom = flow(source="webhook", event="order", path="data.plan", equals="plus")
    assert (
        classify(custom, {"type": "order", "data": {"plan": "plus"}}, "")[0] == "queued"
    )
    assert classify(custom, {"type": "order"}, "")[0] == "condition"


def test_signature():
    body = b'{"action":"opened"}'
    signature = "sha256=" + hmac.digest(b"test", body, hashlib.sha256).hex()
    assert verify("test", body, signature)
    assert not verify("test", body + b" ", signature)
    assert not verify("test", body, "")


def test_queue(tmp_path):
    db = Flows(tmp_path, b"key")
    item = db.save(flow(), {"mate"})
    key = item["id"]
    assert db.enqueue(key, payload(), "pull_request", "1") == "queued"
    assert db.enqueue(key, payload(), "pull_request", "1") == "duplicate"
    assert db.enqueue(key, payload("closed"), "pull_request", "2") == "event"
    reopened = Flows(tmp_path, b"key")
    work = reopened.claim()
    assert work["flow"]["steps"] == item["steps"]
    assert db.claim() is None
    db.finish(work["id"], "completed", "ok")
    assert db.snapshot()["runs"][1]["result"] == "ok"
    assert db.enqueue(key, payload(), "pull_request", "3") == "duplicate"
    paused = db.save(item | {"active": False}, {"mate"})
    assert (
        db.enqueue(key, payload() | {"action": "synchronize"}, "pull_request", "4")
        == "paused"
    )
    with pytest.raises(Invalid):
        db.save(item, {"mate"})
    assert not paused["active"]


@pytest.mark.parametrize(
    "changes",
    [
        {"steps": []},
        {"active": "false"},
        {"repos": []},
        {"event": "unknown"},
        {"source": "script"},
        {"steps": [{"bot": "owner", "prompt": "go"}]},
    ],
)
def test_rejects_invalid(tmp_path, changes):
    with pytest.raises(Invalid):
        Flows(tmp_path, b"key").save(flow(**changes), {"mate"})


def test_poll(tmp_path):
    from kiro_crew.dashboard.handlers.event_flows import poll
    from datetime import datetime, timezone

    db = Flows(tmp_path, b"key")
    db.save(flow(source="poll", event="pr.merged"), {"mate"})
    now = datetime.now(timezone.utc).isoformat()
    recent = payload()["pull_request"] | {"merged_at": now, "updated_at": now}
    poll(db, lambda repo, page: [recent])
    assert db.claim()["body"]["pull_request"]["merged"]
    poll(db, lambda repo, page: [recent])
    assert db.claim() is None


@pytest.mark.asyncio
async def test_intake(tmp_path, monkeypatch):
    from aiohttp.test_utils import TestClient, TestServer
    from aiohttp import web
    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    item = db.save(flow(), {"mate"})
    key = item["id"]
    app = web.Application()
    app[api.STORE] = db
    app.router.add_post("/events", api.receive)
    monkeypatch.setattr(api, "enabled", lambda: True)
    async with TestClient(TestServer(app)) as client:
        url = f"/events?id={key}"
        data = json.dumps(payload()).encode()
        headers = {
            "X-GitHub-Delivery": "abc",
            "X-GitHub-Event": "pull_request",
            "Content-Type": "application/json",
        }
        assert (await client.post(url, data=data, headers=headers)).status == 401
        headers["X-Hub-Signature-256"] = (
            "sha256=" + hmac.digest(db.lookup(key)[1].encode(), data, "sha256").hex()
        )
        assert (await client.post(url, data=data, headers=headers)).status == 202
        assert db.claim()["flow"] == item
        db.save(item, {"mate"}, rotate=True)
        assert (await client.post(url, data=data, headers=headers)).status == 401


def test_loop_limit_and_tamper(tmp_path):
    db = Flows(tmp_path, b"key")
    key = db.save(flow(humans=False), {"mate"})["id"]
    body = payload() | {"sender": {"type": "Bot"}}
    for i in range(4):
        outcome = db.enqueue(key, body | {"sequence": i}, "pull_request", str(i))
        assert outcome == ("queued" if i < 3 else "cycle")
    with db.transaction() as conn:
        conn.execute("UPDATE runs SET payload='{}' WHERE id=1")
    assert db.claim() is None
    assert db.snapshot()["runs"][-1]["status"] == "invalid"
    assert db.claim()["id"] == 2
    assert db.claim() is None
    db.recover()
    assert db.claim()["id"] == 3


@pytest.mark.asyncio
async def test_two_steps(tmp_path, monkeypatch):
    from kiro_crew.dashboard.handlers import event_flows as api, hooks

    db = Flows(tmp_path, b"key")
    item = db.save(
        flow(
            steps=[{"bot": "mate", "prompt": "review"}, {"bot": "qa", "prompt": "test"}]
        ),
        {"mate", "qa"},
    )
    db.enqueue(item["id"], payload(), "pull_request", "1")
    monkeypatch.setattr(api, "execution", lambda bot: bot)
    calls = []

    async def run(state, key, message, *args, execution_context):
        calls.append((execution_context, message))
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        return "completed", "review result" if len(calls) == 1 else "ok"

    monkeypatch.setattr(hooks, "_run_hook_agent", run)
    await api.execute({"state": None}, db, db.claim())
    assert [b for b, _ in calls] == ["mate", "qa"]
    assert "review result" in calls[-1][1]
    assert db.snapshot()["runs"][0]["result"] == "ok"


def test_eligible_bots(monkeypatch):
    from kiro_crew.dashboard.handlers import event_flows as api
    from types import SimpleNamespace

    monkeypatch.setattr(
        api.bot_permissions,
        "catalog",
        lambda: ({"default": "default", "mate": "Mate"}, []),
    )
    monkeypatch.setattr(
        api.KiroCrewConfig,
        "load",
        lambda: SimpleNamespace(
            agents={
                "default": SimpleNamespace(member_id=None),
                "Mate": SimpleNamespace(member_id="mate"),
            }
        ),
    )
    assert api.available_bots() == {"mate": "Mate"}


@pytest.mark.asyncio
async def test_signed_custom_delivery_to_history(tmp_path, monkeypatch):
    from aiohttp.test_utils import TestClient, TestServer
    from aiohttp import web
    from kiro_crew.dashboard.handlers import event_flows as api, hooks
    from kiro_crew.dashboard.token_auth_paths import (
        _BYPASS_EXACT_METHODS,
        CSRF_EXEMPT_EXACT_METHODS,
    )

    for table in (_BYPASS_EXACT_METHODS, CSRF_EXEMPT_EXACT_METHODS):
        assert table["/api/flow-events"] == {"POST"}
        assert "/api/event-flows" not in table
    db = Flows(tmp_path, b"secret")
    monkeypatch.setattr(api, "enabled", lambda: True)
    monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Mate"})
    spec = flow(source="webhook", event="order", path="data.plan", equals="pro")
    saved = api.manage(db, {"op": "save", "flow": spec})
    item = saved["flow"]
    body = {"type": "order", "id": "order-25", "data": {"plan": "pro"}}
    assert (
        api.manage(db, {"op": "preview", "flow": item, "sample": body})["status"]
        == "queued"
    )
    assert not db.snapshot()["runs"]
    app = web.Application()
    app[api.STORE] = db
    app.router.add_post("/api/flow-events", api.receive)
    monkeypatch.setattr(api, "execution", lambda bot: bot)

    async def run(state, key, message, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        assert execution_context == "mate"
        assert "order-25" in message
        return "completed", "ok"

    monkeypatch.setattr(hooks, "_run_hook_agent", run)
    async with TestClient(TestServer(app)) as client:
        url = "/api/flow-events?id=" + item["id"]
        data = json.dumps(body).encode()
        headers = {
            "Content-Type": "application/json",
            "X-Kiro-Signature": "sha256="
            + hmac.digest(saved["secret"].encode(), data, "sha256").hex(),
        }
        for status in ("queued", "duplicate"):
            res = await client.post(url, headers=headers, data=data)
            assert (await res.json())["status"] == status
        await api.execute({"state": None}, db, db.claim())
        assert db.claim() is None
        assert db.snapshot()["runs"][0]["result"] == "ok"
        api.manage(db, {"op": "remove", "id": item["id"], "revision": item["revision"]})
        assert not db.snapshot()["runs"]
        assert (await client.post(url, headers=headers, data=data)).status == 401


def test_canvas_roundtrip_and_legacy(tmp_path):
    from kiro_crew.event_flows import plan

    db = Flows(tmp_path, b"key")
    steps = [{"bot": "mate", "prompt": str(i)} for i in range(3)]
    legacy = db.save(flow(steps=steps), {"mate"})
    assert plan(legacy) == [(2, 1), (3, 2), (4, 3)]
    canvas = {
        "positions": [{"x": -120 + i * 300, "y": 50} for i in range(5)],
        "parents": [4, 1, 1],
    }
    saved = db.save(legacy | {"canvas": canvas}, {"mate"})
    assert db.lookup(saved["id"])[0]["canvas"] == canvas
    assert plan(saved) == [(3, 1), (4, 1), (2, 4)]
    for invalid in [
        {"parents": [3, 2, 1]},
        {"parents": [0, 1, 1]},
        {"parents": [1, 1, 4]},
        {"parents": [1, 2, 9]},
        {"parents": [1, 2]},
        {"positions": [{"x": 1e20, "y": 0}] * 5},
    ]:
        with pytest.raises(Invalid):
            db.save(saved | {"canvas": canvas | invalid}, {"mate"})


@pytest.mark.asyncio
async def test_branches_receive_only_their_parent(tmp_path, monkeypatch):
    from kiro_crew.dashboard.handlers import event_flows as api, hooks

    db = Flows(tmp_path, b"key")
    steps = [{"bot": "mate", "prompt": str(i)} for i in range(3)]
    spec = flow(
        steps=steps,
        canvas={
            "positions": [{"x": i * 300, "y": 0} for i in range(5)],
            "parents": [1, 2, 2],
        },
    )
    item = db.save(spec, {"mate"})
    db.enqueue(item["id"], payload(), "pull_request", "abc")
    calls = []

    async def run(state, key, message, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        calls.append(json.loads(message.splitlines()[-1])["previous"])
        return "completed", f"answer-{len(calls)}"

    monkeypatch.setattr(api, "execution", lambda bot: bot)
    monkeypatch.setattr(hooks, "_run_hook_agent", run)
    await api.execute({"state": None}, db, db.claim())
    assert calls == ["", "answer-1", "answer-1"]
    result = db.snapshot()["runs"][0]["result"]
    assert "answer-2" in result and "answer-3" in result


def test_move_does_not_cancel_waiting_runs(tmp_path):
    db = Flows(tmp_path, b"key")
    old = db.save(flow(), {"mate"})
    db.enqueue(old["id"], payload(), "pull_request", "test")
    canvas = {
        "parents": [1],
        "positions": [{"x": 10, "y": 20}, {"x": 410, "y": 20}, {"x": 810, "y": 20}],
    }
    moved = db.save(old | {"canvas": canvas}, {"mate"})
    assert db.snapshot()["runs"][0]["status"] == "queued"
    assert db.claim()["flow"] == moved
    db.enqueue(old["id"], payload() | {"number": 35}, "pull_request", "test2")
    db.save(moved | {"branch": "beta"}, {"mate"})
    assert db.snapshot()["runs"][0]["status"] == "changed"


def sketch():
    note = {
        "id": "n1",
        "kind": "note",
        "x": 0,
        "y": 5,
        "width": 210,
        "height": 150,
        "color": "lemon",
        "text": "Validar",
        "points": [],
        "comments": ["Revisar?"],
    }
    return flow(
        source="sketch",
        active=False,
        steps=[],
        event="",
        repos=[],
        canvas={
            "positions": [{"x": 0, "y": 0}, {"x": 320, "y": 0}],
            "parents": [],
            "items": [note],
        },
    )


def test_sketch_is_inert_and_can_be_converted(tmp_path):
    db = Flows(tmp_path, b"key")
    draft = db.save(sketch(), set())
    assert db.lookup(draft["id"])[0] == draft
    for manual in (True, False):
        with pytest.raises(Invalid):
            db.enqueue(draft["id"], {}, "", "test", manual=manual)
    with pytest.raises(Invalid):
        db.save(draft | {"active": True}, set())
    canvas = draft["canvas"]
    converted = db.save(
        draft
        | {
            "source": "manual",
            "steps": [{"bot": "mate", "prompt": "Validar"}],
            "canvas": canvas
            | {"parents": [1], "positions": canvas["positions"] + [{"x": 650, "y": 0}]},
        },
        {"mate"},
    )
    assert converted["canvas"]["items"] == canvas["items"]
    assert plan(converted) == [(2, 1)]


@pytest.mark.parametrize(
    "patch",
    [
        {"width": -1},
        {"kind": "script"},
        {"text": 42},
        {"x": float("inf")},
        {"points": [["bogus", 2]]},
        {"comments": [{}]},
        {"color": "url(x)"},
        {"kind": "pen", "points": []},
        {"bot": "other"},
    ],
)
def test_reject_bad_items(tmp_path, patch):
    item = sketch()
    item["canvas"]["items"][0].update(patch)
    with pytest.raises(Invalid):
        Flows(tmp_path, b"key").save(item, set())


def test_notes_do_not_interrupt_live_work(tmp_path):
    db = Flows(tmp_path, b"key")
    item = db.save(flow(), {"mate"})
    db.enqueue(item["id"], payload(), "pull_request", "event")
    canvas = sketch()["canvas"]
    canvas["positions"].append({"x": 640, "y": 0})
    canvas["parents"] = [1]
    changed = db.save(item | {"canvas": canvas}, {"mate"})
    assert db.claim()["flow"] == changed
