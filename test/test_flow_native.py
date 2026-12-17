import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
import test_flow_recovery as recovery
from aiohttp import web
from test_flow_recovery import start

from kiro_crew.dashboard.handlers import kas_workflows
from kiro_crew.dashboard.handlers.event_flows import execute as execute_flow
from kiro_crew.event_flows import Flows, Invalid
from kiro_crew.kas_workflows import chat, router

store = recovery.store


def native(**extra):
    return (
        dict(
            kind="kas",
            slot="review",
            project="/work",
            source="bundled://review",
            arguments='{"subject":"{{event.title}}"}',
        )
        | extra
    )


@pytest.fixture
def launch(monkeypatch):
    slot = SimpleNamespace(key="review", title="Review", project="/work")
    slots = {slot.key: slot}
    state = SimpleNamespace(_slots=slots, get_slot=slots.get)
    request = SimpleNamespace(app={"state": state})
    engine = MagicMock()
    engine.recipes = AsyncMock(
        return_value=[dict(name="Review", source="bundled://review", launchable=True, inputs=[])]
    )
    engine.chat_runs = AsyncMock(return_value=[])
    engine.run_row.return_value = {"workflowId": "one", "status": "running"}
    monkeypatch.setattr(router, "get_router", lambda: engine)
    monkeypatch.setattr(chat, "chat_workflows_enabled", lambda: True)
    monkeypatch.setattr(kas_workflows, "_refusal", AsyncMock(return_value=None))
    monkeypatch.setattr(kas_workflows, "_project_dir", lambda project, server_held: project)
    start_run = AsyncMock(
        return_value=web.json_response({"workflowId": "one", "run": {"status": "running"}})
    )
    monkeypatch.setattr(kas_workflows, "api_kas_run_start", start_run)
    return request, slot, engine, start_run


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["settled", "loaded", "activated"])
async def test_project_change_cannot_activate_or_dispatch_an_approved_launch(monkeypatch, change):
    from kiro_crew.dashboard import state

    slot = SimpleNamespace(key="chat", project="/original")
    request = SimpleNamespace(app={"state": SimpleNamespace(get_slot=lambda key: slot)})
    launch = kas_workflows.ApprovedLaunch(
        {"slot": slot.key, "source": "bundled://review", "inputs": {}}, slot.project
    )

    async def load_window(chat):
        if change == "loaded":
            chat.project = "/moved"

    async def activate(request, state, chat):
        if change == "activated":
            chat.project = "/moved"
        return None

    provider = AsyncMock(side_effect=activate)
    engine = MagicMock()
    monkeypatch.setattr(state, "load_window_off_loop", load_window)
    monkeypatch.setattr(router, "get_router", lambda: engine)
    monkeypatch.setattr(kas_workflows, "_refusal", AsyncMock(return_value=None))
    monkeypatch.setattr(kas_workflows, "_paused_refusal", lambda slot: None)
    monkeypatch.setattr(kas_workflows, "_project_dir", lambda project, server_held: project)
    monkeypatch.setattr(kas_workflows, "_live_chat_provider", provider)
    if change == "settled":
        slot.project = "/moved"
    response = await kas_workflows.api_kas_run_start(request, approved=launch)
    assert response.status == 409 and json.loads(response.text)["code"] == "invalid_cwd"
    assert provider.await_count == int(change == "activated")
    engine.start_in_session.assert_not_called()


@pytest.mark.asyncio
async def test_catalog_waits_for_the_worker_and_lists_its_current_project(launch, monkeypatch):
    from kiro_crew.dashboard import crewmate_worktree_scope, flow_native

    request, slot, engine, _ = launch

    async def settle(state, slot):
        slot.project = "/reopened"
        return True

    monkeypatch.setattr(crewmate_worktree_scope, "settle_worker_project", settle)
    options = await flow_native.options(request, slot.key)
    engine.recipes.assert_awaited_once_with("/reopened")
    assert options["chats"][0]["project"] == "/reopened"


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", ["closed", "unavailable", "changed", "replaced"])
async def test_unavailable_catalog_never_offers_recipes_for_a_stale_chat(
    launch, monkeypatch, reason
):
    from kiro_crew.dashboard import crewmate_worktree_scope, flow_native

    request, slot, engine, _ = launch
    state = request.app["state"]
    settle = AsyncMock(return_value=reason != "closed")
    monkeypatch.setattr(crewmate_worktree_scope, "settle_worker_project", settle)
    if reason == "unavailable":
        monkeypatch.setattr(kas_workflows, "_project_dir", lambda *args, **kwargs: None)

    async def moved(project):
        if reason == "changed":
            slot.project = "/other"
        if reason == "replaced":
            state._slots[slot.key] = SimpleNamespace(key=slot.key, project=project)
        return [dict(name="Review", source="bundled://review", launchable=True, inputs=[])]

    engine.recipes.side_effect = moved
    options = await flow_native.options(request, slot.key)
    assert options["status"] == "kas_chat"
    assert options["recipes"] == []
    if reason in ("closed", "unavailable"):
        engine.recipes.assert_not_awaited()


