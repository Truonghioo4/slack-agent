import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { addDraft, expire, find, load, pending, parseApproval, renderDraft, save, DRAFT_TTL_MS } from "./drafts.ts";

const target = { channel: "C1", threadTs: "1.2", label: "a Hưng — #team-4" };

test("parseApproval: gửi một / nhiều số", () => {
  expect(parseApproval("gửi 12")).toEqual({ kind: "send", ns: [12] });
  expect(parseApproval("gửi #3")).toEqual({ kind: "send", ns: [3] });
  expect(parseApproval("gui 1, 2 3")).toEqual({ kind: "send", ns: [1, 2, 3] });
  expect(parseApproval("  Gửi 4  ")).toEqual({ kind: "send", ns: [4] });
});

test("parseApproval: gửi tất cả", () => {
  for (const s of ["gửi tất cả", "gui tat ca", "gửi hết", "send all"]) expect(parseApproval(s)).toEqual({ kind: "send_all" });
});

test("parseApproval: sửa giữ nguyên nội dung nhiều dòng", () => {
  expect(parseApproval("sửa 5 ok anh, chiều em xong")).toEqual({ kind: "edit", n: 5, text: "ok anh, chiều em xong" });
  expect(parseApproval("sửa #5: dòng 1\ndòng 2")).toEqual({ kind: "edit", n: 5, text: "dòng 1\ndòng 2" });
});

test("parseApproval: bỏ", () => {
  expect(parseApproval("bỏ 7")).toEqual({ kind: "drop", ns: [7] });
  expect(parseApproval("hủy 7 8")).toEqual({ kind: "drop", ns: [7, 8] });
});

test("parseApproval: câu thường KHÔNG bị hiểu là lệnh gửi", () => {
  for (const s of [
    "gửi giúp anh cái report hôm qua",
    "gửi 12 cho a Hưng nhé",
    "sửa 5",
    "1. ok",
    "ok all",
    "hôm nay có gì cần làm",
    "gửi",
  ])
    expect(parseApproval(s)).toBeNull();
});

test("addDraft đánh số tăng dần, không trùng", () => {
  const s = { version: 1, nextN: 1, items: [] };
  const a = addDraft(s, target, "a", "nudge", 0);
  const b = addDraft(s, target, "b", "nudge", 0);
  expect([a.n, b.n]).toEqual([1, 2]);
  expect(pending(s).length).toBe(2);
  expect(find(s, 2)?.text).toBe("b");
});

test("expire: quá 24h → expired, nháp đã gửi không đổi", () => {
  const s = { version: 1, nextN: 1, items: [] };
  const a = addDraft(s, target, "a", "nudge", 0);
  const b = addDraft(s, target, "b", "nudge", 0);
  b.status = "sent";
  expect(expire(s, DRAFT_TTL_MS + 1)).toBe(1);
  expect(a.status).toBe("expired");
  expect(b.status).toBe("sent");
});

test("save/load khứ hồi, không để lại file tạm", () => {
  const dir = mkdtempSync("/tmp/drafts-");
  const p = join(dir, "drafts.json");
  const s = load(p);
  addDraft(s, target, "xin chào", "inbox", 1);
  save(s, p);
  expect(load(p).items[0].text).toBe("xin chào");
  expect(readdirSync(dir)).toEqual(["drafts.json"]);
  expect(JSON.parse(readFileSync(p, "utf-8")).nextN).toBe(2);
});

test("renderDraft có số, đích và cả 3 lệnh", () => {
  const s = { version: 1, nextN: 9, items: [] };
  const out = renderDraft(addDraft(s, { ...target, permalink: "https://x/p1" }, "dòng 1\ndòng 2", "nudge"));
  expect(out).toContain("nháp #9");
  expect(out).toContain("<https://x/p1|a Hưng — #team-4>");
  expect(out).toContain("> dòng 1\n> dòng 2");
  expect(out).toContain("`gửi 9`");
  expect(out).toContain("`bỏ 9`");
});
