from __future__ import annotations

import asyncio
import json
import logging
import math
import re
from pathlib import Path
from threading import Lock
from typing import TypedDict

import aiohttp

from kiro_crew.atomic_write import atomic_write
from kiro_crew.config.paths import config_dir
from kiro_crew.secrets import SecretVault
from kiro_crew.validation import QUALIFIED_MODEL_PATTERN

logger = logging.getLogger(__name__)

_PREFIX = "KIROCREW_OPENROUTER_KEY_"
_ACTIVE = "KIROCREW_OPENROUTER_ACTIVE"
_LOCK = Lock()


class Unavailable(Exception):
    pass


def accounts() -> dict[str, object]:
    vault = SecretVault(config_dir())
    names = sorted(
        item.removeprefix(_PREFIX) for item in vault.list_names() if item.startswith(_PREFIX)
    )
    active = vault.get(_ACTIVE)
    name = active.reveal() if active else ""
    return {"active": name if name in names else "", "accounts": names}


def _key() -> str:
    vault = SecretVault(config_dir())
    active = vault.get(_ACTIVE)
    if not active:
        return ""
    name = active.reveal()
    if not re.fullmatch("[a-zA-Z0-9_]{1,32}", name):
        raise Unavailable
    key = vault.get(_PREFIX + name)
    if not key:
        raise Unavailable
    return key.reveal()


def apply_account(env: dict[str, str]) -> None:
    key = _key()
    if key:
        env["OPENROUTER_API_KEY"] = key


async def usage(key: str) -> dict[str, float | None]:
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as client:
            async with client.get(
                "https://openrouter.ai/api/v1/key",
                headers={"Authorization": f"Bearer {key}"},
                allow_redirects=False,
            ) as response:
                if response.status in (401, 403):
                    raise ValueError
                if response.status != 200:
                    raise Unavailable
                payload = await response.json()
    except (aiohttp.ClientError, TimeoutError) as exc:
        raise Unavailable from exc
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict) or "usage" not in data:
        raise Unavailable
    result = {}
    for field in ("usage", "limit", "limit_remaining"):
        value = data.get(field)
        if value is not None and (type(value) not in (float, int) or not math.isfinite(value)):
            raise Unavailable
        result["remaining" if field == "limit_remaining" else field] = value
    return result


async def balance() -> dict[str, float | None]:
    key = await asyncio.to_thread(_key)
    return await usage(key) if key else {}


def _save(action: str, name: str, key: str) -> dict[str, object]:
    with _LOCK:
        vault = SecretVault(config_dir())
        entry = _PREFIX + name
        if action == "add":
            if entry in vault.list_names():
                raise ValueError
            vault.set_many_sync({entry: key, _ACTIVE: name})
        elif not vault.get(entry):
            raise ValueError
        elif action == "select":
            vault.set_sync(_ACTIVE, name)
        elif action == "remove":
            if accounts()["active"] == name:
                vault.delete_sync(_ACTIVE)
            vault.delete_sync(entry)
        else:
            raise ValueError
        return accounts()


async def change(body: dict[str, object]) -> dict[str, object]:
    action, name, key = body.get("action"), body.get("name"), body.get("key", "")
    if not isinstance(name, str) or not re.fullmatch("[a-zA-Z0-9_]{1,32}", name):
        raise ValueError
    if not isinstance(action, str) or not isinstance(key, str):
        raise ValueError
    if action == "add":
        if not re.fullmatch("[!-~]{10,512}", key):
            raise ValueError
        await usage(key)
    return await asyncio.to_thread(_save, action, name, key)


class TokenRates(TypedDict, total=False):
    inputUsd: float
    outputUsd: float


def token_rates(source: object, cached: bool = False) -> TokenRates:
    if not isinstance(source, dict):
        return {}
    rates: TokenRates = {}
    for key in ("inputUsd", "outputUsd"):
        source_key = key if cached else ("prompt" if key == "inputUsd" else "completion")
        raw = source.get(source_key)
        if (
            not isinstance(raw, (int, float, str))
            or isinstance(raw, bool)
            or isinstance(raw, str)
            and len(raw) > 48
        ):
            continue
        try:
            value = float(raw)
        except (ValueError, OverflowError):
            continue
        if math.isfinite(value) and 0 <= value <= 100:
            if key == "inputUsd":
                rates["inputUsd"] = value
            else:
                rates["outputUsd"] = value
    return rates


