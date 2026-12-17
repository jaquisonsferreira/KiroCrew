from __future__ import annotations

import hmac
import json
from pathlib import Path

from kiro_crew.atomic_write import atomic_write
from kiro_crew.member_records import MEMBER_RECORDS_LEAF
from kiro_crew.owner_only_files import mkdirs_owner_only
from kiro_crew.secrets import SecretVault


def validate(settings: object) -> bool:
    return (
        isinstance(settings, dict)
        and set(settings) == {"auto", "idle", "context", "cpus", "memory"}
        and isinstance(settings["context"], str)
        and type(settings["auto"]) is bool
        and all(type(settings[k]) is int for k in ("idle", "cpus", "memory"))
        and settings["idle"] in (0, 15, 30, 60, 120)
        and settings["memory"] in (1, 2, 4, 8)
        and settings["cpus"] in (1, 2, 4)
    )


def signature(root: Path, identity: str, settings: dict) -> str:
    key = SecretVault(root).derive_subkey("desktop-power-v1")
    return hmac.digest(
        key, json.dumps([identity, settings], sort_keys=True).encode(), "sha256"
    ).hex()


def save(root: Path, identity: str, settings: dict) -> None:
    folder = root / MEMBER_RECORDS_LEAF
    mkdirs_owner_only(folder)
    record = {"settings": settings, "signature": signature(root, identity, settings)}
    atomic_write(
        folder / (identity + "-power.json"),
        json.dumps(record),
        restrict_to_owner=True,
        mode=0o600,
    )


def read(root: Path, identity: str) -> dict | None:
    try:
        record = json.loads(
            (root / MEMBER_RECORDS_LEAF / (identity + "-power.json")).read_text(encoding="utf8")
        )
    except FileNotFoundError:
        return None
    if (
        not isinstance(record, dict)
        or not validate(record.get("settings"))
        or not isinstance(record.get("signature"), str)
        or not hmac.compare_digest(
            record["signature"], signature(root, identity, record["settings"])
        )
    ):
        raise ValueError("invalid_desktop_settings")
    return record["settings"]
