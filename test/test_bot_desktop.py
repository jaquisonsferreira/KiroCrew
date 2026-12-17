import subprocess

import pytest

from kiro_crew import bot_desktop as desk
from kiro_crew import platform_compat
from kiro_crew.testing.wait import FALLBACK_TIMEOUT_SECS


def test_desktop_identity(monkeypatch, tmp_path):
    monkeypatch.setattr(desk, "config_dir", lambda: tmp_path)
    a = desk.identity("mate")
    assert a == desk.identity("mate") != desk.identity("default")
    monkeypatch.setattr(desk, "config_dir", lambda: tmp_path / "other")
    assert a != desk.identity("mate")


def test_run_has_no_host_access():
    args = desk.launch("kc-test")
    assert "--cap-drop=ALL" in args and "--security-opt=no-new-privileges" in args
    assert not set(args).intersection({"-v", "--mount", "--privileged", "-p", "--network=host"})
    assert "firefox-esr" in desk.DOCKERFILE


@pytest.mark.parametrize(
    "data",
    [
        {"op": "click", "x": 1280, "y": 1},
        {"op": "key", "key": "ctrl+a;id"},
        {"op": "type", "text": ""},
        {"op": "screen", "bot": "other"},
        {"op": "click", "x": True, "y": 4},
        {"op": "exec", "cmd": "id"},
    ],
)
def test_reject_invalid_input(data):
    with pytest.raises(desk.Invalid):
        desk.command(data)


def test_input_is_data(monkeypatch):
    from unittest.mock import Mock

    run = Mock(return_value=b"")
    monkeypatch.setattr(desk, "docker", run)
    desk.execute("local", "abc", {"op": "type", "text": "hello world"})
    assert "hello world" not in run.call_args.args
    assert (
        run.call_args.kwargs["stdin"]
        == b"xdotool\ntype\n--clearmodifiers\n--delay\n2\n--file\n-\n\nhello world"
    )
    assert desk.command({"op": "key", "key": "ctrl+l"})[-1] == "ctrl+l"


def test_desktop_input_uses_one_fixed_host_command(monkeypatch):
    from unittest.mock import Mock

    run = Mock(return_value=b"\x89PNG")
    monkeypatch.setattr(desk, "docker", run)
    for data in (
        {"op": "key", "key": "ctrl+l"},
        {"op": "move", "x": 43, "y": 72},
        {"op": "click", "x": 31, "y": 8},
        {"op": "right", "x": 10, "y": 4},
        {"op": "double", "x": 0, "y": 799},
        {"op": "type", "text": "Olá\n\núltima linha"},
        {"op": "screen"},
        {"op": "up"},
        {"op": "down"},
        {"op": "browser"},
        {"op": "terminal"},
        {"op": "files"},
    ):
        desk.execute("local", "abc", data)
        assert run.call_args.args == run.call_args_list[0].args
        assert run.call_args.args[:4] == ("local", "exec", "-i", "abc")
        header, separator, text = run.call_args.kwargs["stdin"].partition(b"\n\n")
        assert separator
        assert header.decode().splitlines() == desk.command(data)
        assert text == data.get("text", "").encode()


@pytest.mark.skipif(not platform_compat.IS_POSIX, reason="The container input reader needs sh")
def test_browser_opens_another_window_on_the_existing_profile(monkeypatch, tmp_path):
    from unittest.mock import Mock

    run = Mock(return_value=b"")
    monkeypatch.setattr(desk, "docker", run)
    desk.execute("local", "abc", {"op": "browser"})
    probe = """
xdotool() {
    case "$1" in
        search) printf '%s\\n' 43 51 ;;
        *) exit 1 ;;
    esac
}
xprop() {
    case "$2" in
        43) echo 'WM_WINDOW_ROLE(STRING) = "Dialog"' ;;
        51) echo 'WM_WINDOW_ROLE(STRING) = "browser"' ;;
    esac
}
timeout() {
    shift
    printf '%s\\n' "$@"
}
"""
    result = subprocess.run(
        ["/bin/sh", "-c", probe + run.call_args.args[-1]],
        env={"PATH": str(tmp_path)},
        cwd=tmp_path,
        input=run.call_args.kwargs["stdin"],
        capture_output=True,
        timeout=FALLBACK_TIMEOUT_SECS,
        check=True,
    )
    assert result.stdout.splitlines() == [
        b"xdotool",
        b"windowactivate",
        b"--sync",
        b"51",
        b"key",
        b"--clearmodifiers",
        b"ctrl+n",
    ]


