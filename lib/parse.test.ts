import { test, expect } from "bun:test";
import { parseTask, thresholds } from "./parse";

const ELON = "<@U0B7DNBLD8R>";
const created = new Date(2026, 6, 20, 9, 0, 0).getTime(); // 20/07/2026 09:00

test("parse deadline dd/mm (default năm hiện tại) + assignee", () => {
  const t = parseTask(`${ELON} <@U04RG72DHCH> khai báo apps theo key. Deadline: 30/07`, created);
  expect(t).not.toBeNull();
  expect(t!.assigneeIds).toEqual(["U04RG72DHCH"]);
  expect(t!.deadlineLabel).toBe("30/07/2026 18:00");
  expect(t!.content).toContain("khai báo apps");
  expect(t!.content).not.toContain("U0B7DNBLD8R");
  expect(t!.content.toLowerCase()).not.toContain("deadline");
});

test("parse deadline dd/mm/YYYY", () => {
  const t = parseTask(`làm báo cáo ${ELON} Deadline: 05/08/2026`, created);
  expect(t!.deadlineLabel).toBe("05/08/2026 18:00");
});

test("deadline dd/mm/YY (2 chữ số)", () => {
  const t = parseTask(`${ELON} việc x deadline:1/9/26`, created);
  expect(t!.deadlineLabel).toBe("01/09/2026 18:00");
});

test("không có deadline → null", () => {
  expect(parseTask(`${ELON} nhắc anh việc này nhé`, created)).toBeNull();
});

test("nhiều assignee, loại trùng + loại elon", () => {
  const t = parseTask(`${ELON} ${ELON} <@U111> <@U222> <@U111> Deadline: 12/12`, created);
  expect(t!.assigneeIds).toEqual(["U111", "U222"]);
});

test("thresholds 80/100/120 đúng tỉ lệ", () => {
  const dl = created + 10 * 86400000; // 10 ngày sau
  const th = thresholds(created, dl);
  expect(th.t80).toBe(created + 8 * 86400000);
  expect(th.t100).toBe(dl);
  expect(th.t120).toBe(dl + 2 * 86400000);
});

test("deadline <= lúc tạo → coi như quá hạn ngay", () => {
  const th = thresholds(created, created - 1000);
  expect(th.t80).toBe(th.t100);
  expect(th.t100).toBe(th.t120);
});
