from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import re
import subprocess
import threading
import time
from collections import deque
from dataclasses import dataclass, field

from kiro_crew import desktop_power
from kiro_crew.atomic_write import atomic_write
from kiro_crew.config.paths import config_dir
from kiro_crew.member_records import MEMBER_RECORDS_LEAF
from kiro_crew.owner_only_files import mkdirs_owner_only
from kiro_crew.secrets import SecretVault

DOCKERFILE = """FROM public.ecr.aws/debian/debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends xvfb xdotool openbox xterm firefox-esr pcmanfm scrot fonts-dejavu-core xfonts-base ca-certificates dbus-x11 x11-utils && rm -rf /var/lib/apt/lists/* && useradd -m -u 10001 desktop
ENV DISPLAY=:99 HOME=/home/desktop
USER desktop
WORKDIR /home/desktop
CMD ["sh","-ec","Xvfb :99 -screen 0 1280x800x24 -nolisten tcp & until xdpyinfo >/dev/null 2>&1; do sleep .1; done; exec dbus-run-session -- sh -c 'firefox-esr about:blank & exec openbox'"]
"""

IMAGE = "kirocrew-desktop:1"


class Invalid(ValueError):
    pass


class Denied(Exception):
    pass


class Unavailable(Exception):
    pass


def identity(bot: str) -> str:
    return "kirocrew-desktop-" + hashlib.sha256(f"{config_dir()}:{bot}".encode()).hexdigest()[:24]


def launch(name: str) -> list[str]:
    return [
        "run",
        "-d",
        "--name",
        name,
        "--label",
        f"kirocrew.desktop={name}",
        "--init",
        "--tmpfs=/tmp:rw,nosuid,nodev,size=256m,mode=1777",
        "--user=10001",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--memory=2g",
        "--cpus=2",
        "--pids-limit=512",
        "--shm-size=512m",
        "--log-opt=max-size=5m",
        "--log-opt=max-file=2",
        IMAGE,
    ]


def command(data: dict) -> list[str]:
    op = data.get("op")
    if set(data) == {"op"} and isinstance(op, str):
        programs = {
            "screen": ["scrot", "-"],
            "terminal": ["xterm"],
            "files": ["pcmanfm", "/home/desktop"],
            "browser": ["firefox-esr", "--new-window", "about:blank"],
            "up": ["xdotool", "click", "4"],
            "down": ["xdotool", "click", "5"],
        }
        if op in programs:
            return programs[op]
    if op in ("click", "double", "right", "move") and set(data) == {"op", "x", "y"}:
        x, y = data["x"], data["y"]
        if type(x) is int and type(y) is int and 0 <= x < 1280 and 0 <= y < 800:
            if op == "move":
                return ["xdotool", "mousemove", str(x), str(y)]
            return [
                "xdotool",
                "mousemove",
                str(x),
                str(y),
                "click",
                "--repeat",
                "2" if op == "double" else "1",
                "3" if op == "right" else "1",
            ]
    if op == "key" and set(data) == {"op", "key"}:
        key = data["key"]
        if isinstance(key, str) and re.fullmatch(
            r"(?:(?:ctrl|alt|shift|super)\+){0,4}[A-Za-z0-9_]{1,24}", key
        ):
            return ["xdotool", "key", "--clearmodifiers", key]
    if op == "type" and set(data) == {"op", "text"}:
        text = data["text"]
        if isinstance(text, str) and 0 < len(text) <= 1024 and "\x00" not in text:
            return [
                "xdotool",
                "type",
                "--clearmodifiers",
                "--delay",
                "2",
                "--file",
                "-",
            ]
    raise Invalid


