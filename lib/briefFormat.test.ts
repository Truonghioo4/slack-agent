import { describe, expect, test } from "bun:test";
import * as briefFormat from "./briefFormat.ts";
import { BRIEF_SECTIONS, hasAllSections, templateBrief, teamVisible } from "./briefFormat.ts";

const snap = {
  at: 0,
  sources: [
    { source: "jira", ok: true, items: [{ source: "jira", kind: "issue.assigned", id: "SB-1", title: "Sửa lỗi", url: "u", status: "Doing", waitingOn: "me", updatedAt: 0 }] },
    { source: "gitlab", ok: true, items: [{ source: "gitlab", kind: "mr.mine", id: "!1", title: "MR 1", url: "m", status: "opened", updatedAt: 0 }] },
    { source: "gmail", ok: true, items: [{ source: "gmail", kind: "mail.needs_reply", id: "m1", title: "mail riêng", url: "", waitingOn: "me", updatedAt: 0 }] },
  ],
} as any;

describe("daily report đã gỡ", () => {
  test("briefFormat không còn export khung/prompt của report", () => {
    for (const name of ["templateReport", "reportPrompt", "REPORT_SECTIONS"]) expect(briefFormat).not.toHaveProperty(name);
  });
});

describe("morning brief vẫn giữ", () => {
  test("template đủ 6 mục, có cả việc riêng của chủ", () => {
    const text = templateBrief(snap, 0);
    expect(text).toContain("Morning brief");
    expect(hasAllSections(text, BRIEF_SECTIONS)).toBe(true);
    expect(text).toContain("mail riêng");
  });
});

describe("teamVisible (guest work.json dùng)", () => {
  test("chỉ còn Jira + GitLab", () => {
    expect(teamVisible(snap).sources.map((r: any) => r.source)).toEqual(["jira", "gitlab"]);
  });
});
