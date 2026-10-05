from .reader import handle

SCHEMA = {
    "name": "read_url",
    "description": (
        "Read the main text of a web page (HTML) directly from this machine. Fast and free. "
        "Use this FIRST whenever the user sends a link or you need a page's content; web_extract "
        "cannot read URLs on this setup. Fall back to the browser only if the page needs JavaScript "
        "or read_url returns little content."
    ),
    "parameters": {
        "type": "object",
        "properties": {"url": {"type": "string", "description": "http(s) URL to read"}},
        "required": ["url"],
    },
}


def register(ctx) -> None:
    ctx.register_tool(name="read_url", toolset="web", schema=SCHEMA, handler=handle, emoji="📄",
                      description="Đọc nội dung trang web trên máy")
