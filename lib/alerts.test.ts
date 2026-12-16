import { test, expect } from "bun:test";
import { candidates, evaluate, inQuietHours, isOffDay, COOLDOWN_MS, type AlertState } from "./alerts.ts";
import type { Item } from "./sources/types.ts";

const noon = new Date(2026, 9, 1, 12, 0).getTime(); // T5 12:00
const night = new Date(2026, 9, 1, 23, 0).getTime();
const base = { url: "https://x", title: "t", updatedAt: noon } as const;
const pipe: Item = { ...base, source: "gitlab", kind: "pipeline.failed", id: "1!2#3", waitingOn: "me" };
const due: Item = { ...base, source: "jira", kind: "issue.assigned", id: "TK-1", status: "To Do", waitingOn: "me", dueAt: noon + 3600_000 };
const seeded: AlertState = { version: 1, seeded: true, keys: {} };

test("candidates: pipeline fail, deadline <24h, quá hạn", () => {
  expect(candidates(pipe, noon).map((a) => a.state)).toEqual(["failed"]);
  expect(candidates(due, noon).map((a) => a.state)).toEqual(["due24h"]);
  expect(candidates({ ...due, dueAt: noon - 1 }, noon).map((a) => a.state)).toEqual(["overdue"]);
});

test("candidates: đang chờ người khác thì không báo deadline/SLA", () => {
  expect(candidates({ ...due, waitingOn: "tester", slaPct: 300 }, noon)).toEqual([]);
});

test("candidates: máy, MR im, task Doing lâu, blocker, SLA không còn là cảnh báo", () => {
  const old = noon - 5 * 86400_000;
  for (const it of [
    { ...base, source: "machine", kind: "machine.disk", id: "disk", status: "crit", waitingOn: "me" },
    { ...base, source: "gitlab", kind: "mr.mine", id: "1!2", updatedAt: old },
    { ...due, dueAt: undefined, status: "Doing", updatedAt: old },
    { ...due, dueAt: undefined, priority: "Highest", waitingOn: "blocked by TK-2" },
    { ...due, dueAt: undefined, slaPct: 150 },
  ] as Item[])
    expect(candidates(it, noon)).toEqual([]);
});

test("evaluate: lần đầu chỉ chốt mốc, không báo", () => {
  const r = evaluate([pipe, due], { version: 1, keys: {} }, noon);
  expect(r.fire).toEqual([]);
  expect(Object.keys(r.next.keys).length).toBe(2);
});

test("evaluate: báo khi mới, không báo lại khi trạng thái giữ nguyên", () => {
  const r1 = evaluate([pipe], seeded, noon);
  expect(r1.fire.length).toBe(1);
  const r2 = evaluate([pipe], r1.next, noon + COOLDOWN_MS * 2);
  expect(r2.fire).toEqual([]);
});

test("evaluate: leo bậc due24h → overdue thì báo (sau cooldown)", () => {
  const morning = new Date(2026, 9, 1, 8, 0).getTime(); // + 12h cooldown = 20:00, chưa vào quiet hours
  const r1 = evaluate([{ ...due, dueAt: morning + 3600_000 }], seeded, morning);
  const r2 = evaluate([{ ...due, dueAt: morning }], r1.next, morning + COOLDOWN_MS + 1);
  expect(r2.fire.map((a) => a.state)).toEqual(["overdue"]);
});

test("evaluate: hết vấn đề rồi tái phát — trong cooldown thì im, quá cooldown thì báo lại", () => {
  const r1 = evaluate([pipe], seeded, noon);
  const r2 = evaluate([], r1.next, noon + 60_000);
  expect(Object.keys(r2.next.keys)).toEqual(Object.keys(r1.next.keys)); // giữ mốc
  expect(evaluate([pipe], r2.next, noon + 120_000).fire).toEqual([]);
  const r3 = evaluate([], r2.next, noon + COOLDOWN_MS + 1);
  expect(r3.next.keys).toEqual({});
  expect(evaluate([pipe], r3.next, noon + COOLDOWN_MS + 2).fire.length).toBe(1);
});

test("evaluate: deadline dao động (có/không trong snapshot) không báo lặp", () => {
  const d = { ...due, dueAt: noon + 3600_000 };
  let st = evaluate([d], seeded, noon).next;
  let fired = 0;
  for (let i = 1; i <= 6; i++) {
    const r = evaluate(i % 2 ? [] : [d], st, noon + i * 15 * 60_000);
    fired += r.fire.length;
    st = r.next;
  }
  expect(fired).toBe(0);
});

test("evaluate: quiet hours hoãn deadline, pipeline vẫn báo; sáng ra deadline mới báo", () => {
  expect(inQuietHours(night)).toBe(true);
  const r = evaluate([pipe, { ...due, dueAt: night + 3600_000 }], seeded, night);
  expect(r.fire.map((a) => a.type)).toEqual(["pipeline"]);
  const morning = new Date(2026, 9, 2, 8, 0).getTime();
  expect(evaluate([pipe, { ...due, dueAt: morning + 3600_000 }], r.next, morning).fire.map((a) => a.type)).toEqual(["deadline"]);
});

const WD = [1, 2, 3, 4, 5];
const sat = new Date(2026, 9, 3, 9, 0).getTime(); // T7 09:00
const mon = new Date(2026, 9, 5, 9, 0).getTime(); // T2 09:00
const dueMon: Item = { ...due, id: "TK-370", dueAt: new Date(2026, 9, 5, 18, 0).getTime() }; // hạn 18:00 T2

test("isOffDay: T7/CN nghỉ, T2 làm", () => {
  expect(isOffDay(sat, WD)).toBe(true);
  expect(isOffDay(mon, WD)).toBe(false);
});

test("ngày nghỉ: hoãn deadline, pipeline fail vẫn báo; sang T2 mới báo deadline", () => {
  const r = evaluate([{ ...dueMon, dueAt: sat + 3600_000 }, pipe], seeded, sat, { workdays: WD });
  expect(r.fire.map((a) => a.type)).toEqual(["pipeline"]);
  expect(evaluate([dueMon], r.next, mon, { workdays: WD }).fire.map((a) => a.type)).toEqual(["deadline"]);
});

test("nguồn lấy lỗi: giữ khoá quá cooldown → item hiện lại không thành cảnh báo mới", () => {
  const r1 = evaluate([dueMon], seeded, mon, { workdays: WD });
  expect(r1.fire).toHaveLength(1);
  const later = mon + COOLDOWN_MS + 3600_000;
  const r2 = evaluate([], r1.next, later, { failed: ["jira"], workdays: WD }); // Jira lỗi 1 nhịp
  expect(Object.keys(r2.next.keys)).toEqual(["jira:TK-370:deadline"]);
  expect(evaluate([dueMon], r2.next, later + 900_000, { workdays: WD }).fire).toEqual([]);
});
