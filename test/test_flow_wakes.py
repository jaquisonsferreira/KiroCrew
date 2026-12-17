import asyncio
import json

import pytest
import test_crew_api_bot_wake as wake
from test_flow_recovery import automation

from kiro_crew.dashboard.handlers import event_flows as api
from kiro_crew.event_flows import Flows, Invalid

_hermetic_home = wake._hermetic_home
clear_nonces = wake.clear_nonces
client = wake.client
grants = wake.grants
audit, clock, store = wake.audit, wake.clock, wake.store


@pytest.fixture(autouse=True)
def flows(tmp_path, _floor_monkeypatch, grants):
    db = Flows(tmp_path / "events", b"key")
    register = wake.crew_api.register

    def install(app):
        register(app)
        app[api.STORE] = db

    _floor_monkeypatch.setattr(wake.crew_api, "register", install)
    _floor_monkeypatch.setattr(
        grants,
        "grants",
        lambda: [dict(grant_id=key, **entry) for key, entry in grants.rows.items()],
        raising=False,
    )
    _floor_monkeypatch.setattr(
        api, "available_bots", lambda: {"member-1": wake.BOT, "member-2": wake.OTHER_BOT}
    )
    _floor_monkeypatch.setattr(api, "enabled", lambda: True)
    return db


def subscribe(db, caller):
    spec = automation(
        dict(kind="transform", arguments='{"reference":"{{event.ref}}"}'),
        source="wake",
        active=True,
        wakeBot="member-1",
        wakeCaller=caller,
    )
    return api.manage(db, dict(op="save", flow=spec))["flow"]


@pytest.mark.asyncio
async def test_accepted_crew_api_wakes_keep_each_reference_in_a_separate_flow_queue(client, flows):
    options = api.manage(flows, dict(op="wakeCallers", bot="member-1"))["callers"]
    assert all(wake.GRANT not in str(s) for s in options)
    client.turn.release = asyncio.Event()
    subscribe(flows, options[0]["id"])
    for ref, status in [("a", "started"), ("b", "queued"), ("c", "coalesced"), ("c", "coalesced")]:
        response, body = await wake._wake(client, body={"ref": ref})
        assert response.status == 202 and body["status"] == status
    assert (await wake._wake(client, body={"ref": "d", "extra": 1}))[0].status == 400
    assert (await wake._wake(client, bot=wake.OTHER_BOT))[0].status == 202
    assert (await wake._wake(client, headers=wake.AS_OWNER))[0].status == 202
    client.turn.release.set()
    runs = flows.snapshot()["runs"]
    assert [r["ref"] for r in runs] == ["c", "b", "a"]
    work = flows.claim()
    assert work["body"] == {"bot": "member-1", "ref": "a"}
    await api.execute({}, flows, work)
    assert flows.snapshot()["runs"][-1]["nodes"]["1"]["reason"] == "wake_review"
    flows.respond(1, 1, "approve")
    await api.execute({}, flows, flows.claim())
    assert json.loads(flows.snapshot()["runs"][-1]["result"]) == {"reference": "a"}
    client.grants.rows.pop(wake.GRANT)
    await api.execute({}, flows, flows.claim())
    assert flows.snapshot()["runs"][-2]["status"] == "rejected"


@pytest.mark.asyncio
async def test_owner_only_binding_never_accepts_a_local_grant_or_paused_intake(
    client, flows, monkeypatch
):
    client.turn.release = asyncio.Event()
    subscribe(flows, "owner")
    await wake._wake(client)
    assert flows.claim() is None
    monkeypatch.setattr(api, "enabled", lambda: False)
    await wake._wake(client, headers=wake.AS_OWNER, body={"ref": "skipped"})
    assert flows.claim() is None
    monkeypatch.setattr(api, "enabled", lambda: True)
    await wake._wake(client, headers=wake.AS_OWNER, body={"ref": "ok"})
    client.turn.release.set()
    await api.execute({}, flows, flows.claim())
    assert json.loads(flows.snapshot()["runs"][0]["result"]) == {"reference": "ok"}


def test_foreign_grants_cannot_be_chosen(flows):
    with pytest.raises(Invalid):
        subscribe(flows, "0" * 24)
