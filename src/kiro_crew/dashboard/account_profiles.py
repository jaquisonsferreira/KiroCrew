"""Owner-managed backup CLI profiles. Never read or return credential contents."""

from __future__ import annotations

import json
import logging
import os
import re
import shlex
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Any

from kiro_crew.agent_sdk.backends import ACP_BACKEND_CLAUDE, ACP_BACKEND_CODEX
from kiro_crew.atomic_write import atomic_write
from kiro_crew.config.paths import config_dir
from kiro_crew.dashboard import kiro_accounts
from kiro_crew.owner_only_files import mkdirs_owner_only
from kiro_crew.platform_lock_compat import file_lock, open_lock_file

if TYPE_CHECKING:
    from kiro_crew.config.loader import KiroCrewConfig


PROFILES = {
    ACP_BACKEND_CLAUDE: (
        "CLAUDE_CONFIG_DIR",
        ".claude",
        ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"),
    ),
    ACP_BACKEND_CODEX: ("CODEX_HOME", ".codex", ("CODEX_API_KEY", "OPENAI_API_KEY")),
}
ACCOUNT_BACKENDS = frozenset(PROFILES) | kiro_accounts.KIRO_ACCOUNTS
_MAX_PROFILES = 12


def _root(backend: str) -> Path:
    if not isinstance(backend, str) or backend not in ACCOUNT_BACKENDS:
        raise ValueError("backend")
    root = config_dir() / "account-profiles" / backend
    if backend == "kas":
        root = config_dir() / "kas" / "accounts"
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
            or not isinstance(row.get("beforePrimary", False), bool)
        ):
            raise ValueError("index")
    return rows


def order(rows: list[dict[str, Any]]) -> list[str]:
    return (
        [r["id"] for r in rows if r.get("beforePrimary")]
        + ["primary"]
        + [r["id"] for r in rows if not r.get("beforePrimary")]
    )


def _move(rows: list[dict[str, Any]], action: str, uid: object) -> None:
    ids = order(rows)
    if not isinstance(uid, str) or uid not in ids:
        raise ValueError("id")
    if (
        action == "first"
        and uid != "primary"
        and not any(row["id"] == uid and row["enabled"] for row in rows)
    ):
        raise ValueError("disabled")
    index = ids.index(uid)
    target = 0 if action == "first" else index + (1 if action == "down" else -1)
    if not 0 <= target < len(ids):
        raise ValueError("order")
    ids.insert(target, ids.pop(index))
    rows.sort(key=lambda row: ids.index(row["id"]))
    for row in rows:
        row["beforePrimary"] = ids.index(row["id"]) < ids.index("primary")


def enabled_labels(backend: str) -> dict[str, str]:
    return {row["id"]: row["label"] for row in _read(_root(backend)) if row["enabled"]}


def ordered_paths(backend: str) -> list[str]:
    root = _root(backend)
    rows = _read(root)
    paths = {
        row["id"]: str(root / row["id"])
        for row in rows
        if row["enabled"] and not (root / row["id"]).is_symlink()
    }
    paths["primary"] = ""
    return [paths[key] for key in order(rows) if key in paths]


def overridden(backend: str) -> bool:
    if backend in kiro_accounts.KIRO_ACCOUNTS:
        if os.name == "nt":
            return True
        if backend == "kiro":
            from kiro_crew.acp.kas_route import kiro_cli_api_key_set

            return kiro_cli_api_key_set(os.environ)
        from kiro_crew import workload_identity
        from kiro_crew.agent_sdk import kas_machine

        return workload_identity.active() or kas_machine.configured_machine_auth() is not None
    return any(os.environ.get(key) for key in PROFILES[backend][2])


def native_order(backend: str) -> list[str]:
    if backend in kiro_accounts.KIRO_ACCOUNTS:
        if not (_root(backend) / "profiles.json").is_file() or overridden(backend):
            return [""]
        return [p for p in ordered_paths(backend) if not p or Path(p).is_dir()]
    variable, default, _ = PROFILES[backend]
    if overridden(backend):
        return [""]
    primary = Path(os.environ.get(variable) or Path.home() / default).resolve()
    seen = {primary}
    result = []
    external = [
        path
        for path in os.environ.get(f"KIROCREW_{backend.upper()}_BACKUPS", "").split(os.pathsep)
        if path
    ]
    try:
        configured = ordered_paths(backend)
    except (OSError, ValueError) as exc:
        logging.getLogger(__name__).warning(
            "Account list unavailable", extra={"backend": backend, "reason": type(exc).__name__}
        )
        configured = [""]
    if configured[0]:
        configured.extend(external)
    else:
        configured[1:1] = external
    for item in configured:
        if not item:
            result.append("")
            continue
        path = Path(item)
        if not path.is_absolute() or not path.is_dir():
            continue
        path = path.resolve()
        if path not in seen:
            result.append(str(path))
            seen.add(path)
    return result


def profile_backend(key: str, cfg: KiroCrewConfig, override: str | None) -> str:
    from kiro_crew.crewmate_harness import crewmate_backend_pin
    from kiro_crew.members import select_provider_backend

    return select_provider_backend(
        key,
        cfg.agent.member_acp_backend,
        cfg.agent.acp_backend,
        backend_override=override,
        crew_backend=crewmate_backend_pin(cfg, key) if override is None else None,
        required_pick=None,
    )


def _command(backend: str, path: Path) -> str:
    if backend in kiro_accounts.KIRO_ACCOUNTS:
        return kiro_accounts.login_command(backend, path)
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
    if backend in kiro_accounts.KIRO_ACCOUNTS:
        return kiro_accounts.signed_in(backend, path)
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
    primary = primary_path(backend)
    return {
        "accounts": accounts,
        "order": order(rows),
        "primaryConnected": _signed_in(backend, primary),
        "overridden": overridden(backend),
        "limit": _MAX_PROFILES,
    }


def profiles(backend: str, update: dict[str, Any] | None = None) -> dict[str, Any]:
    root = _root(backend)
    if update is None:
        return _view(backend, root, _read(root))
    mkdirs_owner_only(root)
    action = update.get("action")
    with open_lock_file(root / "profiles.lock") as fd, file_lock(fd, required=True):
        rows = _read(root)
        if action in ("up", "down", "first"):
            _move(rows, action, update.get("id"))
        elif action == "add":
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
            else:
                raise ValueError("action")
        atomic_write(root / "profiles.json", json.dumps(rows), mode=0o600)
    return _view(backend, root, rows)


def primary_path(backend: str) -> Path:
    if backend in kiro_accounts.KIRO_ACCOUNTS:
        return kiro_accounts.primary_path(backend)
    variable, default, _ = PROFILES[backend]
    return Path(os.environ.get(variable) or Path.home() / default)
