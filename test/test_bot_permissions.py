import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from kiro_crew import bot_permissions as bp


@pytest.fixture
def saved(tmp_path, monkeypatch):
    monkeypatch.setattr(bp, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(
        bp, "catalog", lambda: ({"mate": "Mate", "other": "Other"}, ["default", "work"])
    )
    monkeypatch.setattr(
        bp, "caller_id", lambda key: "mate" if key == "dashboard:member-mate" else ""
    )
    return {
        **bp.DEFAULTS,
        "history": "own",
        "peers": ["other"],
        "workspaces": ["work"],
        "live": "off",
        "create": False,
        "workers": "read",
        "schedules": "read",
    }


def test_owner_only_atomic_policy(saved):
    assert bp.for_session("dashboard:member-mate") is None
    before = bp.describe("mate")
    for invalid in [
        {"peers": ["mate"]},
        {"peers": ["bad"]},
        {"create": "false"},
        {"workspaces": []},
        {"owner": "allow"},
        {"workers": "bad"},
        {"extra": True},
    ]:
        with pytest.raises(bp.Invalid):
            bp.save("mate", {**saved, **invalid}, before["revision"])
    bp.save("mate", saved, before["revision"])
    assert bp.for_session("dashboard:member-mate")["history"] == "own"
    assert bp.for_session("dashboard:chat-1") is None
    with pytest.raises(bp.Conflict):
        bp.save("mate", bp.DEFAULTS, before["revision"])
    assert bp.describe("mate")["policy"] == saved
    path = bp.config_dir() / "member-records" / "bot-permissions.json"
    path.write_text(path.read_text().replace('"own"', '"all"'))
    with pytest.raises(bp.Invalid):
        bp.for_session("dashboard:member-mate")


def test_history_scope(saved):
    scope = {**saved, "bot": "mate", "active": {"chat-1": "running"}}

    def allowed(key, member="", workspace="work"):
        return bp.visible(
            scope,
            key,
            {"execution_context": {"member_id": member}, "workspace": workspace},
        )

    assert allowed("dashboard:member-mate", "mate")
    assert allowed("dashboard:member-other", "other")
    assert not allowed("dashboard:member-third", "third")
    assert not allowed("dashboard:chat-2")
    assert not allowed("dashboard:chat-2", "mate", "default")
    scope["history"] = "all"
    assert allowed("dashboard:chat-2")
    assert not allowed("dashboard_chat-1")
    scope["live"] = "read"
    assert allowed("dashboard:chat-1")
    assert not allowed("dashboard:member-third", "third")
    scope["history"] = "off"
    assert not allowed("dashboard:chat-2", "mate")


def test_control_and_schedule_limits(saved):
    for action in (
        "create",
        "fork",
        "send",
        "stop",
        "close",
        "handoff",
        "broadcast",
        "queue",
        "retry",
    ):
        assert not bp.allows(saved, action)
    for action in ("status", "summary", "read"):
        assert bp.allows(saved, action)
    assert bp.allows(saved, "cron_list")
    assert not bp.allows(saved, "cron_add")
    assert not bp.allows({**saved, "schedules": "off"}, "cron_list")
    assert bp.allows(None, "send")


def test_person_decision_bound_to_action_and_slot(saved, monkeypatch):
    from kiro_crew.dashboard.state_parts.slot_directory import SlotOrigin

    caller = SimpleNamespace(key="member-mate", workspace="work", _created_by="")
    target = SimpleNamespace(
        key="chat-1",
        workspace="work",
        _origin=SlotOrigin.USER,
        _created_by="",
        memory_mode="persistent",
    )
    state = SimpleNamespace(
        get_slot={"member-mate": caller, "chat-1": target}.get,
        request_approval=AsyncMock(return_value=True),
    )
    scope = {
        **saved,
        "owner": "ask",
        "history": "all",
        "workers": "manage",
        "bot": "mate",
        "live": "read",
    }
    monkeypatch.setattr(bp, "for_session", lambda key: scope)

    async def run():
        async with bp.review(state, "dashboard:member-mate", "chat-1", "send", "Hello"):
            assert bp.approved(caller, target, "send")
            assert not bp.approved(caller, target, "stop")
            assert not bp.approved(caller, SimpleNamespace(**vars(target)), "send")
        assert not bp.approved(caller, target, "send")
        assert state.request_approval.await_args.kwargs["person_only"]
        state.request_approval.return_value = False
        with pytest.raises(bp.Invalid):
            async with bp.review(state, "dashboard:member-mate", "chat-1", "stop", ""):
                pytest.fail("refused")
        state.request_approval.side_effect = asyncio.TimeoutError
        with pytest.raises(bp.Invalid):
            async with bp.review(state, "dashboard:member-mate", "chat-1", "stop", ""):
                pytest.fail("timed out")

    asyncio.run(run())


def test_mcp_history_filters_all_paths(saved, monkeypatch):
    from kiro_crew import mcp_core
    from kiro_crew.mcp_tools import sessions

    scope = {**saved, "bot": "mate", "active": {}}
    monkeypatch.setattr(
        mcp_core,
        "require_strict_session_key",
        lambda reason: ("dashboard:member-mate", ""),
    )
    monkeypatch.setattr(
        mcp_core, "_post", lambda *args, **kwargs: {"ok": True, "scope": scope}
    )

    class Log:
        def get_metadata(self, key):
            return {"workspace": "work"}

        def has_log(self, key):
            return True

        def list_sessions(self):
            return [{"key": "dashboard:chat-2", "title": "Hidden"}]

    monkeypatch.setattr(sessions, "ConversationLog", Log)
    monkeypatch.setattr(sessions, "_listing_log", Log)
    assert "Access denied" in sessions.get_chat_session(
        "", {"session_key": "dashboard:chat-2", "all_workspaces": True}
    )
    assert "Hidden" not in sessions.list_sessions("", {"all_workspaces": True})
    assert "Access denied" in sessions.search_chat_history(
        "", {"query": "Hidden", "crew": "remote"}
    )


def test_permissions_route_rejects_non_owner(monkeypatch):
    from kiro_crew.dashboard.handlers import bot_access

    monkeypatch.setattr(bot_access, "_deny_non_owner", AsyncMock(return_value=None))
    monkeypatch.setattr(
        bot_access, "is_host_owner_dashboard_request", lambda request: False
    )
    assert asyncio.run(bot_access.api_bot_permissions(SimpleNamespace())).status == 403


def test_owner_review_allows_only_one_exact_target(saved, monkeypatch, tmp_path):
    from chat_test_helpers import _make_state
    from kiro_crew.dashboard import session_control as sc
    from kiro_crew.dashboard.state_parts.slot_directory import SlotOrigin

    state = _make_state(tmp_path)
    caller = state.get_or_create_slot("member-mate", mode="member")
    target = state.get_or_create_slot("chat-2")
    target._origin = SlotOrigin.USER
    caller.workspace = target.workspace = "work"
    monkeypatch.setattr(state, "request_approval", AsyncMock(return_value=True))
    scope = {
        **saved,
        "bot": "mate",
        "owner": "ask",
        "history": "all",
        "workers": "manage",
        "live": "read",
    }
    monkeypatch.setattr(bp, "for_session", lambda key: scope)
    monkeypatch.setattr(sc, "session_control_enabled", lambda: True)
    key = "dashboard:member-mate"

    def check():
        return sc.authorize_target(
            state,
            caller_session_key=key,
            target="dashboard_chat-2",
            operation="send",
            precomputed_ownership_fenced=True,
        )

    async def run():
        with pytest.raises(sc.SessionControlError, match="created"):
            check()
        async with bp.review(state, key, "dashboard_chat-2", "send", "Review"):
            assert check() is target
        with pytest.raises(sc.SessionControlError):
            check()

    asyncio.run(run())


def test_revoked_during_owner_review(saved, monkeypatch):
    caller = SimpleNamespace(key="member-mate", workspace="work")
    target = SimpleNamespace(
        key="chat-1",
        workspace="work",
        _origin="user",
        _created_by="",
        memory_mode="persistent",
    )
    state = SimpleNamespace(
        get_slot={"member-mate": caller, "chat-1": target}.get,
        request_approval=AsyncMock(return_value=True),
    )
    scope = {
        **saved,
        "bot": "mate",
        "owner": "ask",
        "history": "all",
        "workers": "manage",
        "live": "read",
    }
    policies = iter([scope, {**scope, "owner": "off"}])
    monkeypatch.setattr(bp, "for_session", lambda key: next(policies))

    async def run():
        with pytest.raises(bp.Invalid):
            async with bp.review(
                state, "dashboard:member-mate", "chat-1", "send", "Review"
            ):
                pytest.fail("revoked")

    asyncio.run(run())


def test_bot_policy_blocks_actions_at_gateway(saved, monkeypatch):
    from kiro_crew.dashboard.handlers import session_control as routes

    monkeypatch.setattr(routes, "_private_caller_refusal", AsyncMock(return_value=None))
    bp.save("mate", saved, bp.describe("mate")["revision"])

    class Request(dict):
        headers = {"X-Session-Key": "dashboard:member-mate"}
        path = "/api/session-control/create"
        app = {
            "state": SimpleNamespace(
                get_slot=lambda key: SimpleNamespace(workspace="work")
            )
        }

    request = Request(internal_auth=True)
    assert asyncio.run(routes._require_internal(request)).status == 403
    request.path = "/api/session-control/status"
    assert asyncio.run(routes._require_internal(request)) is None
    request.app["state"].get_slot = lambda key: SimpleNamespace(workspace="other")
    assert asyncio.run(routes._require_internal(request)).status == 403
