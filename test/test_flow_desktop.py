from unittest.mock import AsyncMock

import pytest
import test_flow_recovery as recovery
from test_flow_recovery import responses, start

from kiro_crew import bot_desktop
from kiro_crew.dashboard.handlers import bot_computer
from kiro_crew.dashboard.handlers import event_flows as api
from kiro_crew.dashboard.handlers import hooks
from kiro_crew.decisions import gate
from kiro_crew.decisions.types import Answer
from kiro_crew.event_flows import Invalid

STEP = dict(
    kind="desktop",
    mode="browser",
    bot="mate",
    prompt="Confira a página",
    check="Há resultados?",
    review="smart",
)

store = recovery.store


@pytest.fixture
def screen(monkeypatch):
    desktop = bot_desktop.Desktop(container="owned")
    monkeypatch.setattr(bot_computer, "_machines", {"mate": desktop})
    monkeypatch.setattr(bot_computer, "locked_by_policy", lambda: False)
    monkeypatch.setattr(api, "available_bots", lambda: {"mate": "Alpha", "backup": "Beta"})
    return desktop


@pytest.mark.asyncio
async def test_paused_desktop_waits_for_owner_then_runs_once(store, monkeypatch, screen):
    screen.paused = True
    calls = responses(monkeypatch, ("completed", "Ready"))
    start(store, STEP)
    await api.execute({"state": None}, store, store.claim())
    assert calls == []
    assert store.snapshot()["runs"][0]["nodes"]["2"]["reason"] == "desktop_held"
    screen.paused = False
    store.respond(1, 2, "approve")
    await api.execute({"state": None}, store, store.claim())
    assert len(calls) == 1 and "bot_desktop" in calls[0]
    assert store.snapshot()["runs"][0]["nodes"]["2"]["reason"] == "desktop_review"
    store.respond(1, 2, "approve")
    await api.execute({"state": None}, store, store.claim())
    assert len(calls) == 1
    assert store.snapshot()["runs"][0]["result"] == "Ready"


@pytest.mark.asyncio
@pytest.mark.parametrize("interrupted", [False, True])
async def test_only_attested_session_actions_count_and_takeover_preempts_judgement(
    store, monkeypatch, screen, interrupted
):
    from kiro_crew.dashboard import flow_desktop

    app = {"state": None, flow_desktop.ACTIVE: {}}
    judge = AsyncMock(return_value={"route": Answer("route", "choice_0", 0.99)})
    monkeypatch.setattr(gate, "decide", judge)

    async def turn(state, key, prompt, *args, execution_context):
        hooks._hook_inflight_sessions.discard(key)
        hooks._hook_semaphore.release()
        assert "Site A" in prompt
        flow_desktop.observe(app, "mate", "other", "screen", False)
        flow_desktop.observe(app, "mate", key, "screen", False)
        flow_desktop.observe(app, "mate", key, "browser", False)
        flow_desktop.observe(app, "mate", key, "screen", False)
        if interrupted:
            flow_desktop.observe(app, "mate", "", "take", True)
        return "completed", "O navegador mostra três resultados."

    monkeypatch.setattr(hooks, "_run_hook_agent", turn)
    api.manage(store, {"op": "saveDesktopNote", "bot": "mate", "note": "Site A"})
    assert not api.manage(store, {"op": "desktopNote", "bot": "backup"})["note"]
    start(store, STEP)
    await api.execute(app, store, store.claim())
    node = store.snapshot()["runs"][0]["nodes"]["2"]
    assert node["evidence"]["screens"] == 2
    assert node["evidence"]["actions"] == 1
    assert node["status"] == ("approval" if interrupted else "completed")
    assert judge.await_count == (0 if interrupted else 1)
    assert "Site A" not in str(judge.await_args)
    assert not app[flow_desktop.ACTIVE]


@pytest.mark.asyncio
async def test_desktop_policy_is_checked_before_a_bot_turn(store, monkeypatch, screen):
    monkeypatch.setattr(bot_computer, "locked_by_policy", lambda: True)
    calls = responses(monkeypatch, ("completed", "No"))
    start(store, STEP)
    await api.execute({"state": None}, store, store.claim())
    assert not calls
    assert store.snapshot()["runs"][0]["nodes"]["2"]["reason"] == "desktop_denied"


def test_desktop_notes_are_bounded_and_integrity_checked(store, screen):
    request = {"op": "saveDesktopNote", "bot": "mate", "note": "Only invoices"}
    with pytest.raises(Invalid):
        api.manage(store, request | {"note": "x" * 2001})
    api.manage(store, request)
    with store.transaction() as db:
        db.execute("UPDATE desktop_notes SET note='changed'")
    with pytest.raises(Invalid):
        api.manage(store, {"op": "desktopNote", "bot": "mate"})


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "events", [("browser", "screen"), ("click", "screen", "screen"), ("screen", "click")]
)
async def test_smart_check_needs_screens_before_and_after_desktop_changes(monkeypatch, events):
    from kiro_crew.dashboard import flow_desktop

    flight = flow_desktop.Flight("current")
    app = {flow_desktop.ACTIVE: {"mate": flight}}
    judge = AsyncMock(return_value={"route": Answer("route", "choice_0", 0.99)})
    monkeypatch.setattr(gate, "decide", judge)
    for event in events:
        flow_desktop.observe(app, "mate", "current", event, False)
    result = await flow_desktop.verdict(STEP, flight, "Found")
    assert result["status"] == "approval"
    judge.assert_not_called()


def test_dashboard_reset_releases_automation_state_before_and_after_each_test(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import Mock

    import conftest_resets_dashboard as resets

    catalog = SimpleNamespace(_cache=object())
    computer = SimpleNamespace(_machines={})
    modules = {
        "kiro_crew.composio_catalog": catalog,
        "kiro_crew.dashboard.handlers.bot_computer": computer,
    }
    monkeypatch.setattr(resets, "sys", SimpleNamespace(modules=modules))
    timer = Mock()
    machine = SimpleNamespace(settings={"idle": 15}, timer=timer)
    computer._machines["mate"] = machine
    guard = resets._forget_dashboard_plain_caches()
    next(guard)
    try:
        assert catalog._cache is None
        assert computer._machines == {}
        timer.cancel.assert_called_once_with()
        catalog._cache = object()
        computer._machines["backup"] = SimpleNamespace(timer=None)
    finally:
        guard.close()
    assert catalog._cache is None
    assert computer._machines == {}
