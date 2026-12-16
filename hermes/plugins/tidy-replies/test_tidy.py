import unittest

from tidy import clean_url, tidy

SAMPLE = """**Tóm lại:** Hermes là **trợ lý AI** dùng công cụ.

📋 **Hermes làm được gì**
• Đọc, sửa code. ([hermes-agent.nousresearch.com](https://hermes-agent.nousresearch.com/docs/llms.txt?utm_source=openai))
• Ghi nhớ qua phiên **rất tốt**. ([hermes-agent.nousresearch.com](https://hermes-agent.nousresearch.com/docs/skills))
• Chạy lịch. ([docs.anthropic.com](https://docs.anthropic.com/x?utm_source=openai&a=1))

| Mục | **Đậm trong bảng giữ** |
|---|---|

💡 **Gợi ý cho anh**
> Dùng **trước** cho việc đọc."""


class T(unittest.TestCase):
    def setUp(self):
        self.out = tidy(SAMPLE)

    def test_no_inline_citations(self):
        for line in self.out.split("\n")[:-1]:
            self.assertNotIn("](http", line.replace("[SB-", "")) if not line.startswith("🔗") else None
        self.assertNotIn("([hermes", self.out)

    def test_sources_line_dedup_by_host_and_clean(self):
        last = self.out.split("\n")[-1]
        self.assertTrue(last.startswith("🔗 "))
        self.assertEqual(last.count("hermes-agent.nousresearch.com]"), 1)
        self.assertIn("docs.anthropic.com/x?a=1", last)
        self.assertNotIn("utm_", self.out)

    def test_bold_only_on_labels(self):
        self.assertIn("**Tóm lại:** Hermes là trợ lý AI", self.out)
        self.assertIn("📋 **Hermes làm được gì**", self.out)
        self.assertIn("• Ghi nhớ qua phiên rất tốt.", self.out)
        self.assertIn("> Dùng **trước**", self.out)  # quote giữ nguyên
        self.assertIn("**Đậm trong bảng giữ**", self.out)

    def test_short_plain_untouched(self):
        self.assertEqual(tidy("Chào anh, em đây."), "Chào anh, em đây.")

    def test_id_links_kept(self):
        self.assertEqual(tidy("• [TK-1](https://jira.example.com/browse/TK-1) xong"), "• [TK-1](https://jira.example.com/browse/TK-1) xong")

    def test_clean_url(self):
        self.assertEqual(clean_url("https://a.com/p?utm_source=x&id=2#h"), "https://a.com/p?id=2#h")


if __name__ == "__main__":
    unittest.main()
