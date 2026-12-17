from __future__ import annotations

import asyncio
import json
import logging

from aiohttp import web

from kiro_crew.dashboard.handlers import kas_workflows
from kiro_crew.event_flows import Flows, Invalid, bounded
from kiro_crew.kas_workflows import chat, router, wire
from kiro_crew.platform import redact_via_context as redact

logger = logging.getLogger(__name__)


def inputs_for(rendered: object) -> dict[str, str]:
    if not isinstance(rendered, dict):
        raise Invalid
    inputs = {
        k: v if isinstance(v, str) else json.dumps(v, ensure_ascii=False, allow_nan=False)
        for k, v in rendered.items()
    }
    if len(json.dumps(inputs, ensure_ascii=False)) > 16000:
        raise Invalid
    return inputs


def prepare(step: dict, rendered: object) -> dict:
    inputs = inputs_for(rendered)
    launch = {"slot": step["slot"], "source": step["source"], "inputs": inputs}
    detail = "\n".join(
        (
            step["slot"],
            step["project"],
            step["source"],
            json.dumps(inputs, ensure_ascii=False, indent=2),
        )
    )
    return dict(
        status="approval",
        reason="kas_launch",
        detail=redact(detail),
        launch=launch,
        slot=step["slot"],
    )


async def options(request: web.Request, slot: str | None = None) -> dict:
    result: dict = {"chats": [], "recipes": [], "status": "kas_off"}
    if slot is not None and not bounded(slot, 256, True):
        raise Invalid
    if await kas_workflows._refusal(request, "workflow.kas.recipes") is not None:
        return result
    if not await asyncio.to_thread(chat.chat_workflows_enabled):
        return result
    from kiro_crew.dashboard.crewmate_worktree_scope import settle_worker_project

    state = request.app.get("state")
    if state is None:
        return result | {"status": "kas_chat"}
    available = {
        s.key: s
        for s in state._slots.values()
        if not getattr(s, "is_closing", False)
        and not getattr(s, "mode", "")
        and not getattr(s, "_ephemeral", False)
        and not s.key.startswith(("resp-", "app-"))
    }
    selected = available.get(slot) if slot else None
    if selected is not None and not await settle_worker_project(state, selected):
        available.pop(selected.key)
        selected = None
    chats = [
        dict(slot=s.key, title=s.title or s.key, project=str(s.project))
        for s in available.values()
        if state.get_slot(s.key) is s
        and getattr(s, "project", None)
        and not getattr(s, "is_closing", False)
    ]
    result.update(chats=chats, status="ok" if chats else "kas_chat")
    if slot is None:
        return result
    project = next((entry["project"] for entry in chats if entry["slot"] == slot), None)
    if not project or selected is None:
        return result | {"status": "kas_chat"}

    def current() -> bool:
        return (
            state.get_slot(slot) is selected
            and not getattr(selected, "is_closing", False)
            and str(selected.project) == project
        )

    cwd = await asyncio.to_thread(kas_workflows._project_dir, project, server_held=project)
    if not cwd or not current():
        return result | {"status": "kas_chat"}
    try:
        recipes = await router.get_router().recipes(cwd)
    except Exception as exc:
        logger.warning("flow_native_catalog_failed", extra={"reason": type(exc).__name__})
        return result | {"status": "kas_recipe"}
    if not current():
        return result | {"status": "kas_chat"}
    result["recipes"] = [
        {
            "source": recipe["source"],
            "name": recipe["name"],
            "inputs": [entry["name"] for entry in recipe.get("inputs", [])],
        }
        for recipe in recipes
        if recipe.get("source") and recipe.get("launchable") and not recipe.get("validationError")
    ]
    return result


