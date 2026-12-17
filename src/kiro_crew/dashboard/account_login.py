"""Drive the provider's CLI login while it owns the OAuth exchange and storage."""

from __future__ import annotations

import asyncio
import os
import re
import secrets
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from aiohttp import web

from kiro_crew import platform_compat
from kiro_crew.agent_sdk.backends import ACP_BACKEND_CLAUDE, ACP_BACKEND_CODEX
from kiro_crew.dashboard.account_profiles import (
    PROFILES,
    _read,
    _root,
    _signed_in,
    overridden,
    profile_env,
    profiles,
)
from kiro_crew.owner_only_files import mkdirs_owner_only

_LOGIN_ARGS = {
    ACP_BACKEND_CODEX: ("login", "--device-auth"),
    ACP_BACKEND_CLAUDE: ("auth", "login"),
}
_TIMEOUT = 600
_ANSI = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
_DEVICE = re.compile(r"(?<![A-Z0-9-])([A-Z0-9]{4}-[A-Z0-9]{4,6})(?=\s)")
_CLAUDE_HOSTS = {"claude.ai", "claude.com", "anthropic.com"}


def challenge(backend: str, output: str) -> tuple[str, str] | None:
    """Only expose a complete provider link and, for Codex, its short user code."""
    text = _ANSI.sub("", output)
    for match in re.finditer(r"https://[^\s\x00-\x1f]+(?=\s)", text):
        url = match.group()
        if not url.isascii() or "\\" in url or len(url) > 8192:
            continue
        try:
            parsed = urlsplit(url)
        except ValueError:
            continue
        host = parsed.netloc.lower()
        if not re.fullmatch(r"[a-z0-9.-]+", host):
            continue
        if backend == ACP_BACKEND_CODEX and host == "auth.openai.com":
            if parsed.path.rstrip("/") not in ("/codex/device", "/device"):
                continue
            code = _DEVICE.search(text, match.end())
            if code:
                return url, code[1]
        if (
            backend == ACP_BACKEND_CLAUDE
            and any(host == domain or host.endswith("." + domain) for domain in _CLAUDE_HOSTS)
            and parsed.path.rstrip("/").endswith("/authorize")
        ):
            return url, ""
    return None


def _launch(backend: str, uid: str) -> tuple[str, Path]:
    variable, default, _ = PROFILES[backend]
    if overridden(backend):
        raise ValueError("override")
    if uid == "primary":
        path = Path(os.environ.get(variable) or Path.home() / default)
        if not path.is_absolute() or path.is_symlink():
            raise ValueError("profile")
        mkdirs_owner_only(path)
    else:
        root = _root(backend)
        if not any(r["id"] == uid and not r["enabled"] for r in _read(root)):
            raise ValueError("profile")
        path = root / uid
    if path.is_symlink() or not path.is_dir():
        raise ValueError("profile")
    executable = shutil.which(backend)
    if not executable or not os.path.isabs(executable):
        raise ValueError("missing_cli")
    return executable, path


@dataclass
class Login:
    backend: str
    uid: str
    token: str = field(default_factory=lambda: secrets.token_hex(16), repr=False)
    state: str = "starting"
    url: str = field(default="", repr=False)
    device: str = field(default="", repr=False)
    process: asyncio.subprocess.Process | None = field(default=None, repr=False)
    task: asyncio.Task[None] | None = field(default=None, repr=False)

    def snapshot(self) -> dict[str, str]:
        data = {"loginId": self.token, "state": self.state}
        if self.state == "waiting":
            data.update(url=self.url, deviceCode=self.device)
        return data

    async def run(self, executable: str, path: Path) -> None:
        try:
            async with asyncio.timeout(_TIMEOUT):
                self.process = proc = await asyncio.create_subprocess_exec(
                    executable,
                    *_LOGIN_ARGS[self.backend],
                    cwd=path,
                    env=profile_env(self.backend, path) | {"BROWSER": "none"},
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.STDOUT,
                    start_new_session=platform_compat.IS_POSIX,
                )
                assert proc.stdout is not None
                output = b""
                while chunk := await proc.stdout.read(4096):
                    if self.state == "starting":
                        output = (output + chunk)[-16384:]
                        found = challenge(self.backend, output.decode(errors="replace"))
                        if found:
                            self.url, self.device = found
                            self.state = "waiting"
                            output = b""
                if await proc.wait() != 0:
                    self.state = "failed"
                    return
            self.state = "verifying"
            if self.uid == "primary":
                if not await asyncio.to_thread(_signed_in, self.backend, path):
                    raise ValueError("login")
            else:
                await asyncio.to_thread(
                    profiles, self.backend, {"action": "enable", "id": self.uid}
                )
            self.state = "connected"
        except TimeoutError:
            self.state = "expired"
        except asyncio.CancelledError:
            self.state = "cancelled"
            raise
        except (ValueError, OSError, RuntimeError):
            self.state = "failed"
        finally:
            self.url = self.device = ""
            if self.process is not None and self.process.returncode is None:
                await platform_compat.kill_and_reap(self.process)
            self.process = None

    async def submit(self, code: Any) -> None:
        proc = self.process
        if (
            self.state != "waiting"
            or self.backend != ACP_BACKEND_CLAUDE
            or not proc
            or not proc.stdin
            or proc.returncode is not None
            or not isinstance(code, str)
            or not re.fullmatch(r"[!-~]{1,2048}", code)
        ):
            raise ValueError("code")
        self.state = "submitted"
        self.url = ""
        proc.stdin.write(code.encode("ascii") + b"\n")
        await proc.stdin.drain()

    async def cancel(self) -> None:
        if self.task and not self.task.done():
            if self.state != "verifying":
                self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
            if self.state == "starting":
                self.state = "cancelled"


class Logins:
    """One sign-in per provider per gateway. A second tab cannot take it over."""

    def __init__(self) -> None:
        self.live: dict[str, Login] = {}
        self.lock = asyncio.Lock()

    async def handle(self, backend: str, body: dict[str, Any]) -> dict[str, str]:
        action, uid = body.get("action"), body.get("id")
        if backend not in PROFILES or not isinstance(uid, str):
            raise ValueError("profile")
        async with self.lock:
            login = self.live.get(backend)
            if action == "start":
                if login and login.task and not login.task.done():
                    raise ValueError("login_busy")
                executable, path = await asyncio.to_thread(_launch, backend, uid)
                self.live[backend] = login = Login(backend, uid)
                login.task = asyncio.create_task(login.run(executable, path))
            elif not login or login.uid != uid or login.token != body.get("loginId"):
                raise ValueError("expired")
            elif action == "submit":
                await login.submit(body.get("code"))
            elif action == "cancel":
                await login.cancel()
            elif action != "status":
                raise ValueError("action")
            return login.snapshot()

    async def close(self, app: web.Application) -> None:
        await asyncio.gather(*(login.cancel() for login in self.live.values()))
        self.live.clear()


LOGINS = web.AppKey("provider_logins", Logins)
