from aiohttp import web


def coded_error(code: str, *, status: int) -> web.Response:
    return web.json_response(
        {"code": code, "error": code}, status=status, headers={"Cache-Control": "no-store"}
    )