@pytest.mark.asyncio
async def test_owner_flow_uses_the_launch_route_and_a_project_change_is_a_known_refusal(
    store, launch
):
    from kiro_crew.dashboard import flow_native

    request, _, _, send = launch
    send.return_value = web.json_response({"code": "invalid_cwd"}, status=409)
    start(store, native(), body={"title": "Review"})
    await execute_flow(app=request.app, db=store, work=store.claim())
    assert (await flow_native.start(request, store, 1, 2)) == {"status": "kas_chat"}
    assert send.await_count == 1
    assert store.snapshot()["runs"][0]["nodes"]["2"]["uncertain"] is False


@pytest.mark.parametrize(
    "extra",
    [dict(slot=""), dict(project=""), dict(source=""), dict(arguments='{"id":1}'), dict(retries=1)],
)
def test_refuse_invalid_binding(store, extra):
    with pytest.raises(Invalid):
        start(store, native(**extra))


@pytest.mark.asyncio
async def test_native_requires_explicit_owner_launch_and_resumes_by_id(
    store, launch, tmp_path, manual_clock
):
    from kiro_crew.dashboard import flow_native

    request, _, engine, send = launch
    start(
        store,
        native(),
        dict(kind="transform", arguments='{"result":"{{previous.status}}"}'),
        body={"title": "Fix"},
    )
    await execute_flow(app=request.app, db=store, work=store.claim())
    node = store.snapshot()["runs"][0]["nodes"]["2"]
    assert node["reason"] == "kas_launch" and "Fix" in node["detail"]
    assert "launch" not in node
    send.assert_not_awaited()
    with pytest.raises(Invalid):
        store.respond(1, 2, "approve")
    assert await flow_native.start(request, store, 1, 2) == {"status": "ok"}
    send.assert_awaited_once_with(
        request,
        approved=kas_workflows.ApprovedLaunch(
            {"slot": "review", "source": "bundled://review", "inputs": {"subject": "Fix"}},
            "/work",
        ),
    )
    with pytest.raises(Invalid):
        await flow_native.start(request, store, 1, 2)
    await execute_flow(app=request.app, db=store, work=store.claim())
    assert store.snapshot()["runs"][0]["status"] == "waiting"
    manual_clock.advance(90)
    resumed = Flows(tmp_path, b"test")
    resumed.recover()
    engine.run_row.return_value = None
    engine.chat_runs.return_value = [
        {"workflowId": "one", "status": "completed", "secret": "private"}
    ]
    await execute_flow(app=request.app, db=resumed, work=resumed.claim())
    run = resumed.snapshot()["runs"][0]
    assert run["status"] == "completed"
    assert json.loads(run["result"]) == {"result": "completed"}
    assert run["nodes"]["2"]["workflowId"] == "one"
    assert "private" not in str(run)
    send.assert_awaited_once()


@pytest.mark.asyncio
async def test_refuse_moved_chat_missing_recipe_and_disabled_kas(store, launch, monkeypatch):
    from kiro_crew.dashboard import flow_native

    request, slot, engine, send = launch
    start(store, native(), body={"title": "Review"})
    await execute_flow(app=request.app, db=store, work=store.claim())
    options = await flow_native.options(request, "review")
    assert options["chats"][0]["slot"] == "review"
    assert options["recipes"][0]["source"] == "bundled://review"
    slot.project = "/other"
    assert (await flow_native.start(request, store, 1, 2))["status"] == "kas_chat"
    slot.project = "/work"
    engine.recipes.return_value = []
    assert (await flow_native.start(request, store, 1, 2))["status"] == "kas_recipe"
    monkeypatch.setattr(chat, "chat_workflows_enabled", lambda: False)
    assert (await flow_native.start(request, store, 1, 2))["status"] == "kas_off"
    assert store.snapshot()["runs"][0]["status"] == "approval"
    send.assert_not_awaited()


@pytest.mark.asyncio
async def test_native_uncertain_launch_is_never_retried_automatically(store, launch):
    from kiro_crew.dashboard import flow_native

    request, _, _, send = launch
    start(store, native(), body={"title": "Review"})
    await execute_flow(app=request.app, db=store, work=store.claim())
    send.side_effect = TimeoutError()
    assert (await flow_native.start(request, store, 1, 2))["status"] == "kas_unknown"
    assert store.claim() is None
    assert store.snapshot()["runs"][0]["nodes"]["2"]["uncertain"]
    with pytest.raises(Invalid):
        store.respond(1, 2, "retry")
    send.assert_awaited_once()
