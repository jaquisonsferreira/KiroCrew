"""Ordered, owner-managed OpenCode accounts. Only the selected key reaches a child."""

from __future__ import annotations

import asyncio
import json
import math
import re
import uuid
from threading import Lock
from typing import TypedDict
from urllib.parse import urlsplit

import aiohttp

from kiro_crew import openrouter
from kiro_crew._ssl_compat import system_trust_context
from kiro_crew.config.paths import config_dir
from kiro_crew.secrets import SecretVault
from kiro_crew.validation import QUALIFIED_MODEL_PATTERN

KEY_ENV = "OPENCODE_PROVIDER_API_KEY"
_MANAGED_MODEL = re.compile(r"^kc([a-f0-9]{10})/")
_STORE = "KIROCREW_OPENCODE_ACCOUNTS"
_LOCK = Lock()
PROVIDERS = {
    "mimo": "Xiaomi MiMo",
    "deepseek": "DeepSeek",
    "groq": "Groq",
    "ollama": "Ollama",
    "lmstudio": "LM Studio",
    "openrouter": "OpenRouter",
}
PRESETS = {
    "mimo": "https://api.xiaomimimo.com/v1",
    "deepseek": "https://api.deepseek.com",
    "groq": "https://api.groq.com/openai/v1",
    "ollama": "http://127.0.0.1:11434/v1",
    "lmstudio": "http://127.0.0.1:1234/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "custom": "",
}


class Account(TypedDict):
    id: str
    provider: str
    name: str
    url: str
    model: str
    enabled: bool
    legacy: str


def _load() -> list[dict[str, object]]:
    entry = SecretVault(config_dir()).get(_STORE)
    if not entry:
        return []
    rows = json.loads(entry.reveal())
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError("accounts")
    return rows


def _public(row: dict[str, object]) -> Account:
    return Account(
        id=str(row["id"]),
        provider=str(row["provider"]),
        name=str(row["name"]),
        url=str(row["url"]),
        model=str(row["model"]),
        enabled=row["enabled"] is True,
        legacy=str(row["legacy"]),
    )


def enabled() -> list[Account]:
    return [_public(row) for row in _load() if row["enabled"]]


def view() -> dict[str, object]:
    return {"accounts": [_public(row) for row in _load()], "presets": PRESETS, "names": PROVIDERS}


def _text(body: dict[str, object], field: str, default: str = "") -> str:
    value = body.get(field, default)
    if not isinstance(value, str) or not value.isprintable():
        raise ValueError(field)
    return value.strip()


def _endpoint(provider: str, value: str) -> str:
    if provider not in PRESETS:
        raise ValueError("provider")
    url = (value or PRESETS[provider]).rstrip("/")
    parsed = urlsplit(url)
    local = parsed.hostname in ("localhost", "127.0.0.1", "::1")
    if (
        not parsed.hostname
        or parsed.username is not None
        or parsed.query
        or parsed.fragment
        or len(url) > 512
        or parsed.port == 0
        or not re.fullmatch(r"[a-zA-Z0-9:/._%\[\]-]+", url)
        or not (parsed.scheme == "https" or (local and parsed.scheme == "http"))
    ):
        raise ValueError("url")
    if provider == "openrouter" and url != PRESETS[provider]:
        raise ValueError("url")
    return url


def _record(body: dict[str, object], previous: dict[str, object]) -> dict[str, object]:
    provider = _text(body, "provider")
    url = _endpoint(provider, _text(body, "url"))
    key = _text(body, "key")
    legacy = _text(body, "legacy")
    if legacy:
        if provider != "openrouter" or key or not re.fullmatch(r"[a-zA-Z0-9_]{1,32}", legacy):
            raise ValueError("legacy")
        if not SecretVault(config_dir()).get(openrouter._PREFIX + legacy):
            raise ValueError("legacy")
    elif not key and previous.get("url") == url and previous.get("provider") == provider:
        key = str(previous["key"])
    if not key and not legacy and provider not in ("ollama", "lmstudio", "custom"):
        raise ValueError("key")
    if key and not re.fullmatch(r"[!-~]{1,512}", key):
        raise ValueError("key")
    return {"provider": provider, "url": url, "key": key, "legacy": legacy}


def _credential(row: dict[str, object]) -> str:
    if row["legacy"]:
        key = SecretVault(config_dir()).get(openrouter._PREFIX + str(row["legacy"]))
        if not key:
            raise openrouter.Unavailable
        return key.reveal()
    return str(row["key"])


def _valid_model(model: str) -> bool:
    pin = "kc1234567890/" + model
    return len(pin) <= 64 and re.fullmatch(QUALIFIED_MODEL_PATTERN, pin) is not None


def change(body: dict[str, object]) -> dict[str, object]:
    with _LOCK:
        rows = _load()
        action = _text(body, "action")
        row = next((item for item in rows if item["id"] == body.get("id")), None)
        if action == "add":
            if len(rows) >= 20:
                raise ValueError("capacity")
            row = {"id": uuid.uuid4().hex[:10], "enabled": True}
            rows.append(row)
        if row is None:
            raise ValueError("id")
        if action in ("add", "edit"):
            name = _text(body, "name")
            model = _text(body, "model")
            if not 1 <= len(name) <= 48 or not _valid_model(model):
                raise ValueError("model")
            if any(x is not row and str(x["name"]).casefold() == name.casefold() for x in rows):
                raise ValueError("duplicate")
            record = _record(body, row)
            if action == "edit" and (row["url"], row["provider"]) != (
                record["url"],
                record["provider"],
            ):
                row["id"] = uuid.uuid4().hex[:10]
            row.update(record, name=name, model=model)
        elif action in ("first", "up", "down"):
            index = rows.index(row)
            target = 0 if action == "first" else index + (1 if action == "down" else -1)
            if not 0 <= target < len(rows) or (action == "first" and not row["enabled"]):
                raise ValueError("order")
            rows.insert(target, rows.pop(index))
        elif action in ("enable", "pause"):
            row["enabled"] = action == "enable"
        elif action == "remove":
            rows.remove(row)
        else:
            raise ValueError("action")
        SecretVault(config_dir()).set_sync(_STORE, json.dumps(rows))
        return view()


