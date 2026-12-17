from __future__ import annotations

import hashlib
import json
import re

from kiro_crew.decisions.points import flow_route
from kiro_crew.event_flows import MAX_STEP_INPUT, Invalid, bounded, classify, obj, plan
from kiro_crew.flow_values import (
    items_for,
    joined,
    matches,
    memory_value,
    outcome,
    render,
    skipped,
    stringify,
    transformed,
    variable,
)
from kiro_crew.platform import redact_via_context as redact

EXTERNAL = {"bot", "each", "composio", "subflow", "desktop", "kas", "recall"}


_PRIVATE_FIELD = re.compile(
    r"password|passwd|passphrase|secret|token|authorization|api[_-]?key|access[_-]?key|"
    r"credential|signature|cookie|private[_-]?key|senha|segredo",
    re.IGNORECASE,
)


def _placeholder(value: object, depth: int) -> object:
    if depth > 80:
        raise Invalid
    if isinstance(value, dict):
        return {
            key: _placeholder(item, depth + 1)
            for key, item in value.items()
            if re.fullmatch(r"[\w-]{1,80}", key) and not _PRIVATE_FIELD.search(key)
        }
    if isinstance(value, list):
        return [_placeholder(item, depth + 1) for item in value]
    if isinstance(value, str):
        return ""
    if isinstance(value, bool):
        return False
    return None if value is None else 0


def field_snapshot(event: dict) -> dict | None:
    try:
        shape = _placeholder(event, 0)
        if not isinstance(shape, dict) or not shape:
            return None
        encoded = json.dumps(shape, ensure_ascii=False, separators=(",", ":"))
        if len(encoded) > MAX_STEP_INPUT or redact(encoded) != encoded:
            return None
        return shape
    except (Invalid, RecursionError):
        return None


def event_shape(inspection: dict) -> dict | None:
    for step in inspection.values():
        if isinstance(step.get("eventFields"), dict):
            return field_snapshot(step["eventFields"])
        snapshot = step.get("input")
        if not isinstance(snapshot, str):
            continue
        try:
            data = json.loads(snapshot)
            event = data.get("event") if isinstance(data, dict) else None
            if isinstance(event, dict):
                return field_snapshot(event)
        except (ValueError, RecursionError):
            continue
    return None


def validate_examples(steps: list[dict], examples: dict) -> None:
    if not isinstance(examples, dict):
        raise Invalid
    by_id = {str(i): step for i, step in enumerate(steps, 2)}
    for key, value in examples.items():
        if key not in by_id or not isinstance(value, dict) or len(value) != 1:
            raise Invalid
        step = by_id[key]
        kind = step.get("kind", "bot")
        if (
            kind == "decision"
            and isinstance(value.get("choice"), str)
            and value["choice"] in flow_route.options(step["choices"])
        ):
            continue
        if step.get("onError") == "branch" and value.get("failure") is True:
            continue
        if kind not in EXTERNAL or not bounded(value.get("answer"), 6000):
            raise Invalid