def docker(context: str, *args: str, build: bool = False, stdin: bytes = b"") -> bytes:
    prefix = ["docker", "--context", context] if context else ["docker"]
    try:
        result = subprocess.run(
            [*prefix, *args],
            input=DOCKERFILE.encode() if build else stdin,
            capture_output=True,
            timeout=600 if build else 25,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise Unavailable from exc
    if result.returncode:
        raise Unavailable
    return result.stdout


def contexts() -> dict[str, str]:
    options = {}
    current = ""
    for line in docker("", "context", "ls", "--format", "{{json .}}").splitlines():
        entry = json.loads(line)
        name = entry["Name"]
        if entry.get("Current") is True:
            current = name
        endpoint = entry.get("DockerEndpoint", "")
        if not re.fullmatch(r"[a-zA-Z0-9][\w.-]{0,80}", name):
            continue
        if endpoint.startswith(("unix://", "npipe://", "ssh://")):
            options[name] = "remote" if endpoint.startswith("ssh://") else "local"
    return dict(sorted(options.items(), key=lambda item: item[0] != current))


def start(context: str, name: str) -> str:
    rows = (
        docker(
            context,
            "ps",
            "-a",
            "--no-trunc",
            "--filter",
            f"name=^/{name}$",
            "--format",
            '{{.ID}} {{.State}} {{.Label "kirocrew.desktop"}}',
        )
        .decode()
        .splitlines()
    )
    if rows:
        fields = rows[0].split()
        if len(fields) != 3 or fields[2] != name:
            raise Denied
        container, state, _ = fields
        if state != "running":
            docker(context, "start", container)
    else:
        if not docker(context, "images", "-q", IMAGE).strip():
            docker(context, "build", "-t", IMAGE, "-", build=True)
        container = docker(context, *launch(name)).decode().strip()
    docker(
        context,
        "exec",
        container,
        "timeout",
        "15",
        "sh",
        "-c",
        "until xdpyinfo >/dev/null 2>&1; do sleep .1; done",
    )
    return container


_DESKTOP_INPUT = """
set -eu
IFS= read -r program
set --
while :; do
    IFS= read -r argument
    [ -n "$argument" ] || break
    set -- "$@" "$argument"
done
case "$program" in
    scrot|xdotool) exec "$program" "$@" ;;
    xterm|pcmanfm|firefox-esr)
        if [ "$program" = firefox-esr ]; then
            for window in $(xdotool search --class '^firefox-esr$'); do
                case "$(xprop -id "$window" WM_WINDOW_ROLE 2>/dev/null)" in
                    *'"browser"')
                        timeout 10 xdotool windowactivate --sync "$window" key --clearmodifiers ctrl+n
                        exit 0
                        ;;
                esac
            done
        fi
        command -v "$program" >/dev/null
        nohup "$program" "$@" </dev/null >/dev/null 2>&1 &
        ;;
    *) exit 64 ;;
esac
"""


def execute(context: str, container: str, data: dict) -> dict:
    header = "\n".join(command(data)) + "\n\n"
    payload = header.encode()
    if data["op"] == "type":
        payload += data["text"].encode()
    output = docker(context, "exec", "-i", container, "sh", "-c", _DESKTOP_INPUT, stdin=payload)
    if data["op"] == "screen":
        if not output.startswith(b"\x89PNG") or len(output) > 5000000:
            raise Unavailable
        return {"image": base64.b64encode(output).decode("ascii")}
    return {"ok": True}


def _signature(bot: str, context: str, container: str) -> str:
    key = SecretVault(config_dir()).derive_subkey("bot-desktop-v1")
    return hmac.digest(key, json.dumps([bot, context, container]).encode(), "sha256").hex()


@dataclass
class Desktop:
    context: str = ""
    container: str = ""
    manual: bool = False
    paused: bool = False
    suspended: bool = False
    viewers: int = 0
    settings: dict | None = None
    timer: threading.Timer | None = None
    events: deque[dict] = field(default_factory=lambda: deque(maxlen=24))
    sequence: int = 0
    active_at: float = 0
    lock: threading.Lock = field(default_factory=threading.Lock)

    def snapshot(self) -> dict:
        with self.lock:
            return {
                "manual": self.manual,
                "paused": self.paused,
                "running": bool(self.container),
                "events": list(self.events),
            }

    def _remember(self, bot: str) -> None:
        root = config_dir() / MEMBER_RECORDS_LEAF
        mkdirs_owner_only(root)
        path = root / (identity(bot) + ".json")
        if not self.container:
            path.unlink(missing_ok=True)
            return
        record = {
            "context": self.context,
            "container": self.container,
            "signature": _signature(bot, self.context, self.container),
        }
        atomic_write(path, json.dumps(record), restrict_to_owner=True, mode=0o600)

    def _recover(self, bot: str, choices: dict[str, str]) -> None:
        path = config_dir() / MEMBER_RECORDS_LEAF / (identity(bot) + ".json")
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return
        if not isinstance(record, dict) or not all(
            isinstance(record.get(key), str) for key in ("context", "container", "signature")
        ):
            raise Denied
        context = record["context"]
        container = record["container"]
        if not hmac.compare_digest(record["signature"], _signature(bot, context, container)):
            raise Denied
        if context in choices:
            self.context = context
            self.container = container
            self.manual = True
            if self.container and self.settings:
                self.suspended = (
                    docker(
                        self.context,
                        "inspect",
                        "--format",
                        "{{.State.Paused}}",
                        self.container,
                    ).strip()
                    == b"true"
                )
                self.active_at = time.monotonic()
                self._schedule()

    def _schedule(self) -> None:
        if self.timer:
            self.timer.cancel()
            self.timer = None
        if self.container and self.settings and self.settings["idle"] and not self.suspended:
            delay = max(15, self.settings["idle"] * 60 - (time.monotonic() - self.active_at))
            self.timer = threading.Timer(delay, self.suspend_if_idle)
            self.timer.daemon = True
            self.timer.start()

    def attach_viewer(self, container: str) -> None:
        with self.lock:
            if not self.container or container != self.container:
                raise Denied
            self.wake()
            self.viewers += 1

    def detach_viewer(self) -> None:
        with self.lock:
            self.viewers -= 1
            self.active_at = time.monotonic()

    def suspend_if_idle(self) -> None:
        with self.lock:
            if self.container and self.settings and self.settings["idle"] and not self.suspended:
                if (
                    not self.viewers
                    and time.monotonic() - self.active_at >= self.settings["idle"] * 60
                ):
                    try:
                        docker(self.context, "pause", self.container)
                        self.suspended = True
                    except Unavailable:
                        logging.getLogger(__name__).warning("desktop_suspend_failed")
                self._schedule()

    def wake(self) -> None:
        if self.suspended:
            docker(self.context, "unpause", self.container)
            self.suspended = False
            self.active_at = time.monotonic()
            self._schedule()

    def _start(self, bot: str, context: str) -> None:
        self.container = start(context, identity(bot))
        self.context = context
        self.manual = True
        self._remember(bot)
        if self.settings and self.settings["context"] == context:
            memory = self.settings["memory"]
            docker(
                context,
                "update",
                f"--cpus={self.settings['cpus']}",
                f"--memory={memory}g",
                f"--memory-swap={memory * 2}g",
                self.container,
            )
        self.manual = False
        self.active_at = time.monotonic()
        self._schedule()

    def handle(self, bot: str, data: dict, owner: bool) -> dict:
        with self.lock:
            op = data.get("op")
            if op == "configure":
                if not owner:
                    raise Denied
                choices = contexts()
                settings = {k: v for k, v in data.items() if k != "op"}
                if not desktop_power.validate(settings) or settings["context"] not in choices:
                    raise Invalid
                if (
                    self.container
                    or (config_dir() / MEMBER_RECORDS_LEAF / (identity(bot) + ".json")).exists()
                ):
                    raise Denied
                desktop_power.save(config_dir(), identity(bot), settings)
                self.settings = settings
                self.context = settings["context"]
                return {
                    "settings": settings,
                    "running": False,
                    "manual": False,
                    "context": self.context,
                    "contexts": choices,
                }
            if op in ("pause", "resume", "take", "release"):
                if not owner or not self.container:
                    raise Denied
                if (
                    set(data) != {"op"}
                    or (op == "resume" and not self.paused)
                    or (op == "release" and not self.manual)
                    or (op == "pause" and self.manual)
                ):
                    raise Invalid
                self.wake()
                self.manual = op == "take"
                self.paused = op == "pause"
                self.active_at = time.monotonic()
                return {
                    "context": self.context,
                    "contexts": {},
                    "manual": self.manual,
                    "paused": self.paused,
                    "running": True,
                }
            if op in ("status", "start", "stop"):
                if not owner:
                    raise Denied
                if set(data) != ({"op", "context"} if op == "start" else {"op"}):
                    raise Invalid
                choices = contexts()
                if not self.container:
                    self.settings = desktop_power.read(config_dir(), identity(bot))
                    if self.settings:
                        self.context = self.settings["context"]
                    self._recover(bot, choices)
                if op == "status":
                    self.wake()
                if op == "start":
                    context = data["context"]
                    if self.container or not isinstance(context, str) or context not in choices:
                        raise Invalid
                    if self.settings and self.settings["context"] != context:
                        raise Invalid
                    self._start(bot, context)
                elif op == "stop" and self.container:
                    self.wake()
                    if self.settings and self.settings["auto"]:
                        self.settings = {**self.settings, "auto": False}
                        desktop_power.save(config_dir(), identity(bot), self.settings)
                    docker(self.context, "stop", self.container)
                    self.container = ""
                    self._remember(bot)
                    self.manual = False
                    self.paused = False
                    self.events.clear()
                    self.sequence += 1
                    self._schedule()
                return {
                    "settings": self.settings,
                    "contexts": choices,
                    "context": self.context,
                    "manual": self.manual,
                    "paused": self.paused,
                    "running": bool(self.container),
                }
            if not owner and not self.container:
                self.settings = desktop_power.read(config_dir(), identity(bot))
                if self.settings and self.settings["auto"]:
                    command(data)
                    choices = contexts()
                    self._recover(bot, choices)
                    if not self.container and self.settings["context"] in choices:
                        self._start(bot, self.settings["context"])
            if (
                not self.container
                or ((self.manual or self.paused) and not owner)
                or (owner and not self.manual and op != "screen")
            ):
                raise Denied
            command(data)
            self.wake()
            result = execute(self.context, self.container, data)
            if not owner or op != "screen":
                self.active_at = time.monotonic()
                self.sequence += 1
                event = {
                    "op": op,
                    "id": self.sequence,
                    "at": int(time.time() * 1000),
                    "manual": owner,
                }
                if "x" in data:
                    event.update(x=data["x"], y=data["y"])
                self.events.append(event)
            return result
