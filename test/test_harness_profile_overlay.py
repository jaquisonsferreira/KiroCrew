import json
from pathlib import Path

import pytest

from kiro_crew.config import loader


@pytest.mark.parametrize(
    "local,expected",
    [
        ({}, ("gpt-test", "medium")),
        ({"model": "local-model"}, ("local-model", "medium")),
        ({"reasoning_effort": "low"}, ("gpt-test", "low")),
        ({"acp_backend": "pi"}, ("auto", "")),
    ],
)
def test_overlay_switch_preserves_base(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    local: dict[str, str],
    expected: tuple[str, str],
) -> None:
    base = tmp_path / "config.json"
    overlay = tmp_path / "config.local.json"
    monkeypatch.setattr(loader, "config_path", lambda: base)
    monkeypatch.setattr(loader, "config_local_path", lambda: overlay)
    profiles = {"codex": {"model": "gpt-test", "reasoning_effort": "medium"}}
    agent = {
        "acp_backend": "claude",
        "model": "base-model",
        "reasoning_effort": "high",
        "harness_defaults": profiles,
    }
    base.write_text(json.dumps({"agent": agent}), encoding="utf-8")
    overlay.write_text(json.dumps({"agent": {"acp_backend": "codex", **local}}), encoding="utf-8")
    config = loader.KiroCrewConfig.load()
    assert (config.agent.model, config.agent.reasoning_effort) == expected
    config.save()
    saved = json.loads(base.read_text(encoding="utf-8"))["agent"]
    assert (saved["model"], saved["reasoning_effort"]) == ("base-model", "high")
    assert saved["harness_defaults"]["codex"] == profiles["codex"]
