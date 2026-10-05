import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationName, extractDrafts, hintRev, memoryText, responseText } from "./hermes.ts";

test("responseText: ưu tiên output_text, bỏ commentary", () => {
  expect(responseText({ output_text: " xin chào " })).toBe("xin chào");
  expect(
    responseText({
      output: [
        { type: "message", phase: "commentary", content: [{ type: "output_text", text: "đang đọc…" }] },
        { type: "function_call" },
        { type: "message", content: [{ type: "output_text", text: "kết quả" }] },
      ],
    })
  ).toBe("kết quả");
  expect(responseText({})).toBe("");
});

test("extractDrafts: tách khối draft hợp lệ, giữ phần trả lời", () => {
  const t = 'Em soạn nháp rồi ạ.\n\n```draft\n{"channel":"C0A2YSF32N4","thread_ts":"1790762091.170819","label":"a Hưng","text":"em check rồi"}\n```\n\nCòn gì nữa không anh?';
  const r = extractDrafts(t);
  expect(r.drafts).toEqual([{ channel: "C0A2YSF32N4", thread_ts: "1790762091.170819", label: "a Hưng", text: "em check rồi" }]);
  expect(r.reply).toBe("Em soạn nháp rồi ạ.\n\nCòn gì nữa không anh?");
  expect(r.rejected).toBe(0);
});

test("extractDrafts: khối sai định dạng bị loại, không đoán đích", () => {
  for (const json of ['{"channel":"general","text":"x"}', '{"channel":"C0A2YSF32N4"}', "không phải json", '{"channel":"C0A2YSF32N4","thread_ts":"abc","text":"x"}']) {
    const r = extractDrafts("```draft\n" + json + "\n```");
    expect(r.drafts).toEqual([]);
    expect(r.rejected).toBe(1);
  }
});

test("memoryText: đổi khi memory đổi, chỉ lấy .md, thư mục thiếu → rỗng", () => {
  const dir = mkdtempSync(join(tmpdir(), "mem-"));
  try {
    writeFileSync(join(dir, "a.md"), "một");
    writeFileSync(join(dir, "ghi-chu.txt"), "bỏ qua");
    const before = memoryText(dir);
    expect(before).toContain("một");
    expect(before).not.toContain("bỏ qua");
    writeFileSync(join(dir, "a.md"), "hai");
    expect(memoryText(dir)).not.toBe(before);
  } finally {
    rmSync(dir, { recursive: true });
  }
  expect(memoryText(join(tmpdir(), "khong-ton-tai-memory"))).toBe("");
});

test("extractDrafts: không có khối → nguyên văn", () => {
  expect(extractDrafts("chào anh")).toEqual({ reply: "chào anh", drafts: [], rejected: 0 });
});

test("conversationName: theo thread, không thì theo ngày", () => {
  expect(conversationName("1.2", new Date(), "")).toBe("dm-1.2");
  expect(conversationName(undefined, new Date(2026, 9, 1), "")).toBe("dm-2026-10-01");
  expect(conversationName(undefined, new Date(2026, 9, 1), "abc123")).toBe("dm-2026-10-01-rabc123");
});

test("hintRev: đổi theo khối platform_hints, bỏ qua phần khác của config", () => {
  const a = "model:\n  x: 1\nplatform_hints:\n  telegram:\n    append: A\nplugins:\n  enabled: []\n";
  const b = a.replace("append: A", "append: B");
  const c = a.replace("x: 1", "x: 2");
  expect(hintRev(a)).toHaveLength(6);
  expect(hintRev(a)).not.toBe(hintRev(b));
  expect(hintRev(a)).toBe(hintRev(c));
  expect(hintRev("model: {}\n")).toBe("");
});
