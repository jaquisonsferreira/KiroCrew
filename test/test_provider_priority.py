import json
from types import SimpleNamespace

import pytest

from kiro_crew.dashboard import account_profiles as registry
from kiro_crew.dashboard.chat_turn import account_routing as routing


@pytest.mark.parametrize("backend", ["claude", "codex"])
def test_native_order_can_move_local_login_and_skip_paused(tmp_path, monkeypatch, backend):
    monkeypatch.setattr(registry, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(registry, "_signed_in", lambda *args: True)
    monkeypatch.setattr(registry, "overridden", lambda backend: False)
    monkeypatch.delenv(f"KIROCREW_{backend.upper()}_BACKUPS", raising=False)

    def change(action, **fields):
        return registry.profiles(backend, {"action": action, **fields})

    a = change("add", label="A")["accounts"][0]["id"]
    b = change("add", label="B")["accounts"][1]["id"]
    for key in (a, b):
        change("enable", id=key)
    assert change("first", id=b)["order"] == [b, "primary", a]
    assert change("down", id="primary")["order"] == [b, a, "primary"]
    assert routing.native_order(backend)[0].endswith(b)
    change("pause", id=b)
    assert routing.native_order(backend)[0].endswith(a)
    assert change("first", id="primary")["order"][0] == "primary"
    assert routing.native_order(backend)[0] == ""


@pytest.mark.asyncio
async def test_opencode_chain(tmp_path, monkeypatch):
    from kiro_crew import opencode_accounts as accounts
    from kiro_crew.agent_sdk.capabilities import capabilities_for

    monkeypatch.setattr(accounts, "config_dir", lambda: tmp_path)
    for provider in ["mimo", "deepseek", "openrouter"]:
        data = accounts.change(
            dict(
                action="add",
                provider=provider,
                name=provider,
                key="test-value-" + provider,
                model=provider + "-sample",
            )
        )
    assert "test-value" not in json.dumps(data)
    ids = [a["id"] for a in data["accounts"]]
    slot = SimpleNamespace(_account_profiles={})
    cfg = SimpleNamespace(agent=SimpleNamespace(acp_backend="opencode", member_acp_backend=""))
    turn = SimpleNamespace(
        slot=slot,
        session_key="dashboard:a",
        client=SimpleNamespace(capabilities=capabilities_for("opencode")),
        _prompt_depth=0,
    )
    for i, provider in enumerate(["mimo", "deepseek", "openrouter"]):
        options = routing.profile_kwargs(slot, turn.session_key, cfg, "opencode")
        pin = options["model"]
        assert pin.endswith("/" + provider + "-sample")
        config = {}
        accounts.register_model(config, pin)
        assert "test-value" not in json.dumps(config)
        env = {}
        accounts.apply_account(env, pin)
        assert env[accounts.KEY_ENV] == "test-value-" + provider
        choice = await routing.next_profile(turn)
        if i == 2:
            assert choice is None
        else:
            assert choice == ("opencode", ids[i + 1])
            slot._account_profiles[(turn.session_key, "opencode")].append(choice[1])
    assert routing.profile_kwargs(
        SimpleNamespace(_account_profiles={}), "dashboard:b", cfg, "opencode"
    )["model"].endswith("/mimo-sample")
    assert accounts.change(dict(action="first", id=ids[-1]))["accounts"][0]["id"] == ids[-1]
    accounts.change(dict(action="pause", id=ids[-1]))
    assert accounts.enabled()[0]["id"] == ids[0]


@pytest.mark.parametrize(
    "problem,expected",
    [
        ("insufficient_quota", True),
        ("Insufficient Balance", True),
        ("HTTP 429 Too Many Requests", False),
        ("invalid api key", False),
    ],
)
def test_opencode_quota_only(problem, expected):
    from kiro_crew.acp.client import AcpError, _raise_acp_error

    with pytest.raises(AcpError) as exc:
        _raise_acp_error(
            {"code": -32603, "message": "Internal error", "data": problem}, backend="opencode"
        )
    assert exc.value.usage_limit is expected


@pytest.mark.asyncio
async def test_account_edit_binds_key_to_endpoint_and_never_probes_custom_billing(
    tmp_path, monkeypatch
):
    from kiro_crew import opencode_accounts as accounts

    monkeypatch.setattr(accounts, "config_dir", lambda: tmp_path)
    fields = dict(provider="deepseek", name="example", model="test", key="synthetic")
    old = accounts.change(dict(action="add", **fields))["accounts"][0]
    updated = dict(action="edit", id=old["id"], url="https://example.invalid/v1", **fields)
    with pytest.raises(ValueError):
        accounts.change(dict(updated, key=""))
    accounts.change(updated)
    with pytest.raises(ValueError):
        accounts.apply_account({}, accounts.pin(old))
    result = await accounts.balance("")
    assert result == {"name": "example", "provider": "deepseek"}


def test_deepseek_balance():
    from kiro_crew import opencode_accounts as accounts

    assert accounts.deepseek_amount(
        {"balance_infos": [{"currency": "CNY", "total_balance": "9.10"}]}
    ) == {"remaining": 9.1, "currency": "CNY"}
    with pytest.raises(ValueError):
        accounts.deepseek_amount({"balance_infos": [{"currency": "USD", "total_balance": "NaN"}]})


@pytest.mark.asyncio
async def test_native_reorder_mid_chat_keeps_unspent_local_login(tmp_path, monkeypatch):
    from kiro_crew.agent_sdk.capabilities import capabilities_for

    monkeypatch.setattr(registry, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(registry, "_signed_in", lambda *args: True)
    monkeypatch.setattr(registry, "overridden", lambda backend: False)
    monkeypatch.delenv("KIROCREW_CODEX_BACKUPS", raising=False)
    row = registry.profiles("codex", {"action": "add", "label": "work"})["accounts"][0]
    for action in ("enable", "first"):
        registry.profiles("codex", {"action": action, "id": row["id"]})
    slot = SimpleNamespace(_account_profiles={})
    cfg = SimpleNamespace(agent=SimpleNamespace(acp_backend="codex", member_acp_backend=""))
    choice = routing.profile_kwargs(slot, "dashboard:a", cfg, "codex")
    assert choice["extra_env"]["CODEX_HOME"].endswith(row["id"])
    registry.profiles("codex", {"action": "first", "id": "primary"})
    turn = SimpleNamespace(
        slot=slot,
        session_key="dashboard:a",
        client=SimpleNamespace(capabilities=capabilities_for("codex")),
        _prompt_depth=0,
    )
    assert await routing.next_profile(turn) == ("codex", "")


@pytest.mark.asyncio
async def test_discovery_uses_saved_key_only_for_original_origin(tmp_path, monkeypatch):
    from aiohttp import web
    from aiohttp.test_utils import TestServer

    from kiro_crew import opencode_accounts as accounts

    monkeypatch.setattr(accounts, "config_dir", lambda: tmp_path)
    seen = []

    async def models(request):
        seen.append(request.headers.get("Authorization"))
        return web.json_response(
            {"data": [{"id": "vendor/model"}, {"id": "invalid id"}, {"id": "vendor/model"}]}
        )

    app = web.Application()
    app.router.add_get("/v1/models", models)
    app.router.add_get("/other/models", models)
    async with TestServer(app) as server:
        fields = dict(
            provider="custom", url=str(server.make_url("/v1")), model="example", name="demo"
        )
        account = accounts.change(dict(action="add", key="synthetic", **fields))["accounts"][0]
        assert await accounts.discover(account) == {"models": ["vendor/model"]}
        await accounts.discover(dict(account, url=str(server.make_url("/other"))))
        assert seen == ["Bearer synthetic", None]


@pytest.mark.parametrize(
    "message",
    [
        "Internal error: The quota of Token Plan has been exhausted",
        "Internal error: Token Plan quota exhausted",
        "Internal error: Monthly quota exceeded",
        "Internal error: Insufficient Balance",
    ],
)
def test_opencode_acp_quota_message(message):
    from kiro_crew.acp.client import AcpError, _raise_acp_error

    with pytest.raises(AcpError) as exc:
        _raise_acp_error(
            {
                "code": -32603,
                "message": message,
                "data": {"service": "session", "errorName": "APIError"},
            },
            backend="opencode",
        )
    assert exc.value.usage_limit


@pytest.mark.asyncio
async def test_owner_manages_providers_without_returning_keys(tmp_path, monkeypatch):
    from unittest.mock import AsyncMock

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.dashboard.handlers import openrouter as handler

    monkeypatch.setattr(handler.opencode_accounts, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(handler, "_deny_non_owner", AsyncMock(return_value=None))
    monkeypatch.setattr(handler, "is_host_owner_dashboard_request", lambda request: False)
    app = web.Application()
    app.router.add_route("*", "/api/openrouter", handler.api_openrouter)
    path = "/api/openrouter?view=providers"
    async with TestClient(TestServer(app)) as client:
        body = dict(action="add", provider="mimo", name="demo", model="example", key="synthetic")
        assert (await client.post(path, json=body)).status == 403
        assert (await client.get(path)).status == 403
        monkeypatch.setattr(handler, "is_host_owner_dashboard_request", lambda request: True)
        response = await client.post(path, json=body)
        assert response.status == 200
        assert "synthetic" not in await response.text()
        result = await (await client.get(path)).json()
        assert result["accounts"][0]["url"] == result["presets"]["mimo"]
        assert "synthetic" not in json.dumps(result)
        balance = await (await client.get("/api/openrouter?view=provider-balance")).json()
        assert balance == {"name": "demo", "provider": "mimo"}
        for url in ("http://example.org", "https://a:b@example.org", "https://example.org?key=x"):
            assert (await client.post(path, json=dict(body, url=url, name="other"))).status == 400


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "status,code",
    [
        (401, "provider_auth_failed"),
        (403, "provider_auth_failed"),
        (404, "provider_catalog_unavailable"),
        (429, "provider_rate_limited"),
    ],
)
async def test_discovery_reports_provider_status_without_echoing_request(
    tmp_path, monkeypatch, status, code
):
    from unittest.mock import AsyncMock

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.dashboard.handlers import openrouter as handler

    monkeypatch.setattr(handler.opencode_accounts, "config_dir", lambda: tmp_path)
    monkeypatch.setattr(handler, "_deny_non_owner", AsyncMock(return_value=None))
    monkeypatch.setattr(handler, "is_host_owner_dashboard_request", lambda request: True)

    async def models(request):
        return web.json_response({"error": request.headers["Authorization"]}, status=status)

    app = web.Application()
    app.router.add_get("/v1/models", models)
    app.router.add_post("/api/openrouter", handler.api_openrouter)
    async with TestClient(TestServer(app)) as client:
        body = dict(
            action="discover", provider="mimo", key="synthetic", url=str(client.make_url("/v1"))
        )
        response = await client.post("/api/openrouter?view=providers", json=body)
        assert response.status == 502
        assert await response.json() == {"code": code, "error": code, "upstreamStatus": status}


@pytest.mark.asyncio
async def test_managed_opencode_uses_same_private_paths_for_probe_and_session(
    tmp_path, monkeypatch
):
    import asyncio

    from kiro_crew import opencode_accounts as accounts
    from kiro_crew.acp.client import AcpClient
    from kiro_crew.acp.harness import opencode

    monkeypatch.setattr(accounts, "config_dir", lambda: tmp_path)
    paths = ("XDG_DATA_HOME", "XDG_CONFIG_HOME")
    ambient = {key: str(tmp_path / "global" / key) for key in paths}
    ambient["OPENCODE_DB"] = str(tmp_path / "global.db")
    for key, value in ambient.items():
        monkeypatch.setenv(key, value)
    captured = {}

    def probe(*args, env, **kwargs):
        captured.update(env)
        return SimpleNamespace(returncode=0, stdout=env["OPENCODE_CONFIG_CONTENT"], stderr="")

    monkeypatch.setattr(opencode.platform_compat, "run_killing_tree_on_timeout", probe)
    for name in ("first", "second"):
        accounts.change(
            dict(action="add", provider="mimo", name=name, model="sample", key="synthetic")
        )
    first, second = accounts.enabled()
    locations = []
    for account in (first, second, first):
        model = accounts.pin(account)
        client = AcpClient(work_dir=tmp_path, acp_backend="opencode")
        adapter = opencode.OpencodeLaunch()
        client._process_adapter = adapter
        client._model = adapter._account_model = model
        adapter._config_content = opencode._opencode_routing_config("opencode", model=model)
        issue, _ = opencode._verify_opencode_routing(
            client, "opencode", ["opencode", "debug", "config"], adapter._config_content
        )
        assert not issue
        assert accounts.KEY_ENV not in captured
        env = ambient.copy()
        await adapter.prepare_spawn_env(env, to_thread=asyncio.to_thread)
        assert env[accounts.KEY_ENV] == "synthetic"
        assert "OPENCODE_DB" not in captured and "OPENCODE_DB" not in env
        for key in paths:
            assert env[key] == captured[key] != ambient[key]
        locations.append(tuple(env[key] for key in paths))
    assert locations[0] == locations[2]
    assert all(a != b for a, b in zip(locations[0], locations[1]))
    native = ambient.copy()
    await opencode.OpencodeLaunch().prepare_spawn_env(native, to_thread=asyncio.to_thread)
    assert ambient.items() <= native.items()


@pytest.mark.asyncio
@pytest.mark.parametrize("backend", ["claude", "codex"])
async def test_local_before_backup_added_mid_chat(monkeypatch, backend):
    from kiro_crew.agent_sdk.capabilities import capabilities_for
    from kiro_crew.dashboard import chat_runner

    order = [""]
    monkeypatch.setattr(chat_runner, "native_order", lambda _: order.copy())
    slot = SimpleNamespace(_account_profiles={})
    cfg = SimpleNamespace(agent=SimpleNamespace(acp_backend=backend, member_acp_backend=""))
    key = "dashboard:a"
    turn = SimpleNamespace(
        slot=slot,
        session_key=key,
        client=SimpleNamespace(capabilities=capabilities_for(backend)),
        _prompt_depth=0,
    )
    assert routing.profile_kwargs(slot, key, cfg, backend) == {}
    order.append("backup")
    assert await routing.next_profile(turn) == (backend, "backup")
    slot._account_profiles.setdefault((key, backend), []).append("backup")
    assert await routing.next_profile(turn) is None


@pytest.mark.asyncio
async def test_queued_model_wins_over_inherited_default(monkeypatch):
    from unittest.mock import AsyncMock

    from kiro_crew import opencode_accounts
    from kiro_crew.dashboard import chat_runner
    from kiro_crew.dashboard.chat_utils import session_key_for

    key = session_key_for("a")
    rows = [{"id": "1111111111", "model": "first"}, {"id": "2222222222", "model": "second"}]
    monkeypatch.setattr(opencode_accounts, "enabled", lambda: rows)
    monkeypatch.setattr(
        chat_runner, "_inherited_default_model", AsyncMock(return_value="native/other")
    )
    cfg = SimpleNamespace(agent=SimpleNamespace(acp_backend="opencode", member_acp_backend=""))
    state = SimpleNamespace(sessions=SimpleNamespace(_cfg=cfg))
    slot = SimpleNamespace(key="a", model="", agent="", backend="opencode", _account_profiles={})
    for row in rows:
        if row == rows[1]:
            slot._account_profiles[(key, "opencode")].append(row["id"])
        model = await chat_runner._chat_default_model(
            state, slot, key, kiro_agent=None, crew_alias="", agent_model=""
        )
        assert model == opencode_accounts.pin(row)
        state.sessions.allocation_requested_model = lambda _, stamp=model: stamp
        state.sessions.get_provider = lambda _: object()
        assert not chat_runner._live_session_off_chat(
            state, slot, default_model=model, agent_model="", kiro_agent=None
        )
        assert routing.profile_kwargs(slot, key, cfg, "opencode", inherited=model)["model"] == model
        assert await routing.side_account_kwargs(slot, "opencode") == {"model": model}
    slot.model = "native/explicit"
    assert not await chat_runner._chat_default_model(
        state, slot, key, kiro_agent=None, crew_alias="", agent_model=""
    )
