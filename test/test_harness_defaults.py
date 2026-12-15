import json
from pathlib import Path

import pytest
from aiohttp.test_utils import TestClient, TestServer
from test_config_patch import _make_app, _patch, _seed_config

from kiro_crew.config import loader


@pytest.fixture
def tmp_config(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "config.json"
    monkeypatch.setattr(loader, "config_path", lambda: path)
    monkeypatch.setattr(loader, "config_local_path", lambda: tmp_path / "config.local.json")
    return path


@pytest.mark.asyncio
@pytest.mark.parametrize("initial", ["claude", "codex"])
async def test_harness_defaults_round_trip(
    tmp_config: Path, initial: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from kiro_crew import model_registry
    from kiro_crew.config.loader import KiroCrewConfig

    monkeypatch.setattr(
        model_registry,
        "_ADVERTISED_MODELS",
        {"codex": ["gpt-test[medium]"], "claude_code": ["claude-opus-5-5[1m]"]},
    )
    raw = _seed_config()
    raw["agent"].update(acp_backend=initial, model="opus-5.5-1m", reasoning_effort="high")
    tmp_config.write_text(json.dumps(raw), encoding="utf-8")
    async with TestClient(TestServer(_make_app())) as client:

        async def save(key: str, value: str) -> None:
            response = await _patch(client, f"agent.{key}", value)
            assert response.status == 200, await response.text()

        if initial == "claude":
            await save("acp_backend", "codex")
        agent = KiroCrewConfig.load().agent
        assert (agent.model, agent.reasoning_effort) == ("auto", "")
        await save("model", "gpt-test")
        await save("reasoning_effort", "medium")
        await save("acp_backend", "claude")
        agent = KiroCrewConfig.load().agent
        assert (agent.model, agent.reasoning_effort) == ("opus-5.5-1m", "high")
        await save("acp_backend", "codex")
        cfg = KiroCrewConfig.load()
        assert (cfg.agent.model, cfg.agent.reasoning_effort) == ("gpt-test", "medium")
        assert cfg.acp_effective_model(None, None) == "gpt-test"
        monkeypatch.setattr(model_registry, "_ADVERTISED_MODELS", {"codex": ["gpt-other[low]"]})
        assert cfg.acp_effective_model(None, None) == ""
        assert cfg.resolve_session_effort(None) == ""
        monkeypatch.setattr(model_registry, "_ADVERTISED_MODELS", {"codex": ["gpt-test[medium]"]})
        assert cfg.acp_effective_model(None, None) == "gpt-test"
        assert cfg.resolve_session_effort(None) == "medium"


def test_harness_defaults_unavailable_readout(monkeypatch: pytest.MonkeyPatch) -> None:
    from kiro_crew import model_registry
    from kiro_crew.config.loader import AgentConfig, KiroCrewConfig, resolve_effective_model

    monkeypatch.setattr(model_registry, "_ADVERTISED_MODELS", {"codex": ["gpt-other[low]"]})
    cfg = KiroCrewConfig(agent=AgentConfig(acp_backend="codex", model="gpt-retired"))
    assert resolve_effective_model(cfg, None) == ""
    assert resolve_effective_model(cfg, None, backend="codex") == ""
    assert cfg.agent.model == "gpt-retired"


@pytest.mark.asyncio
@pytest.mark.parametrize(("saved_effort", "expected"), [("", "high"), ("low", "low")])
async def test_harness_defaults_migrate_pair(
    tmp_config: Path, saved_effort: str, expected: str
) -> None:
    from kiro_crew.config.loader import KiroCrewConfig

    raw = _seed_config()
    raw["agent"].update(acp_backend="codex", model="gpt-test[high]", reasoning_effort=saved_effort)
    tmp_config.write_text(json.dumps(raw), encoding="utf-8")
    async with TestClient(TestServer(_make_app())) as client:
        for target in ("claude", "codex"):
            response = await _patch(client, "agent.acp_backend", target)
            assert response.status == 200
    loaded = KiroCrewConfig.load().agent
    assert (loaded.model, loaded.reasoning_effort) == ("gpt-test", expected)
