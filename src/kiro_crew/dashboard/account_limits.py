import asyncio
import json
import logging
import math
import os
import shutil
import time
from datetime import datetime
from pathlib import Path
from typing import TypedDict

from aiohttp import web

from kiro_crew.dashboard import account_profiles

logger = logging.getLogger(__name__)


class Window(TypedDict):
    usedPercent: float
    minutes: int
    resetsAt: float | None


class Account(TypedDict):
    primary: bool
    selected: bool
    label: str | None
    windows: list[Window]


def _number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not 0 <= value < 10**12 or not math.isfinite(value):
        return None
    return value


def windows(backend: str, result: dict[str, object]) -> list[Window]:
    codex = backend == "codex"
    limits = result.get("rateLimits" if codex else "rate_limits")
    if not isinstance(limits, dict):
        return []
    readings: list[Window] = []
    for key, duration in (
        ("primary" if codex else "five_hour", 300),
        ("secondary" if codex else "seven_day", 10080),
    ):
        window = limits.get(key)
        if not isinstance(window, dict):
            continue
        used = _number(window.get("usedPercent" if codex else "utilization"))
        if used is None:
            continue
        minutes = _number(window.get("windowDurationMins")) or duration
        reset = window.get("resetsAt" if codex else "resets_at")
        if isinstance(reset, str):
            try:
                reset = datetime.fromisoformat(reset).timestamp()
            except (ValueError, OSError, OverflowError):
                continue
        if reset is not None and _number(reset) is None:
            continue
        readings.append({"usedPercent": used, "minutes": int(minutes), "resetsAt": _number(reset)})
    return readings


async def _read_usage(process: asyncio.subprocess.Process, backend: str) -> dict[str, object]:
    reader, writer = process.stdout, process.stdin
    if reader is None or writer is None:
        raise RuntimeError("Missing provider pipes")

    async def send(message: dict[str, object]) -> None:
        writer.write((json.dumps(message) + "\n").encode())
        await writer.drain()

    async def request(index: int, method: str, params: dict[str, object]) -> dict[str, object]:
        if backend == "codex":
            await send({"id": index, "method": method, "params": params})
        else:
            await send(
                {
                    "type": "control_request",
                    "request_id": str(index),
                    "request": {"subtype": method, **params},
                }
            )
        while line := await reader.readline():
            event = json.loads(line)
            if not isinstance(event, dict):
                continue
            if backend == "codex" and event.get("id") == index:
                result = event.get("result")
            elif backend == "claude" and event.get("type") == "control_response":
                reply = event.get("response")
                if not isinstance(reply, dict) or reply.get("request_id") != str(index):
                    continue
                result = reply.get("response")
            else:
                continue
            if not isinstance(result, dict):
                raise ValueError("Provider declined usage request")
            return result
        raise EOFError("Provider closed usage stream")

    if backend == "codex":
        await request(
            1,
            "initialize",
            {"clientInfo": {"name": "kirocrew", "title": "Kiro Crew", "version": "1"}},
        )
        await send({"method": "initialized", "params": {}})
        return await request(2, "account/rateLimits/read", {})
    await request(1, "initialize", {})
    return await request(2, "get_usage", {"skip_behaviors": True})


async def probe(backend: str, path: Path) -> list[Window]:
    from kiro_crew.dashboard import kiro_accounts

    if backend in kiro_accounts.KIRO_ACCOUNTS:
        return await kiro_accounts.usage_windows(backend, path)
    if not await asyncio.to_thread(account_profiles._signed_in, backend, path):
        return []
    executable = await asyncio.to_thread(shutil.which, backend)
    if not executable or not os.path.isabs(executable):
        return []
    args = (
        ["app-server", "--listen", "stdio://"]
        if backend == "codex"
        else [
            "--print",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--tools",
            "",
            "--setting-sources",
            "",
            "--disable-slash-commands",
        ]
    )
    try:
        process = await asyncio.create_subprocess_exec(
            executable,
            *args,
            cwd=path,
            env=account_profiles.profile_env(backend, path),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            limit=1024 * 1024,
        )
        try:
            async with asyncio.timeout(12):
                return windows(backend, await _read_usage(process, backend))
        finally:
            if process.stdin:
                process.stdin.close()
            try:
                await asyncio.wait_for(process.wait(), 1)
            except TimeoutError:
                if process.returncode is None:
                    process.kill()
                await process.wait()
    except (OSError, TimeoutError, ValueError, EOFError, RecursionError) as exc:
        logger.warning(
            "Account usage unavailable", extra={"backend": backend, "reason": type(exc).__name__}
        )
        return []


def _profiles(backend: str) -> list[tuple[Path, str | None]]:
    if account_profiles.overridden(backend):
        return []
    primary = account_profiles.primary_path(backend)
    if backend not in account_profiles.PROFILES and len(account_profiles.native_order(backend)) < 2:
        return []
    root = account_profiles._root(backend)
    labels = {
        str((root / r["id"]).resolve()): r["label"]
        for r in account_profiles._read(root)
        if r["enabled"]
    }
    return [
        (Path(p), labels.get(p)) if p else (primary, None)
        for p in account_profiles.native_order(backend)
    ]


class AccountLimits:
    def __init__(self) -> None:
        self._locks = {name: asyncio.Lock() for name in account_profiles.ACCOUNT_BACKENDS}
        self._workers = asyncio.Semaphore(2)
        self._cache: dict[tuple[str, Path], tuple[float, list[Window]]] = {}

    def invalidate(self, backend: str) -> None:
        self._cache = {k: v for k, v in self._cache.items() if k[0] != backend}

    async def read(self, backend: str, selected: str | None, refresh: bool) -> list[Account]:
        async with self._locks[backend]:
            profiles = await asyncio.to_thread(_profiles, backend)
            cache = self._cache

            async def measure(path: Path, label: str | None, primary: bool) -> Account:
                key = backend, path
                saved = cache.get(key)
                if saved and time.monotonic() - saved[0] < (30 if refresh else 240):
                    reading = saved[1]
                else:
                    async with self._workers:
                        reading = await probe(backend, path)
                    cache[key] = (time.monotonic(), reading)
                return {
                    "primary": primary,
                    "selected": (
                        primary
                        if selected is None
                        else (label is None if not selected else str(path) == selected)
                    ),
                    "label": label,
                    "windows": reading,
                }

            return await asyncio.gather(
                *(measure(p, label, n == 0) for n, (p, label) in enumerate(profiles))
            )


ACCOUNT_LIMITS = web.AppKey("account_limits", AccountLimits)