def test_owner_takeover(monkeypatch):
    machine = desk.Desktop()
    monkeypatch.setattr(desk, "contexts", lambda: {"local": "local"})
    monkeypatch.setattr(desk, "start", lambda context, name: "abc")
    monkeypatch.setattr(desk, "execute", lambda *args: {"ok": True})
    with pytest.raises(desk.Denied):
        machine.handle("mate", {"op": "screen"}, False)
    machine.handle("mate", {"op": "start", "context": "local"}, True)
    assert machine.handle("mate", {"op": "screen"}, False) == {"ok": True}
    with pytest.raises(desk.Denied):
        machine.handle("mate", {"op": "stop"}, False)
    machine.handle("mate", {"op": "take"}, True)
    with pytest.raises(desk.Denied):
        machine.handle("mate", {"op": "screen"}, False)
    assert machine.handle("mate", {"op": "screen"}, True) == {"ok": True}
    machine.handle("mate", {"op": "release"}, True)
    assert machine.handle("mate", {"op": "screen"}, False) == {"ok": True}


def test_tool_cannot_select_a_different_bot_or_control_lifecycle(monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from kiro_crew.dashboard.handlers import bot_computer as handler

    class Request(dict):
        headers = {"X-Session-Key": "dashboard:member-mate"}
        app = {"state": SimpleNamespace()}

    req = Request(internal_auth=True)
    monkeypatch.setattr(handler, "session_key_is_attested", lambda req, key: False)
    assert asyncio.run(handler.api_desktop_tool(req)).status == 403
    monkeypatch.setattr(handler, "session_key_is_attested", lambda req, key: True)
    monkeypatch.setattr(handler, "target", lambda state, key: "bot:mate")
    monkeypatch.setattr(handler, "locked_by_policy", lambda: False)
    monkeypatch.setattr(
        handler,
        "read_bounded_json",
        AsyncMock(return_value=({"op": "start", "context": "local"}, None)),
    )
    assert asyncio.run(handler.api_desktop_tool(req)).status == 403
    monkeypatch.setattr(
        handler,
        "read_bounded_json",
        AsyncMock(return_value=({"op": "screen", "name": "other"}, None)),
    )
    assert asyncio.run(handler.api_desktop_tool(req)).status == 403


def test_tool_delivers_image(monkeypatch):
    from kiro_crew import mcp_core, mcp_tools
    from kiro_crew.validation import TextWithImage

    monkeypatch.setattr(
        mcp_core,
        "require_strict_session_key",
        lambda msg: ("dashboard:member-mate", ""),
    )
    monkeypatch.setattr(
        mcp_core, "_post", lambda path, args, session_key, timeout: {"image": "eA=="}
    )
    assert isinstance(mcp_tools.dispatch("bot_desktop", {"op": "screen"}), TextWithImage)


def test_restart_recovers_desktop_under_manual_control(monkeypatch, tmp_path):
    monkeypatch.setattr(desk, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(desk, "contexts", lambda: {"local": "local"})
    monkeypatch.setattr(desk, "start", lambda context, name: "container")
    monkeypatch.setattr(desk, "docker", lambda *args: b"")
    machine = desk.Desktop()
    machine.handle("a", {"op": "start", "context": "local"}, True)
    other = desk.Desktop()
    assert not other.handle("b", {"op": "status"}, True)["running"]
    restored = desk.Desktop()
    state = restored.handle("a", {"op": "status"}, True)
    assert state["running"] and state["manual"] and state["context"] == "local"
    restored.handle("a", {"op": "stop"}, True)
    assert not desk.Desktop().handle("a", {"op": "status"}, True)["running"]


def test_start_waits_for_x_server(monkeypatch):
    from unittest.mock import Mock

    run = Mock(side_effect=[b"", b"image", b"desktop-id\n", b""])
    monkeypatch.setattr(desk, "docker", run)
    assert desk.start("local", "test") == "desktop-id"
    assert run.call_args.args[:3] == ("local", "exec", "desktop-id")
    assert "xdpyinfo" in run.call_args.args[-1]


def test_pause_leaves_preview_but_blocks_both_inputs(monkeypatch):
    machine = desk.Desktop(context="local", container="id")
    monkeypatch.setattr(desk, "contexts", lambda: {"local": "local"})
    monkeypatch.setattr(desk, "execute", lambda *args: {"ok": True})
    with pytest.raises(desk.Denied):
        machine.handle("mate", {"op": "pause"}, False)
    assert machine.handle("mate", {"op": "pause"}, True)["paused"]
    assert machine.handle("mate", {"op": "screen"}, True)["ok"]
    for owner in (True, False):
        with pytest.raises(desk.Denied):
            machine.handle("mate", {"op": "key", "key": "Return"}, owner)
    with pytest.raises(desk.Denied):
        machine.handle("mate", {"op": "screen"}, False)
    assert machine.handle("mate", {"op": "take"}, True)["manual"]
    assert not machine.handle("mate", {"op": "release"}, True)["paused"]
    machine.handle("mate", {"op": "pause"}, True)
    assert not machine.handle("mate", {"op": "resume"}, True)["paused"]


def test_only_successful_bot_actions_are_published_without_content(monkeypatch):
    machine = desk.Desktop(context="local", container="id")
    monkeypatch.setattr(desk, "execute", lambda *args: {"ok": True})
    for op in ["move", "click"]:
        machine.handle("mate", {"op": op, "x": 210, "y": 30}, False)
    machine.handle("mate", {"op": "type", "text": "never record"}, False)
    machine.handle("mate", {"op": "key", "key": "ctrl+l"}, False)
    machine.handle("mate", {"op": "screen"}, True)
    events = machine.snapshot()["events"]
    assert [item["op"] for item in events] == ["move", "click", "type", "key"]
    assert events[1]["x"] == 210 and events[1]["y"] == 30
    assert "never record" not in str(events) and "ctrl+l" not in str(events)
    monkeypatch.setattr(desk, "execute", lambda *args: pytest.fail("invalid input executed"))
    with pytest.raises(desk.Invalid):
        machine.handle("mate", {"op": "move", "x": 9000, "y": 0}, False)
    assert machine.snapshot()["events"] == events
    assert desk.command({"op": "move", "x": 20, "y": 30}) == [
        "xdotool",
        "mousemove",
        "20",
        "30",
    ]


def test_live_geometry_clips_and_limits_window_names():
    from kiro_crew.desktop_feed import geometry

    assert geometry(b"-10 30 310 900 terminal") == {
        "x": 0,
        "y": 30,
        "width": 300,
        "height": 770,
        "app": "terminal",
    }
    assert geometry(b"3500 0 1 5 browser") is None
    assert geometry(b"1 1 200 200 personal-name") is None
    assert geometry(b"") is None


def test_feed_rejects_foreign_origins_and_non_owners(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock

    from kiro_crew.dashboard.handlers import bot_computer as handler

    monkeypatch.setattr(handler, "check_origin", lambda request, require: False)
    assert asyncio.run(handler.api_desktop_live({})).status == 403
    monkeypatch.setattr(handler, "check_origin", lambda request, require: True)
    monkeypatch.setattr(handler, "_deny_non_owner", AsyncMock(return_value=None))
    monkeypatch.setattr(handler, "is_host_owner_dashboard_request", lambda request: False)
    assert asyncio.run(handler.api_desktop_live({})).status == 403


def test_power_limits_and_auto_start_only_after_explicit_configuration(tmp_path, monkeypatch):
    from unittest.mock import Mock

    monkeypatch.setattr(desk, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(desk, "contexts", lambda: {"local": "local"})
    run = Mock(return_value=b"")
    monkeypatch.setattr(desk, "docker", run)
    monkeypatch.setattr(desk, "start", lambda context, name: "id")
    monkeypatch.setattr(desk, "execute", lambda *args: {"ok": True})
    machine = desk.Desktop()
    settings = dict(context="local", auto=True, cpus=1, memory=2, idle=30)
    with pytest.raises(desk.Denied):
        machine.handle("mate", {"op": "configure", **settings}, False)
    for key, value in [
        ("cpus", 0),
        ("memory", 99),
        ("idle", 1),
        ("auto", 1),
        ("context", "bad"),
    ]:
        with pytest.raises(desk.Invalid):
            machine.handle("mate", {"op": "configure", **settings, key: value}, True)
    machine.handle("mate", {"op": "configure", **settings}, True)
    assert not machine.container
    machine = desk.Desktop()
    assert machine.handle("mate", {"op": "screen"}, False)["ok"]
    assert machine.container == "id"
    assert any("--cpus=1" in c.args for c in run.call_args_list)
    machine.active_at -= 1900
    machine.suspend_if_idle()
    assert machine.suspended
    assert machine.handle("mate", {"op": "screen"}, False)["ok"]
    assert not machine.suspended
    machine.handle("mate", {"op": "stop"}, True)
    with pytest.raises(desk.Denied):
        desk.Desktop().handle("mate", {"op": "screen"}, False)


def test_openbox_frame_includes_title_bar_and_window_borders():
    from kiro_crew.desktop_feed import geometry

    assert geometry(b"1 479 484 316 terminal 1 1 20 5") == {
        "x": 0,
        "y": 459,
        "width": 486,
        "height": 341,
        "app": "terminal",
    }
