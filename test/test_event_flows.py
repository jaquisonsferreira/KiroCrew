import hashlib
import hmac
import json

import pytest

from kiro_crew.event_flows import Flows, Invalid, classify, plan, verify
from kiro_crew.testing.wait import await_until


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
    assert classify(flow(), payload() | {"sender": {"type": "Bot"}}, "pull_request")[0] == "bot"
    assert classify(flow(labels=["qa"]), payload(), "pull_request")[0] == "label"
    assert classify(flow(repos=["a/b"]), payload(), "pull_request")[0] == "repository"
    assert classify(flow(), payload(), "ping")[0] == "ping"
    custom = flow(source="webhook", event="order", path="data.plan", equals="plus")
    assert classify(custom, {"type": "order", "data": {"plan": "plus"}}, "")[0] == "queued"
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
    assert db.enqueue(key, payload() | {"action": "synchronize"}, "pull_request", "4") == "paused"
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
    from datetime import datetime, timezone

    from kiro_crew.dashboard.handlers.event_flows import poll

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
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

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
    db.checkpoint(2, {"2": {"status": "running"}}, "running", 1)
    assert db.claim() is None
    db.recover()
    assert db.claim()["id"] == 3


@pytest.mark.asyncio
async def test_two_steps(tmp_path, monkeypatch):
    from kiro_crew.dashboard.handlers import event_flows as api
    from kiro_crew.dashboard.handlers import hooks

    db = Flows(tmp_path, b"key")
    item = db.save(
        flow(steps=[{"bot": "mate", "prompt": "review"}, {"bot": "qa", "prompt": "test"}]),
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
    from types import SimpleNamespace

    from kiro_crew.dashboard.handlers import event_flows as api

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
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.dashboard.handlers import event_flows as api
    from kiro_crew.dashboard.handlers import hooks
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
    assert api.manage(db, {"op": "preview", "flow": item, "sample": body})["status"] == "queued"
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
        assert (await client.post(url, json=body)).status == 401
        assert (await client.post(url, headers=headers, data=data + b" ")).status == 401
        assert not db.snapshot()["runs"]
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
    from kiro_crew.dashboard.handlers import event_flows as api
    from kiro_crew.dashboard.handlers import hooks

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


@pytest.mark.asyncio
async def test_persistent_branches(tmp_path, monkeypatch):
    import time

    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    steps = [
        {"kind": "condition", "path": "event.action", "value": "opened"},
        {"kind": "wait", "seconds": 5, "branch": "yes"},
        {"kind": "approval", "prompt": "No", "branch": "no"},
        {"kind": "approval", "prompt": "Confirm {{event.action}}"},
    ]
    item = db.save(
        flow(
            steps=steps,
            canvas={
                "positions": [{"x": i, "y": 0} for i in range(6)],
                "parents": [1, 2, 2, 3],
            },
        ),
        set(),
    )
    db.enqueue(item["id"], payload(), "pull_request", "event")
    await api.execute({}, db, db.claim())
    assert db.claim() is None
    now = time.time()
    monkeypatch.setattr(time, "time", lambda: now + 10)
    db = Flows(tmp_path, b"key")
    await api.execute({}, db, db.claim())
    run = db.snapshot()["runs"][0]
    assert run["nodes"]["4"]["status"] == "skipped"
    assert run["nodes"]["5"]["detail"] == "Confirm opened"
    db.respond(run["id"], 5, "approve")
    with pytest.raises(Invalid):
        db.respond(run["id"], 5, "approve")
    await api.execute({}, db, db.claim())
    assert db.snapshot()["runs"][0]["status"] == "completed"


@pytest.mark.asyncio
async def test_parallel_retry(tmp_path, monkeypatch):
    import asyncio

    from kiro_crew.dashboard.handlers import event_flows as api
    from kiro_crew.dashboard.handlers import hooks

    db = Flows(tmp_path, b"key")
    steps = [{"bot": "mate", "prompt": x} for x in ["first", "second"]]
    item = db.save(
        flow(
            steps=steps,
            canvas={
                "positions": [{"x": i, "y": 0} for i in range(4)],
                "parents": [1, 1],
            },
        ),
        {"mate"},
    )
    db.enqueue(item["id"], payload(), "pull_request", "event")
    calls = []
    ready = asyncio.Event()

    async def run(state, key, message, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        name = message.splitlines()[0]
        calls.append(name)
        if len(calls) == 2:
            ready.set()
        await await_until(ready, what="both independent flow branches to start")
        return ("failed", "error") if name == "first" and len(calls) == 2 else ("completed", name)

    monkeypatch.setattr(api, "execution", lambda bot: bot)
    monkeypatch.setattr(hooks, "_run_hook_agent", run)
    await api.execute({"state": None}, db, db.claim())
    run = db.snapshot()["runs"][0]
    db.respond(run["id"], 2, "retry")
    await api.execute({"state": None}, db, db.claim())
    assert sorted(calls) == ["first", "first", "second"]
    assert db.snapshot()["runs"][0]["status"] == "completed"


@pytest.mark.asyncio
async def test_approved_action(tmp_path, monkeypatch):
    from kiro_crew import composio_apps as apps
    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    calls = []

    async def invoke(who, body, *, expected_account):
        calls.append((who, expected_account, body["arguments"]))
        return {"ok": True}

    monkeypatch.setattr(apps, "invoke", invoke)
    monkeypatch.setattr(api, "execution", lambda bot: bot)
    account = "a" * 24
    monkeypatch.setattr(
        apps,
        "flow_catalog",
        lambda bots: [
            dict(id=account, bot="mate", app="github", alias="Git", tools=["GITHUB_TEST"])
        ],
    )
    item = db.save(
        flow(
            steps=[
                dict(
                    kind="composio",
                    bot="mate",
                    app="github",
                    account=account,
                    tool="GITHUB_TEST",
                    arguments='{"number":"{{event.pull_request.number}}"}',
                )
            ]
        ),
        {"mate"},
    )
    db.enqueue(item["id"], payload(), "pull_request", "event")
    await api.execute({}, db, db.claim())
    assert not calls
    db.respond(1, 2, "approve")
    await api.execute({}, db, db.claim())
    assert calls == [("bot:mate", account, {"number": 12})]


def test_composio_delivery():
    import base64
    import time

    from kiro_crew.event_flows import verify_composio

    raw = b"{}"
    stamp = str(int(time.time()))
    sig = (
        "v1,"
        + base64.b64encode(
            hmac.digest(b"example", b"msg." + stamp.encode() + b"." + raw, "sha256")
        ).decode()
    )
    assert verify_composio("example", raw, "msg", stamp, sig)
    assert not verify_composio("example", raw, "other", stamp, sig)
    assert not verify_composio("example", raw, "msg", "0", sig)
    body = {
        "type": "composio.trigger.message",
        "metadata": {"trigger_slug": "GITHUB_STAR", "connected_account_id": "ca_demo"},
    }
    spec = flow(
        source="composio",
        event="GITHUB_STAR",
        triggerAccount=hashlib.sha256(b"ca_demo").hexdigest()[:24],
    )
    assert classify(spec, body, "")[0] == "queued"
    body["metadata"]["connected_account_id"] = "ca_other"
    assert classify(spec, body, "")[0] == "event"


@pytest.mark.asyncio
async def test_proposal_is_inactive(tmp_path, monkeypatch):
    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")

    async def turn(*args):
        return json.dumps(
            {"steps": [{"kind": "wait", "seconds": 60}], "parents": [1], "active": True}
        )

    monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Mate"})
    monkeypatch.setattr(api, "agent_turn", turn)
    result = await api.propose({}, db, {"bot": "mate", "request": "wait", "flow": flow()})
    assert not result["flow"]["active"]
    assert result["flow"]["steps"][0]["seconds"] == 60
    assert not db.snapshot()["flows"]


def test_bad_checkpoint_does_not_block_queue(tmp_path):
    db = Flows(tmp_path, b"key")
    item = db.save(flow(), {"mate"})
    for i in range(2):
        db.enqueue(item["id"], payload(), "", str(i), manual=True)
    with db.transaction() as conn:
        conn.execute("UPDATE runs SET progress='{}' WHERE id=1")
    assert db.claim() is None
    assert db.claim()["id"] == 2
    assert db.snapshot()["runs"][1]["status"] == "invalid"


def test_restart_between_nodes(tmp_path):
    db = Flows(tmp_path, b"key")
    item = db.save(
        flow(
            steps=[
                {"kind": "wait", "seconds": 1},
                {"kind": "approval", "prompt": "Continue?"},
            ]
        ),
        set(),
    )
    db.enqueue(item["id"], payload(), "", "1", manual=True)
    work = db.claim()
    db.checkpoint(work["id"], {"2": {"status": "completed", "output": "ok"}}, "running", 1)
    db.recover()
    assert db.claim()["nodes"]["2"]["output"] == "ok"


def test_invalid_grants_do_not_break_listing(monkeypatch):
    from kiro_crew import composio_apps as apps

    def refuse():
        raise apps.Refused

    monkeypatch.setattr(apps, "_load", refuse)
    assert apps.flow_catalog({"mate"}) == []


@pytest.mark.asyncio
async def test_composio_http_and_revocation(tmp_path, monkeypatch):
    import base64
    import time
    from types import SimpleNamespace

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    account = hashlib.sha256(b"ca_demo").hexdigest()[:24]
    item = db.save(flow(source="composio", event="GITHUB_STAR", triggerAccount=account), {"mate"})
    app = web.Application()
    app[api.STORE] = db
    app.router.add_post("/events", api.receive)
    monkeypatch.setattr(api, "enabled", lambda: True)
    monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Mate"})
    monkeypatch.setattr(
        api,
        "SecretVault",
        lambda root: SimpleNamespace(get=lambda key: SimpleNamespace(reveal=lambda: "example")),
    )
    catalog = [dict(bot="mate", id=account)]
    monkeypatch.setattr(api.composio_apps, "flow_catalog", lambda bots: catalog)
    async with TestClient(TestServer(app)) as client:
        url = "/events?id=" + item["id"]
        data = json.dumps(
            {
                "type": "composio.trigger.message",
                "metadata": {
                    "trigger_slug": "GITHUB_STAR",
                    "connected_account_id": "ca_demo",
                },
            }
        ).encode()
        stamp = str(int(time.time()))
        headers = {
            "webhook-id": "delivery",
            "webhook-timestamp": stamp,
            "Content-Type": "application/json",
        }
        assert (await client.post(url, data=data, headers=headers)).status == 401
        headers["webhook-signature"] = (
            "v1,"
            + base64.b64encode(
                hmac.digest(b"example", b"delivery." + stamp.encode() + b"." + data, "sha256")
            ).decode()
        )
        for status in ("queued", "duplicate"):
            result = await client.post(url, data=data, headers=headers)
            assert result.status == 202
            assert (await result.json())["status"] == status
        catalog.clear()
        assert (await client.post(url, data=data, headers=headers)).status == 401


def test_canvas_interactions_are_visual_only(tmp_path):
    db = Flows(tmp_path, b"key")
    original = db.save(flow(), {"mate"})
    canvas = {
        "parents": [1],
        "positions": [{"x": i, "y": 0} for i in range(3)],
        "locked": ["0"],
        "layers": ["2", "0", "1"],
    }
    saved = db.save(original | {"canvas": canvas}, {"mate"})
    assert saved["revision"] == original["revision"]
    assert db.lookup(saved["id"])[0]["canvas"] == canvas
    for invalid in (
        {"locked": ["3"]},
        {"layers": ["0", "0"]},
        {"locked": [{}]},
        {"layers": None},
    ):
        with pytest.raises(Invalid):
            db.save(saved | {"canvas": canvas | invalid}, {"mate"})


@pytest.mark.asyncio
async def test_discuss_then_plan_board(tmp_path, monkeypatch):
    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    board = sketch()
    prompts = []

    async def turn(*args):
        prompts.append(args[-1])
        if len(prompts) == 1:
            return "Confirmar aprovação?"
        return json.dumps({"steps": [{"kind": "approval", "prompt": "Confirmar?"}], "parents": [1]})

    monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Mate"})
    monkeypatch.setattr(api, "agent_turn", turn)
    body = dict(bot="mate", request="Analise", flow=board, op="discuss")
    answer = await api.propose({}, db, body)
    assert "Revisar?" in prompts[0] and "Validar" in prompts[0]
    result = await api.propose(
        {},
        db,
        body | dict(op="propose", history=[{"question": "Analise", "answer": answer["answer"]}]),
    )
    assert "Confirmar aprovação?" in prompts[1]
    assert result["flow"]["canvas"]["items"] == board["canvas"]["items"]
    assert not result["flow"]["active"] and not db.snapshot()["flows"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "event,action,merged",
    [("pr.opened", "opened", False), ("pr.merged", "closed", True)],
)
async def test_relay_signed_delivery_deduplicated(tmp_path, event, action, merged):
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.flow_relay import dispatch, relay

    db = Flows(tmp_path, b"key")
    db.save(flow(source="githubApp", installation="42", event=event), {"mate"})
    db.save(flow(source="githubApp", installation="13"), {"mate"})
    data = json.dumps(payload(action, merged) | {"installation": {"id": 42}}).encode()
    headers = {
        "X-GitHub-Delivery": "test",
        "X-GitHub-Event": "pull_request",
        "Content-Type": "application/json",
    }
    auth = {"Authorization": "Bearer " + "x" * 40}
    async with TestClient(TestServer(relay(tmp_path / "queue.db", "x" * 40, "example"))) as client:
        assert (await client.post("/github", data=data, headers=headers)).status == 401
        headers["X-Hub-Signature-256"] = "sha256=" + hmac.digest(b"example", data, "sha256").hex()
        assert (await client.post("/github", data=data, headers=headers)).status == 202
        assert (await client.get("/queue")).status == 401
        envelope = await (await client.get("/queue", headers=auth)).json()
        with pytest.raises(Invalid):
            dispatch(db, envelope, "wrong")
        dispatch(db, envelope, "example")
        dispatch(db, envelope, "example")
        assert len(db.snapshot()["runs"]) == 1
        assert db.claim()["flow"]["installation"] == "42"
        assert (await client.delete("/queue/" + str(envelope["id"]), headers=auth)).status == 204
        assert (await client.get("/queue", headers=auth)).status == 204


@pytest.mark.asyncio
async def test_iteration_retry_join(tmp_path, monkeypatch):
    import time

    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    calls = []

    async def turn(*args):
        data = json.loads(args[-1].splitlines()[-1])
        value = data.get("item", "other")
        calls.append(value)
        if value == "b" and calls.count("b") == 1:
            raise Invalid
        return value

    monkeypatch.setattr(api, "agent_turn", turn)
    steps = [
        dict(kind="each", path="event.items", bot="mate", prompt="Review", retries=1),
        dict(bot="mate", prompt="other"),
        dict(kind="join", inputs=[2]),
    ]
    spec = flow(
        source="manual",
        steps=steps,
        canvas={
            "parents": [1, 1, 3],
            "positions": [{"x": i, "y": 0} for i in range(5)],
        },
    )
    item = db.save(spec, {"mate"})
    db.enqueue(item["id"], {"items": ["a", "b"]}, "", "test", manual=True)
    await api.execute({}, db, db.claim())
    assert db.claim() is None
    now = time.time()
    monkeypatch.setattr(time, "time", lambda: now + 120)
    await api.execute({}, db, db.claim())
    run = db.snapshot()["runs"][0]
    assert (
        run["status"] == "completed"
        and calls.count("a") == 1
        and calls.count("b") == 2
        and calls.count("other") == 1
    )
    assert json.loads(run["result"]) == ["other", ["a", "b"]]
    turns = db.sessions(run["id"], 2)
    assert [t["status"] for t in turns] == ["completed", "failed", "completed"]
    assert turns[-1]["prompt"].startswith("Review")
    assert turns[-1]["answer"] == "b"
    assert db.sessions(run["id"], 3)[0]["answer"] == "other"
    with db.transaction() as conn:
        conn.execute("UPDATE flow_turns SET data='{}'")
    with pytest.raises(Invalid):
        db.sessions(run["id"], 2)
    with pytest.raises(Invalid):
        db.save(spec | {"steps": [*steps[:2], dict(kind="join", inputs=[4])]}, {"mate"})


@pytest.mark.asyncio
async def test_schedule_versions_and_subflow(tmp_path, monkeypatch):
    import time

    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    child = db.save(
        flow(
            source="manual",
            steps=[dict(kind="condition", path="event.action", value="opened")],
        ),
        set(),
    )
    item = db.save(
        flow(
            source="schedule",
            minutes=5,
            steps=[dict(kind="subflow", flow=child["id"], revision=child["revision"])],
        ),
        set(),
    )
    now = time.time()
    monkeypatch.setattr(time, "time", lambda: now + 302)
    db.tick()
    db.tick()
    assert len(db.snapshot()["runs"]) == 1
    await api.execute({}, db, db.claim())
    await api.execute({}, db, db.claim())
    monkeypatch.setattr(time, "time", lambda: now + 330)
    await api.execute({}, db, db.claim())
    assert all(run["status"] == "completed" for run in db.snapshot()["runs"])
    db.save(item | {"minutes": 10}, set())
    assert db.versions(item["id"])[0]["flow"]["minutes"] == 5


@pytest.mark.asyncio
async def test_visual_trigger_requires_saved_grant(tmp_path, monkeypatch):
    from kiro_crew import composio_apps as apps
    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    entry = {"account": "ca_demo", "alias": "main", "grants": {"bot:mate": "read"}}
    config = {"apps": {"github": {"accounts": [entry]}}, "user": "user"}
    monkeypatch.setattr(apps, "_load", lambda: config)
    monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Mate"})
    monkeypatch.setattr(
        api.flow_relay,
        "setting",
        lambda key: "https://example.org" if key == "FLOW_PUBLIC_URL" else "fixture",
    )
    calls = []

    async def remote(method, path, body=None):
        if method == "POST":
            calls.append((path, body))
            return {"trigger_id": "ti_test"}
        if "connected_accounts" in path:
            return {
                "id": "ca_demo",
                "toolkit": {"slug": "github"},
                "user_id": "user",
                "status": "ACTIVE",
            }
        return {
            "items": [
                {
                    "slug": "GITHUB_STAR",
                    "toolkit": {"slug": "github"},
                    "config": {"repo": {"type": "string", "required": True}},
                }
            ]
        }

    monkeypatch.setattr(apps, "remote", remote)
    item = db.save(
        flow(
            source="composio",
            active=False,
            triggerAccount=apps._key(entry),
            event="GITHUB_STAR",
        ),
        {"mate"},
    )
    args = {
        "op": "configureTrigger",
        "id": item["id"],
        "revision": item["revision"],
        "config": {"repo": "example"},
    }
    result = await api.visual_composio(db, args)
    assert result["status"] == "configured"
    assert calls[0][1]["connected_account_id"] == "ca_demo"
    assert calls[0][1]["egress_url"].endswith(item["id"])
    entry["grants"].clear()
    with pytest.raises(Invalid):
        await api.visual_composio(db, args)
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_relay_accepts_chunked_response():
    from kiro_crew.flow_relay import read_envelope

    class Stream:
        async def iter_chunked(self, size):
            yield b'{"id":'
            yield b"42}"

    assert await read_envelope(Stream()) == {"id": 42}


@pytest.mark.asyncio
async def test_subflow_inspection_redacts_and_rejects_stale_revision(tmp_path):
    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    child = db.save(flow(source="manual", steps=[dict(kind="wait", seconds=1)]), set())
    parent = db.save(
        flow(
            source="manual",
            steps=[dict(kind="subflow", flow=child["id"], revision=child["revision"])],
        ),
        set(),
    )
    db.save(child | {"name": "changed"}, set())
    db.enqueue(parent["id"], {}, "", "test", manual=True)
    await api.execute({}, db, db.claim())
    assert db.snapshot()["runs"][0]["status"] == "failed"
    assert db.claim() is None


@pytest.mark.asyncio
async def test_installation_repository_picker(monkeypatch):
    from kiro_crew import flow_relay

    calls = []

    class Response:
        def __init__(self, status, data):
            self.status = status
            self.data = data

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def json(self):
            return self.data

    class Client(Response):
        def post(self, url, **options):
            calls.append(url)
            assert options["json"] == {"permissions": {"metadata": "read"}}
            assert not options["allow_redirects"]
            return Response(201, {"token": "installation"})

        def get(self, url, **options):
            calls.append(url)
            assert options["params"]["page"] == 2
            assert options["headers"]["Authorization"] == "Bearer installation"
            return Response(200, {"total_count": 101, "repositories": [{"full_name": "org/app"}]})

    monkeypatch.setattr(flow_relay, "app_token", lambda: "fixture")
    monkeypatch.setattr(flow_relay.aiohttp, "ClientSession", lambda **kwargs: Client(200, {}))
    assert await flow_relay.repositories("42", 2) == {
        "repositories": ["org/app"],
        "more": False,
    }
    assert calls[0].endswith("/installations/42/access_tokens")
    with pytest.raises(Invalid):
        await flow_relay.repositories("invalid", 1)


@pytest.mark.asyncio
async def test_action_schema_never_executes(monkeypatch, tmp_path):
    from kiro_crew import composio_apps as apps
    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Mate"})
    monkeypatch.setattr(
        apps,
        "flow_catalog",
        lambda bots: [dict(bot="mate", app="github", alias="Work", id="abc", tools=["READ"])],
    )

    async def invoke(who, body, *, expected_account):
        assert body == {"account": "Work", "tool": "READ"}
        assert who == "bot:mate" and expected_account == "abc"
        return {"input": {"properties": {"number": {"type": "integer"}}}}

    monkeypatch.setattr(apps, "invoke", invoke)
    body = dict(
        op="actionSchema",
        step=dict(bot="mate", account="abc", tool="READ", app="github"),
    )
    assert (await api.visual_composio(db, body))["schema"]["properties"]["number"][
        "type"
    ] == "integer"
    body["step"]["tool"] = "WRITE"
    with pytest.raises(Invalid):
        await api.visual_composio(db, body)


@pytest.mark.asyncio
async def test_live_owner_notifications(tmp_path, monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.dashboard.handlers import event_flows as api

    app = web.Application()
    app["allowed_origins"] = {"https://local.test"}
    db = Flows(tmp_path, b"key")
    api.bind_live(app, db)
    app.router.add_get("/live", api.live)
    monkeypatch.setattr(api, "_deny_non_owner", AsyncMock(return_value=None))
    monkeypatch.setattr(api, "is_host_owner_dashboard_request", lambda req: False)
    async with TestClient(TestServer(app)) as client:
        assert (await client.get("/live")).status == 403
        monkeypatch.setattr(api, "is_host_owner_dashboard_request", lambda req: True)
        assert (
            await client.get("/live", headers={"Origin": "https://untrusted.test"})
        ).status == 403
        async with client.ws_connect("/live", origin="https://local.test") as ws:
            await asyncio.to_thread(db.save, flow(), {"mate"})
            notification = asyncio.ensure_future(ws.receive_json())
            try:
                assert await await_until(notification, what="the flow update") == {
                    "type": "changed"
                }
            finally:
                notification.cancel()
                await asyncio.gather(notification, return_exceptions=True)
            assert not ws.closed


@pytest.mark.asyncio
async def test_session_answer_retention(tmp_path, monkeypatch):
    from kiro_crew.dashboard.handlers import event_flows as api

    db = Flows(tmp_path, b"key")
    item = db.save(flow(source="manual", steps=[dict(bot="mate", prompt="Review")]), {"mate"})
    db.enqueue(item["id"], {}, "", "test", manual=True)

    async def turn(*args):
        return "a" * 65000

    monkeypatch.setattr(api, "agent_turn", turn)
    await api.execute({}, db, db.claim())
    run = db.snapshot()["runs"][0]
    assert "answer" not in run["nodes"]["2"]
    session = db.sessions(run["id"], 2)[0]
    assert session["truncated"] and len(session["answer"]) == 64000
    with db.transaction() as conn:
        conn.execute("DELETE FROM runs")
        assert conn.execute("SELECT COUNT(*) FROM flow_turns").fetchone()[0] == 0


@pytest.mark.asyncio
async def test_app_repositories_local(monkeypatch):
    from unittest.mock import AsyncMock, MagicMock

    import jwt
    from cryptography.hazmat.primitives.asymmetric import rsa

    from kiro_crew import flow_relay

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(
        flow_relay,
        "setting",
        {"FLOW_GITHUB_CLIENT_ID": "local", "FLOW_GITHUB_PRIVATE_KEY": key}.__getitem__,
    )
    client = MagicMock()
    client.__aenter__.return_value = client
    monkeypatch.setattr(flow_relay.aiohttp, "ClientSession", lambda **kwargs: client)
    client.post.return_value.__aenter__.return_value = MagicMock(
        status=201, json=AsyncMock(return_value={"token": "local"})
    )
    client.get.return_value.__aenter__.return_value = MagicMock(
        status=200,
        json=AsyncMock(
            return_value={
                "repositories": [{"full_name": "org/app"}],
                "total_count": 101,
            }
        ),
    )
    assert await flow_relay.repositories("42", 1) == {
        "repositories": ["org/app"],
        "more": True,
    }
    encoded = client.post.call_args.kwargs["headers"]["Authorization"].split()[1]
    assert jwt.decode(encoded, key.public_key(), algorithms=["RS256"])["iss"] == "local"
    assert client.get.call_args.kwargs["headers"]["Authorization"] == "Bearer local"
    with pytest.raises(Invalid):
        await flow_relay.repositories("not-an-id", 1)


@pytest.mark.asyncio
@pytest.mark.parametrize("branch,expected", [("yes", "skipped"), ("no", "approval")])
async def test_join_uses_condition_branch(tmp_path, branch, expected):
    from kiro_crew.dashboard.handlers.event_flows import execute

    db = Flows(tmp_path, b"test")
    condition = dict(kind="condition", path="event.action", value="opened")
    item = db.save(
        flow(
            source="manual",
            steps=[
                condition,
                condition,
                dict(kind="join", branch=branch, inputs=[2]),
                dict(kind="approval", prompt="Approve?"),
            ],
            canvas=dict(parents=[1, 1, 3, 4], positions=[dict(x=i, y=0) for i in range(6)]),
        ),
        {"mate"},
    )
    db.enqueue(item["id"], {"action": "closed"}, "", "one", manual=True)
    await execute({}, db, db.claim())
    assert db.snapshot()["runs"][0]["nodes"]["5"]["status"] == expected


def test_resume_before_first_checkpoint(tmp_path):
    db = Flows(tmp_path, b"test")
    item = db.save(flow(), {"mate"})
    db.enqueue(item["id"], payload(), "pull_request", "one")
    first = db.claim()
    db.recover()
    assert db.claim() == first
    assert db.enqueue(item["id"], payload(), "pull_request", "one") == "duplicate"


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["deleted", "rotated", "converted"])
async def test_obsolete_hook_does_not_block_queue(tmp_path, monkeypatch, change):
    import sqlite3

    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew import flow_relay

    db = Flows(tmp_path, b"test")
    token = "x" * 40
    monkeypatch.setattr(flow_relay, "setting", lambda name: token)
    async with TestClient(
        TestServer(flow_relay.relay(tmp_path / "queue.db", token, "fixture"))
    ) as client:
        monkeypatch.setattr(
            flow_relay, "config", lambda: {"url": str(client.make_url("/")).rstrip("/")}
        )
        for name in ["old", "new"]:
            key = db.save(flow(name=name, source="webhook", event=""), {"mate"})["id"]
            secret = db.lookup(key)[1]
            monkeypatch.setenv("FLOW_HOOK_" + key, secret)
            data = json.dumps({"id": name}).encode()
            headers = {
                "X-Kiro-Signature": "sha256=" + hmac.digest(secret.encode(), data, "sha256").hex(),
                "Content-Type": "application/json",
            }
            assert (await client.post("/hooks/" + key, data=data, headers=headers)).status == 202
            if name == "old" and change == "rotated":
                db.save(db.lookup(key)[0], {"mate"}, rotate=True)
            elif name == "old" and change == "converted":
                db.save(db.lookup(key)[0] | {"source": "manual"}, {"mate"})
            elif name == "old":
                with db.transaction() as conn:
                    conn.execute("DELETE FROM flows WHERE id=?", (key,))
        await flow_relay.poll_relay(db)
        with monkeypatch.context() as patch:

            def unavailable(key):
                raise sqlite3.OperationalError("busy")

            patch.setattr(db, "lookup", unavailable)
            with pytest.raises(sqlite3.OperationalError):
                await flow_relay.poll_relay(db)
        await flow_relay.poll_relay(db)
        assert db.claim()["flow"]["id"] == key
        assert await flow_relay.poll_relay(db) == 5
