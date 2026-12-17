import asyncio
from unittest.mock import AsyncMock

import pytest

from kiro_crew.dashboard.handlers import bot_model_catalog as catalog


@pytest.mark.asyncio
async def test_catalog_tracks_executable_account_and_manual_refresh(monkeypatch):
    read = AsyncMock(return_value=[{"modelId": "example", "name": "Example"}])
    monkeypatch.setattr(catalog, "_probe", read)
    monkeypatch.setattr(catalog, "_publish", AsyncMock())
    version = [1]
    monkeypatch.setattr(catalog, "_fingerprint", lambda backend: version[0])
    cache = catalog.Catalog()
    await asyncio.gather(*(cache.check("codex", "", False) for _ in range(3)))
    assert read.await_count == 1
    version[0] += 1
    await cache.check("codex", "", False)
    await cache.check("codex", "", True)
    await cache.check("codex", "backup", False)
    assert read.await_count == 4


@pytest.mark.asyncio
async def test_empty_probe_retries_without_replacing_catalog(monkeypatch):
    publish = AsyncMock()
    monkeypatch.setattr(catalog, "_publish", publish)
    monkeypatch.setattr(catalog, "_fingerprint", lambda backend: 1)
    read = AsyncMock(side_effect=[[], [{"modelId": "example"}]])
    monkeypatch.setattr(catalog, "_probe", read)
    cache = catalog.Catalog()
    with pytest.raises(RuntimeError):
        await cache.check("claude", "", False)
    publish.assert_not_called()
    await cache.check("claude", "", False)
    publish.assert_awaited_once()


@pytest.mark.asyncio
async def test_recheck_routes_current_account_without_returning_path(monkeypatch):
    import json
    from types import SimpleNamespace

    from kiro_crew.dashboard import chat_utils

    slot = SimpleNamespace(_account_profiles={("thread", "codex"): ["/profiles/id"]})
    state = SimpleNamespace(get_slot=lambda key: slot, _bot_model_catalog=AsyncMock())
    state._bot_model_catalog.check.return_value = [{"model_name": "example"}]
    request = SimpleNamespace(app={"state": state})
    monkeypatch.setattr(chat_utils, "effective_session_key", lambda slot: "thread")
    monkeypatch.setattr(catalog, "selectable_backend_values", lambda: ["codex"])
    monkeypatch.setattr(catalog, "native_order", lambda backend: ["", "/profiles/id"])
    monkeypatch.setattr(catalog, "enabled_labels", lambda backend: {"id": "Personal"})
    response = await catalog.recheck(request, "codex", "refresh", "thread")
    assert json.loads(response.text) == {
        "account": "Personal",
        "primary": False,
        "models": [{"model_name": "example"}],
    }
    state._bot_model_catalog.check.assert_awaited_once_with("codex", "/profiles/id", True)
    assert (await catalog.recheck(request, "claude", "refresh", "")).status == 400
    assert (await catalog.recheck(request, "codex", "invalid", "")).status == 400
