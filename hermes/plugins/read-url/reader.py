"""Tải 1 URL và rút chữ chính. Thuần stdlib để chạy trong runtime của Hermes không cần cài thêm.
Đo 2026-10-02: web_extract (OpenAI native) không đọc được URL; các backend miễn phí thì chậm (127s),
bị 403, hoặc chỉ lấy được tiêu đề — bot mất ~8 phút xoay xở cho một link."""

import ipaddress
import json
import re
import socket
from html.parser import HTMLParser
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MAX_BYTES = 3_000_000
MAX_CHARS = 15_000
TIMEOUT = 20
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/126.0 Safari/537.36")
SKIP = {"script", "style", "noscript", "svg", "nav", "footer", "header", "form", "aside", "iframe", "template"}
BLOCK = {"p", "div", "section", "article", "main", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6",
         "table", "ul", "ol", "blockquote", "pre", "hr"}


class BlockedURL(ValueError):
    pass


def check_url(url: str) -> None:
    """Chỉ http(s) ra Internet: chặn localhost/mạng nội bộ (không cho đọc dịch vụ trong máy qua link lạ)."""
    p = urlsplit(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise BlockedURL("chỉ đọc được URL http/https")
    try:
        infos = socket.getaddrinfo(p.hostname, None)
    except socket.gaierror as e:
        raise BlockedURL(f"không phân giải được tên miền: {e}")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise BlockedURL(f"chặn địa chỉ nội bộ {ip}")


class _Text(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = 0
        self.title = ""
        self._in_title = False
        self.parts: list[str] = []          # toàn trang
        self.main: list[str] = []           # trong <article>/<main>
        self._main_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in SKIP:
            self.skip += 1
        if tag == "title":
            self._in_title = True
        if tag in ("article", "main"):
            self._main_depth += 1
        if tag in BLOCK:
            self._emit("\n")
        if tag == "li":
            self._emit("• ")

    def handle_endtag(self, tag):
        if tag in SKIP and self.skip:
            self.skip -= 1
        if tag == "title":
            self._in_title = False
        if tag in ("article", "main") and self._main_depth:
            self._main_depth -= 1
        if tag in BLOCK:
            self._emit("\n")

    def handle_data(self, data):
        if self._in_title:
            self.title += data
            return
        if not self.skip:
            self._emit(data)

    def _emit(self, s):
        self.parts.append(s)
        if self._main_depth:
            self.main.append(s)


def _clean(chunks: list[str]) -> str:
    t = "".join(chunks)
    t = re.sub(r"[ \t\r\f\v]+", " ", t)
    t = re.sub(r" *\n *", "\n", t)
    t = re.sub(r"(?m)^•\s*$\n?", "", t)  # <li> rỗng (icon menu) để lại dấu • trơ trọi
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def html_to_text(html: str) -> tuple[str, str]:
    p = _Text()
    p.feed(html)
    main, full = _clean(p.main), _clean(p.parts)
    # <main>/<article> có nội dung đáng kể thì dùng, không thì cả trang (đã bỏ nav/header/footer)
    return re.sub(r"\s+", " ", p.title).strip(), (main if len(main) >= 300 else full)


def read_url(url: str) -> dict:
    check_url(url)

    class _Guard(HTTPRedirectHandler):  # mỗi lần chuyển hướng cũng phải ra Internet
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            check_url(newurl)
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    req = Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*;q=0.8",
                                "Accept-Language": "vi,en;q=0.8"})
    with build_opener(_Guard).open(req, timeout=TIMEOUT) as r:
        ctype = r.headers.get("Content-Type", "")
        raw = r.read(MAX_BYTES + 1)
        final = r.geturl()
    if "html" not in ctype and "text" not in ctype:
        return {"url": final, "error": f"không phải trang HTML ({ctype or 'không rõ'}) — PDF/tệp thì tải về rồi đọc bằng read_file"}
    m = re.search(r"charset=([\w-]+)", ctype)
    html = raw[:MAX_BYTES].decode(m.group(1) if m else "utf-8", errors="replace")
    title, text = html_to_text(html)
    out = {"url": final, "title": title, "content": text[:MAX_CHARS], "truncated": len(text) > MAX_CHARS,
           "chars": len(text)}
    if thin(text, html):
        # Đo 2026-10-02 (thanglong.edu.vn): bài nạp bằng JS, HTML chỉ có menu — báo thẳng để agent mở
        # browser ngay thay vì thử curl/terminal mất vài phút.
        out["hint"] = "Trang nạp nội dung bằng JavaScript, HTML gần như chỉ có menu — mở bằng browser tool để đọc bài."
    return out


def thin(text: str, html: str) -> bool:
    """Ít chữ thật (bỏ dòng ngắn kiểu menu) mà có script → nội dung do JavaScript nạp."""
    words = sum(len(l.split()) for l in text.splitlines() if len(l.split()) >= 8)
    return words < 80 and "<script" in html.lower()


def handle(args: dict, **_) -> str:
    url = str((args or {}).get("url", "")).strip()
    try:
        return json.dumps(read_url(url), ensure_ascii=False)
    except BlockedURL as e:
        return json.dumps({"url": url, "error": str(e)}, ensure_ascii=False)
    except Exception as e:  # mạng, 403, timeout… — trả lỗi gọn để agent đổi cách, không ném ra ngoài
        return json.dumps({"url": url, "error": f"{type(e).__name__}: {e}"[:300]}, ensure_ascii=False)