def pending(store: Flows, run: int, node: int, expected: dict | None = None) -> tuple[dict, dict]:
    if type(run) is not int or type(node) is not int or node < 2:
        raise Invalid
    with store.transaction() as db:
        row = db.execute("SELECT * FROM runs WHERE id=? AND payload IS NOT NULL", (run,)).fetchone()
        if not row or row["status"] not in ("approval", "waiting", "failed", "interrupted"):
            raise Invalid
        flow = store.read(db.execute("SELECT * FROM flows WHERE id=?", (row["flow"],)).fetchone())
        if flow["revision"] != row["revision"] or node - 2 >= len(flow["steps"]):
            raise Invalid
        step = flow["steps"][node - 2]
        nodes = store.nodes(row)
        item = nodes.get(str(node), {})
        if (
            step.get("kind") != "kas"
            or item.get("status") != "approval"
            or item.get("reason") != "kas_launch"
        ):
            raise Invalid
        if expected is not None:
            if expected != item["launch"]:
                raise Invalid
            item["status"] = "running"
            store.update(db, row, nodes, "running", "", node - 1)
        return step, nodes


async def start(request: web.Request, store: Flows, run: int, node: int) -> dict:
    step, before = await asyncio.to_thread(pending, store, run, node)
    listing = await options(request, step["slot"])
    if listing["status"] != "ok":
        return {"status": listing["status"]}
    if not any(
        c["slot"] == step["slot"] and c["project"] == step["project"] for c in listing["chats"]
    ):
        return {"status": "kas_chat"}
    if not any(r["source"] == step["source"] for r in listing["recipes"]):
        return {"status": "kas_recipe"}
    launch = before[str(node)]["launch"]
    _, nodes = await asyncio.to_thread(pending, store, run, node, launch)
    reason = "kas_unknown"
    workflow_id = None
    try:
        approved = kas_workflows.ApprovedLaunch(launch, step["project"])
        response = await kas_workflows.api_kas_run_start(request, approved=approved)
        if response.status == 200:
            workflow_id = json.loads(response.text or "{}").get("workflowId")
        elif (
            response.status == 409
            and json.loads(response.text or "{}").get("code") == "invalid_cwd"
        ):
            reason = "kas_chat"
        elif response.status in (400, 403):
            reason = "kas_refused"
    except Exception as exc:
        logger.warning(
            "flow_native_start_failed",
            extra={"run_id": run, "node": node, "reason": type(exc).__name__},
        )
    finally:
        if bounded(workflow_id, 256, True):
            nodes[str(node)] = dict(status="approved", workflowId=workflow_id, slot=step["slot"])
            status = "queued"
        else:
            nodes[str(node)] = dict(
                status="failed", reason=reason, uncertain=reason == "kas_unknown", slot=step["slot"]
            )
            status = "failed"
        await asyncio.to_thread(store.checkpoint, run, nodes, status, node - 1)
    return {"status": "ok" if status == "queued" else reason}


async def poll(step: dict, current: dict, now: float) -> dict:
    workflow = current["workflowId"]
    slot = step["slot"]
    result = dict(slot=slot, workflowId=workflow)
    if not await asyncio.to_thread(chat.chat_workflows_enabled):
        return result | dict(status="approval", reason="kas_check")
    try:
        engine = router.get_router()
        row = engine.run_row(workflow)
        if row is None:
            rows = await engine.chat_runs(slot)
            row = next((r for r in rows if r.get("workflowId") == workflow), None)
    except Exception as exc:
        logger.warning("flow_native_lookup_failed", extra={"reason": type(exc).__name__})
        row = None
    if not row or row.get("workflowId") != workflow:
        return result | dict(status="approval", reason="kas_check")
    state = row.get("status")
    if state in wire.TERMINAL_RUN_STATUSES:
        if state == wire.STATUS_COMPLETED:
            return result | dict(
                status="completed", output=json.dumps({"workflowId": workflow, "status": state})
            )
        return result | dict(status="failed", reason="kas_failed", detail=state)
    if state not in (wire.STATUS_RUNNING, wire.STATUS_PAUSED):
        return result | dict(status="approval", reason="kas_check")
    return result | dict(status="waiting", reason="kas_wait", wake=now + 15, nativeStatus=state)
