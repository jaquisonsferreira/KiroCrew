from __future__ import annotations

import json
import re

from kiro_crew.event_flows import Invalid
from kiro_crew.platform import redact_via_context as redact


def variable(path: str, data: dict) -> object:
    value = data
    for part in path.split("."):
        if isinstance(value, str):
            try:
                value = json.loads(value)
            except ValueError as exc:
                raise Invalid from exc
        if isinstance(value, dict) and part in value:
            value = value[part]
        elif isinstance(value, list) and part.isdecimal() and int(part) < len(value):
            value = value[int(part)]
        else:
            raise Invalid
    return value


def stringify(value: object) -> str:
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)


TOKEN = re.compile(r"{{\s*((?:event|previous|item|index)(?:\.[\w-]+)*)\s*}}")


def render(value: object, data: dict) -> object:
    if isinstance(value, str):
        match = TOKEN.fullmatch(value)
        if match:
            return variable(match[1], data)
        return TOKEN.sub(lambda m: stringify(variable(m[1], data)), value)
    if isinstance(value, dict):
        return {k: render(v, data) for k, v in value.items()}
    if isinstance(value, list):
        return [render(v, data) for v in value]
    return value


def transformed(step: dict, data: dict) -> str:
    value = render(json.loads(step["arguments"]), data)
    output = json.dumps(value, ensure_ascii=False, allow_nan=False)
    if len(output) > 32000:
        raise Invalid
    return redact(output)


def outcome(step: dict, result: dict) -> dict:
    if step.get("onError") == "branch":
        if result["status"] == "completed":
            result["branch"] = "success"
        elif (
            result["status"] == "failed"
            and not result.get("uncertain")
            and result.get("reason") not in ("budget", "route_unavailable")
        ):
            reason = result.get("reason", result.get("detail", "Invalid"))
            result.update(status="completed", branch="failure", output=stringify({"error": reason}))
    return result


def matches(step: dict, data: dict) -> str:
    try:
        matched = stringify(variable(step["path"], data)) == step["value"]
    except Invalid:
        matched = False
    return "yes" if matched else "no"


def items_for(step: dict, data: dict) -> list:
    items = variable(step["path"], data) if step.get("kind") == "each" else [None]
    if isinstance(items, str):
        items = json.loads(items)
    if not isinstance(items, list) or len(items) > 20:
        raise Invalid
    return items


def joined(sources: list[dict]) -> dict:
    outputs = []
    for entry in sources:
        if entry["status"] == "completed":
            raw = entry.get("output", "")
            try:
                outputs.append(json.loads(raw))
            except ValueError:
                outputs.append(raw)
    if not outputs:
        return {"status": "skipped"}
    previous = stringify(outputs)
    if len(previous) > 32000:
        return dict(status="failed", detail="OutputLimit")
    return dict(status="completed", input=previous, output=previous)


def skipped(step: dict, source: dict) -> bool:
    return step.get("branch") != source.get("branch") or (
        source["status"] == "skipped" and step.get("kind") != "join"
    )


def memory_value(step: dict, data: dict) -> str:
    value = redact(stringify(variable(step["path"], data)))
    if len(value) > 6000:
        raise Invalid
    return value
