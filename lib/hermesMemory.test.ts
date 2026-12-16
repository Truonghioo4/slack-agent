import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseEntries, removeEntry, readEntries, promoteResult, promotePrompt, entryKey, isBotNote, ownerEntries } from "./hermesMemory.ts";

test("parseEntries tách theo § của Hermes, bỏ rỗng", () => {
  expect(parseEntries("A\n§\nB dòng 1\nB dòng 2\n§\n\n")).toEqual(["A", "B dòng 1\nB dòng 2"]);
  expect(parseEntries("")).toEqual([]);
});

test("removeEntry xoá đúng mục, giữ mục khác, không có thì false", () => {
  const p = join(mkdtempSync("/tmp/hmem-"), "MEMORY.md");
  writeFileSync(p, "A\n§\nB\n§\nC");
  expect(removeEntry("B", p)).toBe(true);
  expect(readFileSync(p, "utf-8")).toBe("A\n§\nC");
  expect(removeEntry("Z", p)).toBe(false);
  expect(readEntries(p)).toEqual(["A", "C"]);
});

test("promoteResult đọc dòng kết quả cuối", () => {
  expect(promoteResult("...\nOK: memory/brief-ngan.md")).toEqual({ ok: true, line: "OK: memory/brief-ngan.md" });
  expect(promoteResult("ĐÃ CÓ: memory/x.md").ok).toBe(true);
  expect(promoteResult("LỖI: push hỏng").ok).toBe(false);
  expect(promoteResult("không có gì").ok).toBe(false);
});

test("promotePrompt nói rõ đã duyệt + số nháp; entryKey ổn định", () => {
  expect(promotePrompt("x", 7)).toContain("nháp #7");
  expect(entryKey(" a ")).toBe(entryKey("a"));
});

test("ghi chú [bot] ở lại trong Hermes, không bao giờ thành nháp vào brain", () => {
  const all = parseEntries("Anh thích bản tin ngắn\n§\n[bot] search Slack trễ vài giây\n§\n  [BOT] Jira cần User-Agent trình duyệt\n§\nViệc dở: MR !370");
  expect(all.filter(isBotNote)).toHaveLength(2);
  expect(ownerEntries(all)).toEqual(["Anh thích bản tin ngắn", "Việc dở: MR !370"]);
  expect(isBotNote("Ghi chú về [bot] ở giữa câu")).toBe(false); // chỉ tiền tố mới tính
});
