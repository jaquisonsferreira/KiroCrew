import json

from kiro_crew import mcp_core
from kiro_crew.mcp_tools.catalog.bot_desktop import schemas
from kiro_crew.validation import TextWithImage

__all__ = ["HANDLERS", "bot_desktop", "schemas"]


def bot_desktop(name: str, args: dict[str, object]) -> str:
    key, error = mcp_core.require_strict_session_key("Bot desktop requires a verified session.")
    if error:
        return error
    result = mcp_core._post("/api/bot-computer/tool", args, session_key=key, timeout=35)
    if isinstance(result.get("image"), str):
        return TextWithImage("Bot desktop (1280x800)", (result["image"], "image/png"))
    return json.dumps(result)


HANDLERS = {"bot_desktop": bot_desktop}
