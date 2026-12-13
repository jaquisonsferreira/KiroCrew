import json

from kiro_crew import mcp_core
from kiro_crew.mcp_tools.catalog.composio import schemas as schemas


def composio_apps(name: str, args: dict[str, object]) -> str:
    key, error = mcp_core.require_strict_session_key(
        "Composio requires a verified session."
    )
    if error:
        return error
    result = mcp_core._post("/api/composio/tool", args, session_key=key, timeout=70)
    text = json.dumps(result, ensure_ascii=False)
    if len(text) > 64000:
        return "Result too large. Narrow the query. Do not repeat writes."
    return text


HANDLERS = {"composio_apps": composio_apps}
