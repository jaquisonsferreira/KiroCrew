from __future__ import annotations

import os
import shlex
import shutil
import subprocess
import sys
from pathlib import Path
from typing import TYPE_CHECKING

from kiro_crew.acp_backends import ACP_BACKEND_KAS, STORED_BACKEND_KIRO

if TYPE_CHECKING:
    from kiro_crew.dashboard.account_limits import Window

KIRO_ACCOUNTS = frozenset({STORED_BACKEND_KIRO, ACP_BACKEND_KAS})


def primary_path(backend: str) -> Path:
    from kiro_crew.dashboard.account_profiles import config_dir

    return config_dir() if backend == ACP_BACKEND_KAS else Path.home()


def login_command(backend: str, path: Path) -> str:
    if backend == ACP_BACKEND_KAS:
        return f"env KIROCREW_HOME={shlex.quote(str(path))} kirocrew kas login"
    return f"env -u KIRO_API_KEY -u XDG_DATA_HOME HOME={shlex.quote(str(path))} kiro-cli login"


def profile_environment(backend: str, path: Path) -> dict[str, str]:
    if backend == ACP_BACKEND_KAS:
        return {"KIROCREW_KAS_PROFILE": path.name}
    return {
        "HOME": str(path),
        "XDG_DATA_HOME": str(path / ".local/share"),
        "KIRO_HOME": os.environ.get("KIRO_HOME") or str(Path.home() / ".kiro"),
        "KIROCREW_CLI_PROFILE": path.name,
    }


def signed_in(backend: str, path: Path) -> bool | None:
    if backend == ACP_BACKEND_KAS:
        from kiro_crew.auth.store import TokenStore, TokenStoreError

        try:
            from kiro_crew.auth.login.endpoints import idc_profile
            from kiro_crew.auth.whoami import recorded_start_url

            token = TokenStore(path).resolve()
            return bool(token and token.is_usable() and not idc_profile(recorded_start_url(token)))
        except TokenStoreError:
            return None
    cli = shutil.which("kiro-cli")
    if not cli or not os.path.isabs(cli):
        return None
    env = os.environ.copy()
    env.pop("KIRO_API_KEY", None)
    if path != Path.home():
        env.update(profile_environment(backend, path))
    try:
        result = subprocess.run(
            [cli, "whoami"],
            env=env,
            cwd=path,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
            timeout=10,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.returncode == 0


def cli_database(home: Path) -> Path:
    base = home / ("Library/Application Support" if sys.platform == "darwin" else ".local/share")
    return base / "kiro-cli/data.sqlite3"


def execution_path(backend: str, uid: str) -> Path:
    from kiro_crew.dashboard.account_profiles import native_order

    for path in native_order(backend):
        if path and Path(path).name == uid:
            if backend == ACP_BACKEND_KAS and not signed_in(backend, Path(path)):
                raise ValueError("login")
            return Path(path)
    raise ValueError("inactive_account")


def credits(usage: dict | None) -> list[Window]:
    from datetime import datetime, timezone

    from kiro_crew.dashboard.account_limits import _number

    if not usage:
        return []
    plan = _number(usage.get("credits_plan"))
    used = _number(usage.get("credits_used"))
    if not plan or used is None:
        return []
    for bonus in usage.get("bonus_credits", []):
        plan += _number(bonus.get("total")) or 0
        used += _number(bonus.get("used")) or 0
    reset = usage.get("resets")
    when = datetime.fromisoformat(reset).replace(tzinfo=timezone.utc).timestamp() if reset else None
    return [{"usedPercent": min(100, 100 * used / plan), "minutes": 0, "resetsAt": when}]


async def usage_windows(backend: str, path: Path) -> list[Window]:
    import asyncio
    import logging
    from datetime import datetime, timezone

    from kiro_crew.auth.provider import KasAuthProvider
    from kiro_crew.auth.store import TokenStore
    from kiro_crew.dashboard.handlers import kiro_usage_api as usage

    try:
        if path == primary_path(backend):
            from kiro_crew.acp_backends import kiro_cli_pick_backend
            from kiro_crew.auth.bridge import vault_holds_identity

            if (
                backend == ACP_BACKEND_KAS
                or await asyncio.to_thread(kiro_cli_pick_backend) == ACP_BACKEND_KAS
            ):
                if await asyncio.to_thread(vault_holds_identity):
                    backend, path = ACP_BACKEND_KAS, primary_path(ACP_BACKEND_KAS)
                elif backend == ACP_BACKEND_KAS:
                    return []
        if backend == ACP_BACKEND_KAS:
            provider = KasAuthProvider(TokenStore(path), allow_env_api_key=False)
            token = await provider.current()
            access, arn = token.access_token, token.profile_arn
            kind = usage.TOKEN_TYPE_EXTERNAL_IDP if token.auth_method == "external_idp" else ""
        else:
            stored = await asyncio.to_thread(
                usage._token_from_sqlite, cli_database(path), datetime.now(timezone.utc)
            )
            if not stored:
                return []
            access, arn, kind = stored.token, None, stored.token_type
        result = await asyncio.to_thread(
            usage.fetch_usage_limits_with_credential, access, arn, token_type=kind
        )
        return credits(result.usage)
    except Exception as exc:
        logging.getLogger(__name__).warning(
            "Kiro account usage unavailable",
            extra={"backend": backend, "reason": type(exc).__name__},
        )
        return []
