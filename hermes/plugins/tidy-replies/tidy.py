"""Luật trình bày làm bằng code — model không theo được bằng lời dặn (đo 2026-10-02: hint cấm vẫn chèn
"([domain](url))" sau mỗi gạch đầu dòng, vì tool web search dặn trích nguồn). Thuần, không I/O."""

import re
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

PLATFORMS = {"telegram", "api_server"}
MAX_SOURCES = 3
_TRACKING = re.compile(r"^(utm_[a-z]+|ref|ref_src|source|fbclid|gclid)$", re.I)
# " ([nhãn](url))" hoặc "([nhãn](url))" — trích dẫn trong ngoặc tròn
_CITE = re.compile(r"[ \t]*\(\[([^\]\n]+)\]\((https?://[^)\s]+)\)\)")
_URL = re.compile(r"https?://[^\s)>\]]+")
_BULLET = re.compile(r"^\s*(?:[•\-*]|\d+[.)])\s")
# Dòng nhãn: "**Tóm lại:** ..." hoặc "<icon> **Nhãn**" — giữ đậm ở nhãn đầu dòng, bỏ đậm phần sau
_LABEL = re.compile(r"^(\s*(?:\S{1,3}\s+)?\*\*[^*\n]+\*\*)(.*)$")
_BOLD = re.compile(r"\*\*([^*\n]+)\*\*")


def clean_url(url: str) -> str:
    p = urlsplit(url)
    q = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if not _TRACKING.match(k)]
    return urlunsplit((p.scheme, p.netloc, p.path, urlencode(q), p.fragment))


def _label(name: str, url: str) -> str:
    host = urlsplit(url).netloc.removeprefix("www.")
    return host if name.strip() in (host, "www." + host) or "." in name else name.strip()


def tidy(text: str) -> str:
    if not text or not text.strip():
        return text
    sources: list[tuple[str, str]] = []
    seen: set[str] = set()

    def grab(m: re.Match) -> str:
        url = clean_url(m.group(2))
        if url not in seen:
            seen.add(url)
            sources.append((_label(m.group(1), url), url))
        return ""

    lines = []
    for line in text.split("\n"):
        line = _CITE.sub(grab, line)
        lab = _LABEL.match(line)
        if lab:
            line = lab.group(1) + _BOLD.sub(r"\1", lab.group(2))
        elif not line.lstrip().startswith(("|", ">", "```")):
            line = _BOLD.sub(r"\1", line)
        lines.append(line.rstrip())
    out = "\n".join(lines)
    out = _URL.sub(lambda m: clean_url(m.group(0)), out)

    if sources:
        # Đã có dòng 🔗 thì nối vào, không thì thêm cuối tin. Gom theo host: cùng trang docs chỉ giữ 1 link.
        by_host: dict[str, tuple[str, str]] = {}
        for name, url in sources:
            by_host.setdefault(urlsplit(url).netloc, (name, url))
        links = " · ".join(f"[{n}]({u})" for n, u in list(by_host.values())[:MAX_SOURCES])
        body = out.rstrip().split("\n")
        if body and body[-1].lstrip().startswith("🔗"):
            body[-1] = f"{body[-1].rstrip()} · {links}"
            out = "\n".join(body)
        else:
            out = f"{out.rstrip()}\n\n🔗 {links}"
    return re.sub(r"\n{3,}", "\n\n", out).strip()
