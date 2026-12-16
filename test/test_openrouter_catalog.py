import json

import pytest

from kiro_crew import model_registry, openrouter
from kiro_crew.acp.harness.opencode import _opencode_routing_config
from kiro_crew.acp_backends import ACP_BACKEND_OPENCODE
from kiro_crew.config.harness_defaults import available_default
from kiro_crew.config.loader import AgentConfig, KiroCrewConfig

ID = "deepseek/deepseek-v4.1-flash-1214"
PIN = "openrouter/" + ID
ROW = {
    "id": ID,
    "name": "DeepSeek V4.1 Flash 1214",
    "supported_parameters": ["tools", "reasoning"],
    "architecture": {"output_modalities": ["text"]},
    "context_length": 1048576,
    "top_provider": {"max_completion_tokens": 8192},
}


@pytest.fixture
def catalog(tmp_path, monkeypatch):
    monkeypatch.setattr(openrouter, "config_dir", lambda: tmp_path)
    monkeypatch.delenv("OPENCODE_CONFIG_CONTENT", raising=False)
    openrouter._save("add", "work", "test-value-work")
    rows = [
        ROW,
        ROW,
        None,
        {**ROW, "id": "../oops"},
        {**ROW, "id": "vendor/chat", "supported_parameters": []},
        {**ROW, "id": "vendor/picture", "architecture": {"output_modalities": ["image"]}},
    ]

    async def fetch():
        if not rows:
            raise openrouter.Unavailable
        return {"data": rows}

    monkeypatch.setattr(openrouter, "_fetch_models", fetch)
    return rows


@pytest.mark.asyncio
async def test_catalog_pin_survives_old_advertisement(catalog, monkeypatch):
    monkeypatch.setattr(model_registry, "advertised_models", lambda namespace: ["other/model"])
    assert not available_default(PIN, ACP_BACKEND_OPENCODE)
    result = await openrouter.catalog()
    assert [m["model_name"] for m in result["models"]] == [PIN]
    assert available_default(PIN, ACP_BACKEND_OPENCODE)
    cfg = KiroCrewConfig(agent=AgentConfig(acp_backend=ACP_BACKEND_OPENCODE, model=PIN))
    assert cfg.acp_effective_model(None, None) == PIN
    config = json.loads(_opencode_routing_config(ACP_BACKEND_OPENCODE, model=PIN))
    assert config["permission"]["*"] == "ask"
    entry = config["provider"]["openrouter"]["models"][ID]
    assert entry["tool_call"] is True
    assert entry["limit"] == {"context": 1048576, "output": 8192}
    assert "provider" not in json.loads(
        _opencode_routing_config(ACP_BACKEND_OPENCODE, model="other/model")
    )
    await openrouter.change({"action": "remove", "name": "work"})
    assert not available_default(PIN, ACP_BACKEND_OPENCODE)


@pytest.mark.asyncio
async def test_offline_refresh_retains_previous_catalog(catalog, monkeypatch):
    original = await openrouter.catalog()
    catalog.clear()
    cached = await openrouter.catalog()
    assert cached["stale"] and cached["models"] == original["models"]
    monkeypatch.setenv(
        "OPENCODE_CONFIG_CONTENT",
        json.dumps({"provider": {"openrouter": {"models": {ID: {"name": "custom"}}}}}),
    )
    config = json.loads(_opencode_routing_config(ACP_BACKEND_OPENCODE, model=PIN))
    assert config["provider"]["openrouter"]["models"][ID] == {"name": "custom"}


@pytest.mark.asyncio
async def test_catalog_endpoint_is_owner_only_and_handles_empty_results(catalog, monkeypatch):
    from unittest.mock import AsyncMock

    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer

    from kiro_crew.dashboard.handlers import openrouter as handler

    monkeypatch.setattr(handler, "_deny_non_owner", AsyncMock(return_value=None))
    monkeypatch.setattr(handler, "is_host_owner_dashboard_request", lambda request: False)
    app = web.Application()
    app.router.add_get("/api/openrouter", handler.api_openrouter)
    async with TestClient(TestServer(app)) as client:
        url = "/api/openrouter?view=models"
        assert (await client.get(url)).status == 403
        monkeypatch.setattr(handler, "is_host_owner_dashboard_request", lambda request: True)
        await openrouter.change({"action": "remove", "name": "work"})
        response = await client.get(url)
        assert response.status == 200
        assert response.headers["Cache-Control"] == "no-store"
        assert (await response.json())["models"][0]["model_name"] == PIN
        catalog.clear()
        openrouter._catalog_path().unlink()
        assert (await client.get(url)).status == 503