class CatalogEntry(TokenRates):
    model_name: str
    display_name: str
    context: int
    output: int
    reasoning: bool


def _valid_pin(value: object) -> bool:
    return (
        isinstance(value, str)
        and value.startswith("openrouter/")
        and len(value) <= 64
        and re.fullmatch(QUALIFIED_MODEL_PATTERN, value) is not None
        and not value.endswith(":batch")
    )


def _parse_models(payload: object) -> list[CatalogEntry]:
    rows = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(rows, list):
        raise Unavailable
    found: dict[str, CatalogEntry] = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str):
            continue
        pin = "openrouter/" + row["id"]
        params = row.get("supported_parameters")
        architecture = row.get("architecture")
        outputs = architecture.get("output_modalities") if isinstance(architecture, dict) else None
        if (
            not _valid_pin(pin)
            or not isinstance(params, list)
            or "tools" not in params
            or not isinstance(outputs, list)
            or "text" not in outputs
        ):
            continue
        provider = row.get("top_provider")
        output = provider.get("max_completion_tokens") if isinstance(provider, dict) else None
        context = row.get("context_length")
        name = row.get("name")
        found[pin] = {
            **token_rates(row.get("pricing")),
            "model_name": pin,
            "display_name": (
                name.strip()[:160] if isinstance(name, str) and name.strip() else row["id"]
            ),
            "context": context if type(context) is int and context > 0 else 0,
            "output": output if type(output) is int and output > 0 else 0,
            "reasoning": "reasoning" in params or "reasoning_effort" in params,
        }
    if not found:
        raise Unavailable
    return list(found.values())


async def _fetch_models() -> object:
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as client:
            async with client.get(
                "https://openrouter.ai/api/v1/models", allow_redirects=False
            ) as response:
                if response.status != 200:
                    raise Unavailable
                body = bytearray()
                async for chunk in response.content.iter_chunked(65536):
                    body.extend(chunk)
                    if len(body) > 8 * 1024 * 1024:
                        raise Unavailable
                return json.loads(body)
    except (aiohttp.ClientError, TimeoutError, ValueError) as exc:
        raise Unavailable from exc


def _catalog_path() -> Path:
    return config_dir() / "openrouter-models.json"


def _read_catalog() -> list[CatalogEntry]:
    try:
        data = json.loads(_catalog_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        logger.warning("OpenRouter catalog read failed", extra={"error_type": type(exc).__name__})
        return []
    if not isinstance(data, list):
        return []
    return [
        CatalogEntry(
            model_name=row["model_name"],
            display_name=row["display_name"],
            context=row["context"],
            output=row["output"],
            reasoning=row["reasoning"],
            **token_rates(row, cached=True),
        )
        for row in data
        if isinstance(row, dict)
        and _valid_pin(row.get("model_name"))
        and isinstance(row.get("display_name"), str)
        and type(row.get("context")) is int
        and type(row.get("output")) is int
        and isinstance(row.get("reasoning"), bool)
    ]


def cached_models() -> list[CatalogEntry]:
    return _read_catalog()


async def catalog() -> dict[str, object]:
    try:
        models = _parse_models(await _fetch_models())
    except Unavailable:
        cached = await asyncio.to_thread(_read_catalog)
        if not cached:
            raise
        return {"models": cached, "stale": True}
    await asyncio.to_thread(atomic_write, _catalog_path(), json.dumps(models), mode=0o600)
    return {"models": models, "stale": False}


def catalog_model(pin: str) -> CatalogEntry | None:
    if not _valid_pin(pin) or not _key():
        return None
    return next((row for row in _read_catalog() if row["model_name"] == pin), None)


def register_model(config: dict[str, object], pin: str) -> None:
    entry = catalog_model(pin)
    if entry is None:
        return
    target = config
    for part in ("provider", "openrouter", "models"):
        child = target.setdefault(part, {})
        if not isinstance(child, dict):
            return
        target = child
    model_id = pin.removeprefix("openrouter/")
    settings: dict[str, object] = {
        "name": model_id,
        "tool_call": True,
        "reasoning": entry["reasoning"],
    }
    if entry["context"] > 0 and entry["output"] > 0:
        settings["limit"] = {"context": entry["context"], "output": entry["output"]}
    target.setdefault(model_id, settings)