def pin(account: Account) -> str:
    return f"kc{account['id']}/{account['model']}"


def account_id(model: str) -> str:
    match = _MANAGED_MODEL.match(model)
    return match.group(1) if match else ""


def _find(model: str) -> dict[str, object] | None:
    if not account_id(model):
        return None
    for row in _load():
        if row["enabled"] and pin(_public(row)) == model:
            return row
    raise ValueError("inactive_provider")


def register_model(config: dict[str, object], model: str) -> None:
    row = _find(model)
    if row is None:
        return
    providers = config.setdefault("provider", {})
    if not isinstance(providers, dict):
        raise ValueError("provider")
    provider, model_id = model.split("/", 1)
    providers[provider] = {
        "npm": "@ai-sdk/openai-compatible",
        "name": str(row["name"]).replace("{", "").replace("}", ""),
        "options": {"baseURL": row["url"], "apiKey": "{env:" + KEY_ENV + "}"},
        "models": {model_id: {"name": model_id, "tool_call": True}},
    }
    config["model"] = model


def apply_account_paths(env: dict[str, str], model: str) -> None:
    selected = account_id(model)
    if not selected:
        return
    root = config_dir() / "opencode-v1" / selected
    env["XDG_DATA_HOME"] = str(root / "data")
    env["XDG_CONFIG_HOME"] = str(root / "config")
    env.pop("OPENCODE_DB", None)


def apply_account(env: dict[str, str], model: str) -> None:
    row = _find(model)
    if row is None:
        openrouter.apply_account(env)
    else:
        apply_account_paths(env, model)
        env[KEY_ENV] = _credential(row) or "local"


async def discover(body: dict[str, object]) -> dict[str, object]:
    def resolve() -> tuple[str, str]:
        prior = next((x for x in _load() if x["id"] == body.get("id")), {})
        row = _record(body, prior)
        return str(row["url"]), _credential(row)

    url, key = await asyncio.to_thread(resolve)
    data = await _get(url + "/models", key)
    if url == PRESETS["openrouter"]:
        models = sorted(
            entry["model_name"].removeprefix("openrouter/")
            for entry in openrouter._parse_models(data)
        )
        return {"models": [model for model in models if _valid_model(model)]}
    if not isinstance(data, dict) or not isinstance(data.get("data"), list):
        raise openrouter.Unavailable
    models = sorted(
        {
            m["id"]
            for m in data["data"]
            if isinstance(m, dict)
            and isinstance(m.get("id"), str)
            and _valid_model(m["id"])
            and (not key or key not in m["id"])
        }
    )
    return {"models": models}


class ProviderError(openrouter.Unavailable):
    def __init__(self, code: str, status: int | None = None):
        self.code = code
        self.status = status
        super().__init__(code)


async def _get(url: str, key: str) -> object:
    headers = {"Authorization": "Bearer " + key} if key else {}
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=12)) as client:
            context = await asyncio.to_thread(system_trust_context)
            async with client.get(
                url, headers=headers, ssl=context, allow_redirects=False
            ) as response:
                if response.status != 200:
                    code = {
                        401: "provider_auth_failed",
                        403: "provider_auth_failed",
                        429: "provider_rate_limited",
                    }.get(response.status, "provider_catalog_unavailable")
                    raise ProviderError(code, response.status)
                raw = bytearray()
                async for chunk in response.content.iter_chunked(65536):
                    raw.extend(chunk)
                    if len(raw) > 8 * 1024 * 1024:
                        raise openrouter.Unavailable
                return json.loads(raw)
    except aiohttp.ClientSSLError as exc:
        raise ProviderError("provider_tls_failed") from exc
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        raise ProviderError("provider_connection_failed") from exc
    except (ValueError, RecursionError) as exc:
        raise ProviderError("provider_catalog_unavailable") from exc


def deepseek_amount(data: object) -> dict[str, object]:
    infos = data.get("balance_infos") if isinstance(data, dict) else None
    if not isinstance(infos, list) or not infos or not isinstance(infos[0], dict):
        raise ValueError("balance")
    currency = infos[0].get("currency")
    total = infos[0].get("total_balance")
    if (
        currency not in ("USD", "CNY")
        or not isinstance(total, str)
        or not math.isfinite(float(total))
    ):
        raise ValueError("balance")
    return {"remaining": float(total), "currency": currency}


async def balance(selected: str) -> dict[str, object]:
    rows = [row for row in await asyncio.to_thread(_load) if row["enabled"]]
    if not rows:
        return {}
    row = next((item for item in rows if item["id"] == selected), rows[0])
    provider = str(row["provider"])
    result = {"name": row["name"], "provider": provider}
    if provider not in ("openrouter", "deepseek") or row["url"] != PRESETS[provider]:
        return result
    try:
        key = await asyncio.to_thread(_credential, row)
        if provider == "openrouter":
            result.update(await openrouter.usage(key))
        else:
            result.update(deepseek_amount(await _get(PRESETS[provider] + "/user/balance", key)))
    except (ValueError, openrouter.Unavailable):
        result["unavailable"] = True
    return result
