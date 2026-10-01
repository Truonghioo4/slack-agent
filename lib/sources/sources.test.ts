import { test, expect } from "bun:test";
import { dmUnanswered, threadOf, type Match } from "./slack.ts";
import { parseVerdicts, toMail } from "./gmail.ts";
import { businessDays, slaPct, statusSince, toItem } from "./jira.ts";
import { mrItems } from "./gitlab.ts";
import { clip, safely } from "./types.ts";

const OWNER = "UOWNER", BOT = "UBOT";
const dm = (id: string, user: string, ts: string, extra: Partial<Match> = {}): Match => ({ channel: { id, is_im: true }, user, ts, text: "hi", permalink: `https://s/archives/${id}/p${ts}`, ...extra });

test("threadOf đọc thread_ts từ permalink", () => {
  expect(threadOf({ channel: { id: "C1" }, ts: "2.0", permalink: "https://s/p2?thread_ts=1.5&cid=C1" })).toBe("1.5");
  expect(threadOf({ channel: { id: "C1" }, ts: "2.0", permalink: "https://s/p2" })).toBeUndefined();
});

test("dmUnanswered: chỉ DM mà tin cuối là của người khác", () => {
  const items = dmUnanswered([dm("D1", "UA", "1.0"), dm("D1", OWNER, "2.0"), dm("D2", OWNER, "1.0"), dm("D2", "UB", "3.0"), dm("D3", BOT, "4.0")], OWNER, BOT);
  expect(items.map((i) => i.channel)).toEqual(["D2"]);
  expect(items[0].waitingOn).toBe("me");
});

test("parseVerdicts: lọc kind lạ, JSON hỏng → {}", () => {
  expect(parseVerdicts('ok {"0":{"kind":"needs_reply"},"2":{"kind":"spam"},"3":{"kind":"deadline","due":"2026-10-03"}}')).toEqual({
    0: { kind: "needs_reply", due: undefined },
    3: { kind: "deadline", due: "2026-10-03" },
  });
  expect(parseVerdicts("không có")).toEqual({});
});

test("toMail đọc header không phân biệt hoa thường", () => {
  const m = toMail({ id: "a", threadId: "t", internalDate: "1000", labelIds: ["UNREAD"], snippet: "s", payload: { headers: [{ name: "from", value: "x@y" }, { name: "Subject", value: "S" }] } });
  expect(m).toEqual({ id: "a", threadId: "t", from: "x@y", subject: "S", date: 1000, unread: true, snippet: "s" });
});

test("businessDays bỏ T7/CN", () => {
  const fri = new Date(2026, 9, 2, 0, 0).getTime(); // T6
  expect(businessDays(fri, fri + 3 * 86400_000)).toBeCloseTo(1, 5); // T6, T7, CN
  expect(businessDays(fri, fri + 4 * 86400_000)).toBeCloseTo(2, 5); // + T2
});

test("slaPct: có due theo created→due; không due chỉ tính khi Doing", () => {
  expect(slaPct({ createdMs: 0, dueMs: 100 * 3600_000, statusSinceMs: 0, status: "To Do" }, 80 * 3600_000)).toBe(80);
  expect(slaPct({ createdMs: 0, statusSinceMs: 0, status: "Waiting To Test" }, 1e12)).toBeUndefined();
  const mon = new Date(2026, 8, 28, 9).getTime();
  expect(slaPct({ createdMs: mon, statusSinceMs: mon, status: "Doing", priority: "High" }, mon + 86400_000)).toBe(50);
});

test("statusSince lấy lần đổi status cuối", () => {
  const issue = { fields: { created: "2026-09-01T00:00:00Z" }, changelog: { histories: [
    { created: "2026-09-05T00:00:00Z", items: [{ field: "status" }] },
    { created: "2026-09-09T00:00:00Z", items: [{ field: "Sprint" }] },
  ] } };
  expect(statusSince(issue)).toBe(Date.parse("2026-09-05T00:00:00Z"));
});

test("toItem Jira: chờ tester, blocked by", () => {
  const it = toItem({ key: "SB-1", fields: { summary: "s", status: { name: "Waiting To Test" }, created: "2026-09-01T00:00:00Z", updated: "2026-09-02T00:00:00Z" } }, "https://j/");
  expect(it.waitingOn).toBe("tester");
  expect(it.url).toBe("https://j/browse/SB-1");
  const b = toItem({ key: "SB-2", fields: { status: { name: "Doing" }, created: "2026-09-01T00:00:00Z", issuelinks: [{ type: { inward: "is blocked by" }, inwardIssue: { key: "SB-9" } }] } }, "https://j");
  expect(b.waitingOn).toBe("blocked by SB-9");
});

test("mrItems: pipeline failed đẻ thêm item pipeline.failed", () => {
  const mr = { project_id: 1, iid: 2, title: "t", web_url: "u", updated_at: "2026-10-01T00:00:00Z", head_pipeline: { id: 3, status: "failed", web_url: "pu" }, references: { full: "g/p!2" } };
  const items = mrItems(mr, "mr.mine");
  expect(items.map((i) => i.kind)).toEqual(["mr.mine", "pipeline.failed"]);
  expect(items[1].url).toBe("pu");
  expect(mrItems({ ...mr, head_pipeline: { id: 3, status: "success" } }, "mr.review").map((i) => i.kind)).toEqual(["mr.review"]);
});

test("safely: lỗi thành ok:false, không throw; clip cắt 300", async () => {
  expect(await safely("jira", async () => { throw new Error("hỏng"); })).toEqual({ source: "jira", ok: false, error: "hỏng", items: [] });
  expect(clip("a".repeat(500)).length).toBe(300);
});

import { parseHealth, healthItems, healthLine } from "./machine.ts";

const raw = {
  mem: "...\nSystem-wide memory free percentage: 42%\n",
  swap: "total = 3072.00M  used = 1720.50M  free = 1351.50M  (encrypted)",
  df: "Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s1s1   239362496  12344872  34957908    27%  458734 349579080    0%   /\n",
  load: "{ 2.29 2.08 2.07 }",
  pmset: " autorestart          1\n disksleep            10\n sleep                0 (sleep prevented by powerd)\n",
};

test("parseHealth đọc đúng output thật của macOS", () => {
  expect(parseHealth(raw)).toEqual({ memFreePct: 42, swapUsedGB: 1.7, diskFreeGB: 33, load1: 2.29, sleep: 0, autorestart: 1 });
});

test("healthItems: trong mức → không item; vượt mức → item theo bậc", () => {
  expect(healthItems(parseHealth(raw))).toEqual([]);
  expect(healthLine(parseHealth(raw))).toContain("→ OK");
  const bad = healthItems({ memFreePct: 8, swapUsedGB: 5, diskFreeGB: 25, load1: 7, sleep: 10, autorestart: 0 });
  expect(bad.map((i) => `${i.id}:${i.status}`)).toEqual(["mem:crit", "swap:crit", "disk:warn", "load:warn", "sleep:crit", "autorestart:warn"]);
  // swap cao mà RAM còn nhiều = vết cũ → chỉ warn (không báo đêm, không Telegram)
  expect(healthItems({ memFreePct: 48, swapUsedGB: 4.6, diskFreeGB: 39, load1: 3, sleep: 0, autorestart: 1 }).map((i) => `${i.id}:${i.status}`)).toEqual(["swap:warn"]);
});

test("parseHealth: lệnh lỗi (chuỗi rỗng) → null, không báo nhầm", () => {
  const h = parseHealth({ mem: "", swap: "", df: "", load: "", pmset: "" });
  expect(healthItems(h)).toEqual([]);
});