def evaluate(flow: dict, step: dict, data: dict, example: dict, memory: dict, stats: dict) -> dict:
    kind = step.get("kind", "bot")
    result = dict(status="completed", output=data["previous"])
    if example.get("failure"):
        return dict(status="failed", detail="Invalid", mocked=True)
    if kind == "condition":
        result.update(branch=matches(step, data), detail=step["path"] + " = " + step["value"])
    elif kind == "transform":
        result.update(output=transformed(step, data))
    elif kind == "wait":
        result.update(seconds=step["seconds"])
        stats["seconds"] += step["seconds"]
    elif kind == "approval":
        result.update(detail=stringify(render(step["prompt"], data)), review=True)
    elif kind == "remember":
        value = memory_value(step, data)
        memory[step["key"]] = value
        result.update(output=value, detail=step["key"], review=True)
    elif kind == "recall" and step["key"] in memory and not example:
        result.update(output=memory[step["key"]], detail=step["key"])
    elif kind == "decision":
        try:
            value = stringify(variable(step["path"], data))
        except Invalid:
            value = ""
        if not value.strip() or len(value) > 6000:
            result.update(
                review=True, reason="missing_input" if not value.strip() else "input_limit"
            )
        result["detail"] = step["prompt"] + "\n" + value
        if not example:
            result.update(status="pending")
        else:
            result.update(
                flow_route.resolved(step["choices"], example["choice"], "example"), mocked=True
            )
    elif kind in EXTERNAL:
        count = 1
        if kind in ("bot", "each", "desktop"):
            items = items_for(step, data)
            count = len(items)
            policy = flow.get("botRoutes", {}).get(step["bot"], flow.get("routing", {}))
            result.update(bot=step["bot"], profile=policy.get("profile"), turns=count)
            stats["turns"] += count
            prompts = []
            for i, item in enumerate(items):
                bindings = data | {"index": i, "item": item} if kind == "each" else data
                prompts.append(stringify(render(step["prompt"], bindings))[:2000])
            result["detail"] = "\n".join(prompts)
            if kind == "desktop":
                result["detail"] += "\n" + step["check"]
                result["review"] = step["review"] == "owner"
        elif kind == "composio":
            params = stringify(render(json.loads(step["arguments"]), data))
            if len(params) > 16000:
                raise Invalid
            result.update(detail=step["tool"] + "\n" + params, review=not step.get("automatic"))
        elif kind == "kas":
            from kiro_crew.dashboard.flow_native import prepare

            detail = prepare(step, render(json.loads(step["arguments"]), data))["detail"]
            result.update(detail=detail, review=True)
        elif kind == "subflow":
            result["detail"] = step["flow"]
        else:
            result["detail"] = step["key"]
        if not count:
            result["output"] = "[]"
        elif "answer" not in example:
            result.update(status="pending")
        else:
            answer = redact(example["answer"])
            result.update(
                mocked=True, output=stringify([answer[:1200]] * count) if kind == "each" else answer
            )
    else:
        raise Invalid
    return result


def trace_entry(node: int, state: dict) -> dict:
    status = state["status"]
    if status == "completed":
        status = "mocked" if state.get("mocked") else "computed"
    elif status == "failed":
        status = "error"
    trace = {
        k: v
        for k, v in state.items()
        if k in ("branch", "reason", "bot", "turns", "seconds", "profile", "review")
    }
    for field in ("detail", "output"):
        if state.get(field) and (field != "output" or state["status"] == "completed"):
            text = redact(state[field])
            trace[field] = text[:2000]
            if len(text) > 2000:
                trace["truncated"] = True
    return trace | {"node": node, "status": status}


def simulate(flow: dict, sample: dict, kind: str, examples: dict) -> dict:
    validate_examples(flow["steps"], examples)
    if not isinstance(kind, str) or flow["source"] == "sketch":
        raise Invalid
    account = obj(obj(sample).get("metadata")).get("connected_account_id")
    sample_account = flow["source"] == "composio" and account == "sample-account"
    if sample_account:
        flow = flow | {"triggerAccount": hashlib.sha256(b"sample-account").hexdigest()[:24]}
    status, ref = classify(flow, sample, kind)
    stats = dict(turns=0, seconds=0, approvals=0, unresolved=0)
    trace: list[dict] = []
    report: dict = {"status": status, "ref": ref, "simulation": stats, "trace": trace}
    if sample_account:
        report["sampleAccount"] = True
    if status != "queued":
        return report
    if flow["source"] == "wake" and flow["wakeCaller"] != "owner":
        stats["approvals"] += 1
    nodes: dict[int, dict] = {1: {"status": "completed", "output": ""}}
    memories: dict[int, dict] = {1: {}}
    for node, parent in plan(flow):
        step = flow["steps"][node - 2]
        dependencies = [parent, *step.get("inputs", [])]
        source = nodes[parent]
        memory = dict(memories[parent])
        memories[node] = memory
        if any(nodes[i]["status"] not in ("completed", "skipped") for i in dependencies):
            state = {"status": "blocked"}
        elif skipped(step, source):
            state = {"status": "skipped"}
        elif step.get("kind") == "join":
            state = joined([nodes[i] for i in dependencies])
            for key in set().union(*(memories[i] for i in dependencies)):
                values = {memories[i][key] for i in dependencies if key in memories[i]}
                if len(values) == 1:
                    memory[key] = values.pop()
                else:
                    memory.pop(key, None)
        else:
            data = {"event": sample, "previous": source.get("output", "")}
            try:
                state = evaluate(flow, step, data, examples.get(str(node), {}), memory, stats)
            except (ValueError, TypeError, RecursionError, OverflowError) as exc:
                state = {"status": "failed", "detail": type(exc).__name__}
            outcome(step, state)
        if state.get("review"):
            stats["approvals"] += 1
        if state["status"] in ("pending", "failed"):
            stats["unresolved"] += 1
        nodes[node] = state
        trace.append(trace_entry(node, state))
    return report
