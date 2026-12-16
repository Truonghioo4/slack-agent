import json
import unittest

from reader import BlockedURL, check_url, handle, html_to_text, thin

PAGE = """<html><head><title> Thông báo  nghỉ học </title><script>var x=1</script></head><body>
<header>MENU Trang chủ</header><nav>Liên hệ</nav>
<main><h1>Thông báo</h1><p>Nộp đơn từ 05/10 đến 09/10 tại Phòng Tiếp sinh viên.</p>""" + "<p>" + "x " * 200 + "</p>" + """
<ul><li>Đơn có xác nhận</li><li>Lệ phí 100.000đ</li></ul></main>
<footer>© Trường</footer></body></html>"""


class T(unittest.TestCase):
    def test_main_content_only(self):
        title, text = html_to_text(PAGE)
        self.assertEqual(title, "Thông báo nghỉ học")
        self.assertIn("Phòng Tiếp sinh viên", text)
        self.assertIn("• Lệ phí 100.000đ", text)
        for junk in ("MENU", "Liên hệ", "var x", "© Trường"):
            self.assertNotIn(junk, text)

    def test_blocks_local_and_bad_scheme(self):
        for u in ("http://127.0.0.1:8642/v1/responses", "http://localhost/x", "file:///etc/passwd", "http://192.168.1.1/"):
            with self.assertRaises(BlockedURL):
                check_url(u)

    def test_thin_js_page(self):
        menu = "\n".join(["• Trang chủ", "• Tuyển sinh", "Tìm kiếm"] * 30)
        self.assertTrue(thin(menu, "<html><script src='x.js'></script></html>"))
        self.assertFalse(thin(html_to_text(PAGE)[1], PAGE.replace("x " * 200, "một câu đủ dài để tính là nội dung thật của bài viết " * 20)))

    def test_handle_returns_error_json_not_raise(self):
        out = json.loads(handle({"url": "http://127.0.0.1/"}))
        self.assertIn("error", out)


if __name__ == "__main__":
    unittest.main()
