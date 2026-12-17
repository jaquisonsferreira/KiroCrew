import asyncio

import pytest
import test_composio_apps as connected
from test_composio_apps import first_account, grant
from test_flow_recovery import automation

from kiro_crew import composio_apps as apps
from kiro_crew.dashboard.handlers import event_flows as api
from kiro_crew.event_flows import Flows, Invalid

service = connected.service


def schema(tool="GMAIL_FETCH_EMAILS", *tags):
    return {
        "slug": tool,
        "toolkit": {"slug": "gmail"},
        "version": "v1",
        "tags": list(tags) or ["readOnlyHint"],
        "input_parameters": {"type": "object"},
    }


@pytest.mark.parametrize(
    "slug,tags,mode",
    [
        ("GMAIL_FETCH_EMAILS", ["readOnlyHint"], "read"),
        ("GMAIL_CREATE_EMAIL_DRAFT", ["createHint"], "draft"),
        ("GMAIL_FETCH_EMAILS", ["readOnlyHint", "destructiveHint"], None),
        ("GMAIL_FETCH_EMAILS", ["readOnlyHint", "updateHint"], None),
        ("GMAIL_DELETE", ["destructiveHint"], None),
        ("GMAIL_SEND_EMAIL", ["readOnlyHint"], None),
        ("GMAIL_SEND_EMAIL", ["createHint"], None),
        ("GMAIL_CUSTOM", ["unknown"], None),
    ],
)
def test_live_catalog_never_turns_ambiguous_or_external_writes_into_automatic_actions(
    slug, tags, mode
):
    result = apps.flow_offer(schema(slug, *tags))
    assert (result or {}).get("mode") == mode


def make_flow(service, tmp_path, monkeypatch):
    grant("read")
    monkeypatch.setattr(api, "available_bots", lambda: {"one": "One"})
    monkeypatch.setattr(api, "execution", lambda bot: bot)
    active = service.return_value
    service.side_effect = [active, schema()]
    db = Flows(tmp_path, b"test")
    step = dict(
        kind="composio",
        app="gmail",
        account=first_account("gmail"),
        bot="one",
        tool="GMAIL_FETCH_EMAILS",
        arguments='{"q":"{{event.term}}"}',
    )
    result = asyncio.run(api.visual_composio(db, dict(op="actionSchema", step=step)))
    step["automatic"] = result["offer"]
    body = dict(op="save", flow=automation(step))
    with pytest.raises(Invalid):
        api.manage(db, body)
    item = api.manage(db, body | {"authorizeAutonomy": True})["flow"]
    db.enqueue(item["id"], {"term": "compras"}, "", "one", manual=True)
    return db, active


def test_authorized_read_checks_live_permissions_and_dispatches_once(
    service, tmp_path, monkeypatch
):
    db, active = make_flow(service, tmp_path, monkeypatch)
    service.side_effect = [active, schema(), {"successful": True, "data": {"total": 1}}]
    asyncio.run(api.execute({}, db, db.claim()))
    assert db.snapshot()["runs"][0]["status"] == "completed"
    assert service.await_args.args[2]["arguments"] == {"q": "compras"}
    assert db.claim() is None


def test_schema_drift_requires_human_before_execution(service, tmp_path, monkeypatch):
    db, active = make_flow(service, tmp_path, monkeypatch)
    service.side_effect = [active, schema() | {"version": "v2"}]
    asyncio.run(api.execute({}, db, db.claim()))
    node = db.snapshot()["runs"][0]["nodes"]["2"]
    assert node["status"] == "approval" and node["reason"] == "permission_changed"
    assert service.await_args.args[0] == "GET"


def test_revoked_access_never_reaches_execute(service, tmp_path, monkeypatch):
    db, _ = make_flow(service, tmp_path, monkeypatch)
    service.side_effect = None
    grant("off")
    service.reset_mock()
    asyncio.run(api.execute({}, db, db.claim()))
    assert db.snapshot()["runs"][0]["status"] == "failed"
    service.assert_not_called()


@pytest.mark.asyncio
async def test_external_trigger_uses_its_signature_outside_the_dashboard_owner_routes(
    tmp_path, monkeypatch
):
    import hmac

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.dashboard.routes import system

    db = Flows(tmp_path, b"test")
    step = {"kind": "transform", "arguments": '{"id":"{{event.id}}"}'}
    item = db.save(automation(step, source="webhook", event="order", active=True), set())
    monkeypatch.setattr(api, "enabled", lambda: True)
    app = web.Application()
    app[api.STORE] = db
    system.register(app)
    url = "/api/flow-events?id=" + item["id"]
    body = b'{"type":"order","id":"test-order"}'
    headers = {"Content-Type": "application/json"}
    async with TestClient(TestServer(app)) as client:
        assert (await client.post(url, data=body, headers=headers)).status == 401
        assert not db.snapshot()["runs"]
        signing = db.lookup(item["id"])[1].encode()
        headers["X-Kiro-Signature"] = "sha256=" + hmac.digest(signing, body, "sha256").hex()
        assert (await client.post(url, data=body, headers=headers)).status == 202
        assert len(db.snapshot()["runs"]) == 1
