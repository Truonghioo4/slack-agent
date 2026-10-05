import { test, expect } from "bun:test";
import { candidates, evaluate, inQuietHours, isOffDay, COOLDOWN_MS, type AlertState } from "./alerts.ts";
import type { Item } from "./sources/types.ts";

const noon = new Date(2026, 9, 1, 12, 0).getTime(); // T5 12:00
const night = new Date(2026, 9, 1, 23, 0).getTime();
const base = { url: "https://x", title: "t", updatedAt: noon } as const;
const pipe: Item = { ...base, source: "gitlab", kind: "pipeline.failed", id: "1!2#3", waitingOn: "me" };
const due: Item = { ...base, source: "jira", kind: "issue.assigned", id: "SB-1", status: "To Do", waitingOn: "me", dueAt: noon + 3600_000 };
const seeded: AlertState = { version: 1, seeded: true, keys: {} };

test("candidates: pipeline fail, deadline <24h, quá hạn", () => {
  expect(candidates(pipe, noon).map((a) => a.state)).toEqual(["failed"]);
  expect(candidates(due, noon).map((a) => a.state)).toEqual(["due24h"]);
  expect(candidates({ ...due, dueAt: noon - 1 }, noon).map((a) => a.state)).toEqual(["overdue"]);
});

test("candidates: đang chờ người khác thì không báo deadline/SLA", () => {
  expect(candidates({ ...due, waitingOn: "tester", slaPct: 300 }, noon)).toEqual([]);
});

test("candidates: MR im ≥2 ngày làm việc, task Doing không cập nhật", () => {
  const old = noon - 5 * 86400_000;
  expect(candidates({ ...base, source: "gitlab", kind: "mr.mine", id: "1!2", updatedAt: old }, noon)[0].type).toBe("stale");
  expect(candidates({ ...due, dueAt: undefined, status: "Doing", updatedAt: old }, noon)[0].type).toBe("stale");
  expect(candidates({ ...due, dueAt: undefined, status: "To Do", updatedAt: old }, noon)).toEqual([]);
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

test("evaluate: chỉ số dao động quanh ngưỡng không báo lặp", () => {
  const disk = (status: string): Item => ({ source: "machine", kind: "machine.disk", id: "disk", title: "đĩa", url: "", waitingOn: "me", status, updatedAt: noon });
  let st = evaluate([disk("warn")], seeded, noon).next;
  let fired = 0;
  for (let i = 1; i <= 6; i++) {
    const r = evaluate(i % 2 ? [] : [disk("warn")], st, noon + i * 15 * 60_000);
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

test("machine: warn bị hoãn ban đêm, crit vẫn báo", () => {
  const m = (status: string): Item => ({ source: "machine", kind: "machine.disk", id: "disk", title: "đĩa", url: "", waitingOn: "me", status, updatedAt: night });
  expect(evaluate([m("warn")], seeded, night).fire).toEqual([]);
  expect(evaluate([m("crit")], seeded, night).fire.map((a) => a.type)).toEqual(["machine"]);
});

const WD = [1, 2, 3, 4, 5];
const sat = new Date(2026, 9, 3, 9, 0).getTime(); // T7 09:00
const mon = new Date(2026, 9, 5, 9, 0).getTime(); // T2 09:00
const staleMr: Item = { ...base, source: "gitlab", kind: "mr.mine", id: "348!370", updatedAt: noon - 5 * 86400_000 };

test("isOffDay: T7/CN nghỉ, T2 làm", () => {
  expect(isOffDay(sat, WD)).toBe(true);
  expect(isOffDay(mon, WD)).toBe(false);
});

test("ngày nghỉ: hoãn MR im, nhưng pipeline fail vẫn báo; sang T2 mới báo MR", () => {
  const r = evaluate([staleMr, pipe], seeded, sat, { workdays: WD });
  expect(r.fire.map((a) => a.type)).toEqual(["pipeline"]);
  expect(evaluate([staleMr], r.next, mon, { workdays: WD }).fire.map((a) => a.type)).toEqual(["stale"]);
});

test("nguồn lấy lỗi: giữ khoá quá cooldown → MR hiện lại không thành cảnh báo mới", () => {
  const r1 = evaluate([staleMr], seeded, mon, { workdays: WD });
  expect(r1.fire).toHaveLength(1);
  const later = mon + COOLDOWN_MS + 3600_000;
  const r2 = evaluate([], r1.next, later, { failed: ["gitlab"], workdays: WD }); // GitLab lỗi 1 nhịp
  expect(Object.keys(r2.next.keys)).toEqual(["gitlab:348!370:stale"]);
  expect(evaluate([staleMr], r2.next, later + 900_000, { workdays: WD }).fire).toEqual([]);
});
