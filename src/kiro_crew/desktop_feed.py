from __future__ import annotations

import asyncio
import base64
import re
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from kiro_crew.bot_desktop import Desktop, Unavailable

_CAPTURE = """
while read -r request; do
  id=$(xdotool getactivewindow 2>/dev/null)
  app=other
  case "$(xprop -id "$id" WM_CLASS 2>/dev/null)" in
    *Firefox*|*firefox*) app=browser ;;
    *XTerm*|*xterm*) app=terminal ;;
    *Pcmanfm*|*pcmanfm*) app=files ;;
  esac
  { xwininfo -id "$id" 2>/dev/null; xprop -id "$id" _NET_FRAME_EXTENTS 2>/dev/null; } |
    awk -v app="$app" '/Absolute upper-left X:/ {x=$NF} /Absolute upper-left Y:/ {y=$NF} /Width:/ {w=$NF} /Height:/ {h=$NF} /^_NET_FRAME_EXTENTS.* = / {gsub(/,/,""); l=$3;r=$4;t=$5;b=$6} END {print x,y,w,h,app,l+0,r+0,t+0,b+0}'
  scrot - | base64 -w0
  echo
done
"""


def geometry(raw: bytes) -> dict | None:
    match = re.fullmatch(
        rb"(-?\d{1,6}) (-?\d{1,6}) (\d{1,6}) (\d{1,6}) (terminal|browser|files|other)(?: (\d{1,3}) (\d{1,3}) (\d{1,3}) (\d{1,3}))?",
        raw.strip(),
    )
    if not match:
        return None
    x, y, width, height = map(int, match.groups()[:4])
    left_pad, right_pad, top_pad, bottom_pad = map(int, match.groups(b"0")[5:])
    x -= left_pad
    y -= top_pad
    width += left_pad + right_pad
    height += top_pad + bottom_pad
    right, bottom = min(x + width, 1280), min(y + height, 800)
    x, y = max(x, 0), max(y, 0)
    if right <= x or bottom <= y:
        return None
    return {
        "x": x,
        "y": y,
        "width": right - x,
        "height": bottom - y,
        "app": match[5].decode(),
    }


@asynccontextmanager
async def capture(machine: Desktop) -> AsyncIterator[asyncio.subprocess.Process]:
    process = await asyncio.create_subprocess_exec(
        "docker",
        "--context",
        machine.context,
        "exec",
        "-i",
        machine.container,
        "sh",
        "-c",
        _CAPTURE,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        limit=7000000,
    )
    try:
        yield process
    finally:
        if process.stdin:
            process.stdin.close()
        try:
            await asyncio.wait_for(process.communicate(), 2)
        except asyncio.TimeoutError:
            if process.returncode is None:
                process.kill()
            await process.wait()


async def frame(process: asyncio.subprocess.Process) -> tuple[dict | None, bytes]:
    if not process.stdin or not process.stdout:
        raise Unavailable
    process.stdin.write(b"frame\n")
    await process.stdin.drain()
    window = geometry(await process.stdout.readline())
    data = base64.b64decode((await process.stdout.readline()).strip(), validate=True)
    if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) > 5000000:
        raise Unavailable
    return window, data


def period(machine: Desktop, quality: str) -> float:
    if quality == "eco":
        return 0.45
    if quality == "smooth":
        return 0.08
    return 0.1 if time.monotonic() - machine.active_at < 5 else 0.55
