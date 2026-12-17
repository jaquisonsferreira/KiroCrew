from __future__ import annotations

import hashlib
import logging

from kiro_crew.dashboard import crew_api_bot_wake as wake
from kiro_crew.dashboard import local_authorization
from kiro_crew.event_flows import Flows, Invalid
from kiro_crew.platform import redact_via_context as redact

logger = logging.getLogger(__name__)


def caller_id(grant_id: str | None) -> str:
    return hashlib.sha256(grant_id.encode()).hexdigest()[:24] if grant_id else "owner"


def callers(bot: str) -> list[dict[str, str]]:
    roster = wake._bot_identities(wake.KiroCrewConfig.load())
    name = next((name for name, member in roster.items() if member and member == bot), None)
    if not name:
        return []
    store = local_authorization.gateway_local_authorization()
    return [
        {"id": caller_id(grant["grant_id"]), "name": wake._label(grant.get("client_name"))}
        for grant in store.grants()
        if grant.get("kind") == local_authorization.KIND_LOCAL
        and grant.get("status") == local_authorization.ACTIVE
        and wake.SCOPE in grant.get("scopes", ())
        and name in wake.bots_a_wake_may_run(grant["grant_id"], roster)
    ]


def allowed(bot: str, caller: str) -> bool:
    return caller == "owner" or any(c["id"] == caller for c in callers(bot))


def capture(store: Flows, grant_id: str | None, bot: str, ref: str) -> None:
    from kiro_crew.dashboard.handlers import event_flows

    with store.transaction() as db:
        candidates = [
            store.read(row)
            for row in db.execute("""SELECT * FROM flows WHERE spec LIKE '%"wakeCaller"%'""")
        ]
    if not candidates or not event_flows.enabled():
        return
    member = wake._bot_identities(wake.KiroCrewConfig.load()).get(bot)
    caller = caller_id(grant_id)
    if not member:
        return
    for flow in candidates:
        if (
            flow["source"] != "wake"
            or not flow["active"]
            or flow["wakeCaller"] != caller
            or flow["wakeBot"] != member
        ):
            continue
        delivery = "wake:" + hashlib.sha256(f"{caller}:{member}:{ref}".encode()).hexdigest()
        try:
            store.enqueue(
                flow["id"], {"bot": member, "ref": ref}, "wake", delivery, flow["revision"]
            )
        except (Invalid, OverflowError) as exc:
            logger.warning(
                "flow_wake_not_queued", extra={"flow_id": flow["id"], "reason": type(exc).__name__}
            )
            with store.transaction() as db:
                db.execute("UPDATE flows SET error=? WHERE id=?", (type(exc).__name__, flow["id"]))


def review(store: Flows, work: dict) -> bool:
    flow = work["flow"]
    nodes = work["nodes"]
    if flow["wakeCaller"] == "owner":
        return True
    current = nodes.get("1", {})
    if current.get("status") == "completed":
        return True
    source = next((c for c in callers(flow["wakeBot"]) if c["id"] == flow["wakeCaller"]), None)
    if source is None:
        nodes["1"] = dict(status="rejected", reason="wake_lost")
        store.checkpoint(work["id"], nodes, "rejected", 0)
        return False
    if current.get("status") == "approved":
        nodes["1"] = dict(status="completed", origin="owner", output="")
        store.checkpoint(work["id"], nodes, "running", 0)
        return True
    detail = source["name"] + " · " + redact(str(work["body"].get("ref", "")))
    nodes["1"] = dict(status="approval", reason="wake_review", detail=detail)
    store.checkpoint(work["id"], nodes, "approval", 0, detail)
    return False
