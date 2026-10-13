import { expect, test } from "bun:test";
import { JOBS } from "./launchd.ts";

test("launchd không còn job daily report, brief vẫn chạy 08:30 T2–T6", () => {
  const names = JOBS.map((j) => j.name);
  expect(names).not.toContain("report");
  expect(names).toContain("brief");
  expect(names).toContain("snapshot");
  const brief = JOBS.find((j) => j.name === "brief")!;
  expect(brief.calendar).toEqual([1, 2, 3, 4, 5].map((Weekday) => ({ Minute: 30, Hour: 8, Weekday })));
});
