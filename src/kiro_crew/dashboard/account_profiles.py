"""Owner-managed backup CLI profiles. Never read or return credential contents."""

from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any

from kiro_crew.agent_sdk.backends import ACP_BACKEND_CLAUDE, ACP_BACKEND_CODEX
from kiro_crew.atomic_write import atomic_write
from kiro_crew.config.paths import config_dir
from kiro_crew.platform_lock_compat import file_lock, open_lock_file

PROFILES = {
    ACP_BACKEND_CLAUDE: (
        "CLAUDE_CONFIG_DIR",
        ".claude",
        ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"),
    ),
    ACP_BACKEND_CODEX: ("CODEX_HOME", ".codex", ("CODEX_API_KEY", "OPENAI_API_KEY")),
}
_MAX_PROFILES = 12


def _root(backend: str) -> Path:
    if not isinstance(backend, str) or backend not in PROFILES:
        raise ValueError("backend")
    root = config_dir() / "account-profiles" / backend
    if root.is_symlink() or root.parent.is_symlink():
        raise ValueError("profile")
    return root


def _read(root: Path) -> list[dict[str, Any]]:
    index = root / "profiles.json"
    if index.is_symlink():
        raise ValueError("index")
    try:
        rows = json.loads(index.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    if not isinstance(rows, list) or len(rows) > _MAX_PROFILES:
        raise ValueError("index")
    for row in rows:
        if (
            not isinstance(row, dict)
            or not isinstance(row.get("id"), str)
            or not re.fullmatch("[a-f0-9]{32}", row["id"])
            or not isinstance(row.get("label"), str)
            or not isinstance(row.get("enabled"), bool)
        ):
            raise ValueError("index")
    return rows


def enabled_paths(backend: str) -> list[str]:
    root = _root(backend)
    return [
        str(root / row["id"])
        for row in _read(root)
        if row["enabled"] and not (root / row["id"]).is_symlink()
    ]


def overridden(backend: str) -> bool:
    return any(os.environ.get(key) for key in PROFILES[backend][2])


def _command(backend: str, path: Path) -> str:
    variable = PROFILES[backend][0]
    login = "codex login" if backend == ACP_BACKEND_CODEX else "claude auth login"
    if os.name == "nt":
        quoted = str(path).replace("'", "''")
        # A PowerShell child scope, restoring the shell even after a failed login.
        return (
            f"& {{ $previous = $env:{variable}; try {{ $env:{variable} = '{quoted}'; "
            f"{login} }} finally {{ $env:{variable} = $previous }} }}"
        )
    return f"env {variable}={shlex.quote(str(path))} {login}"


def profile_env(backend: str, path: Path) -> dict[str, str]:
    variable, default, _ = PROFILES[backend]
    env = os.environ.copy()
    if backend == ACP_BACKEND_CLAUDE and not env.get(variable) and path == Path.home() / default:
        env.pop(variable, None)
    else:
        env[variable] = str(path)
    return env


def _signed_in(backend: str, path: Path) -> bool | None:
    if path.is_symlink() or overridden(backend):
        return None
    if not path.is_dir():
        return False
    executable = shutil.which(backend)
    if not executable or not os.path.isabs(executable):
        return None
    args = ["login", "status"] if backend == ACP_BACKEND_CODEX else ["auth", "status"]
    try:
        result = subprocess.run(
            [executable, *args],
            cwd=path,
            env=profile_env(backend, path),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.returncode == 0 if result.returncode in (0, 1) else None


def _view(backend: str, root: Path, rows: list[dict[str, Any]]) -> dict[str, Any]:
    accounts = []
    for row in rows:
        path = root / row["id"]
        enabled = row["enabled"] and path.is_dir() and not path.is_symlink()
        accounts.append(
            {
                "id": row["id"],
                "label": row["label"],
                "enabled": enabled,
                "command": None if enabled else _command(backend, path),
            }
        )
    variable, default, _ = PROFILES[backend]
    primary = Path(os.environ.get(variable) or Path.home() / default)
    return {
        "accounts": accounts,
        "primaryConnected": _signed_in(backend, primary),
        "overridden": overridden(backend),
        "limit": _MAX_PROFILES,
    }


def profiles(backend: str, update: dict[str, Any] | None = None) -> dict[str, Any]:
    root = _root(backend)
    if update is None:
        return _view(backend, root, _read(root))
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    action = update.get("action")
    with open_lock_file(root / "profiles.lock") as fd, file_lock(fd, required=True):
        rows = _read(root)
        if action == "add":
            label = update.get("label")
            if (
                not isinstance(label, str)
                or not 1 <= len(label.strip()) <= 48
                or not label.isprintable()
                or len(rows) >= _MAX_PROFILES
                or any(r["label"].casefold() == label.strip().casefold() for r in rows)
            ):
                raise ValueError("label")
            uid = uuid.uuid4().hex
            (root / uid).mkdir(mode=0o700)
            rows.append({"id": uid, "label": label.strip(), "enabled": False})
        else:
            row = next((r for r in rows if r["id"] == update.get("id")), None)
            if row is None:
                raise ValueError("id")
            if action == "enable":
                if not _signed_in(backend, root / row["id"]):
                    raise ValueError("login")
                row["enabled"] = True
            elif action == "pause":
                row["enabled"] = False
            elif action == "remove":
                # Unlink only. The CLI owns these files, including its login.
                rows.remove(row)
            elif action == "up" and (position := rows.index(row)) > 0:
                rows[position - 1], rows[position] = row, rows[position - 1]
            else:
                raise ValueError("action")
        atomic_write(root / "profiles.json", json.dumps(rows), mode=0o600)
    return _view(backend, root, rows)
