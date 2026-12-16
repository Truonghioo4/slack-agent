// Nguồn Jira cho snapshot — task chưa xong giao cho chủ. Jira SERVER 9.16 (không phải Cloud):
// Bearer PAT, và GET bắt buộc User-Agent trình duyệt (UA mặc định → 403 Cloudflare `1010`, không
// phải token sai). Lọc theo STATUS, không theo resolution: SB hay để Unresolved cả khi đã Done.
// SB không có field SLA (Time to resolution… là của JSM, rỗng trên SB) → SLA suy ra, xem slaPct().

import { getSecrets } from "../secrets.ts";
import { clip, type Item } from "./types.ts";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const JQL = "assignee = currentUser() AND status not in (Done, Archived) ORDER BY priority DESC, updated DESC";

/** Luồng SB: status nào bóng đang ở chân chủ, status nào đang chờ người khác (test/review/release).
 *  Không tách thì "Waiting To Test" 2 tuần (tester chưa tới) bị tính là chủ trễ SLA 700%. */
const OWNER_ACTIVE = new Set(["Doing", "In Progress"]);
const WAITING_OTHERS: Record<string, string> = {
  "Waiting To Test": "tester",
  "Test Staging": "tester",
  "Testing Production": "tester",
  "QA/QC": "tester",
  "Waiting For Review": "reviewer",
  Reviewing: "reviewer",
  "Review Done": "release",
  "Waiting To Live": "release",
};

/** Ngưỡng SLA (ngày làm việc ở status Doing) khi issue không có duedate. */
export const SLA_DAYS: Record<string, number> = { Highest: 1, Blocker: 1, High: 2, Medium: 3, Low: 5, Lowest: 5 };

/** Số ngày làm việc (T2–T6) giữa 2 mốc, tính lẻ theo giờ. */
export function businessDays(fromMs: number, toMs: number): number {
  if (toMs <= fromMs) return 0;
  let days = 0;
  const step = 3600_000;
  for (let t = fromMs; t < toMs; t += step) {
    const wd = new Date(t).getDay();
    if (wd !== 0 && wd !== 6) days += Math.min(step, toMs - t) / 86400_000;
  }
  return days;
}

/** % SLA đã dùng: có duedate → theo khoảng created→due; không có → chỉ tính khi chủ ĐANG làm (Doing):
 *  ngày ở status / ngưỡng priority. Còn lại (To Do không hạn, đang chờ người khác) → undefined. */
export function slaPct(
  o: { createdMs: number; dueMs?: number; statusSinceMs: number; priority?: string; status?: string },
  now: number
): number | undefined {
  if (o.dueMs) {
    const total = Math.max(o.dueMs - o.createdMs, 3600_000);
    return Math.round(((now - o.createdMs) / total) * 100);
  }
  if (!OWNER_ACTIVE.has(o.status ?? "")) return undefined;
  const limit = SLA_DAYS[o.priority ?? ""] ?? SLA_DAYS.Medium;
  return Math.round((businessDays(o.statusSinceMs, now) / limit) * 100);
}

/** Mốc vào status hiện tại: lần đổi status cuối trong changelog, không có thì lúc tạo. */
export function statusSince(issue: any): number {
  const created = Date.parse(issue.fields?.created) || Date.now();
  let last = created;
  for (const h of issue.changelog?.histories ?? []) {
    if ((h.items ?? []).some((it: any) => it.field === "status")) last = Math.max(last, Date.parse(h.created) || 0);
  }
  return last;
}

export function toItem(issue: any, base: string, now = Date.now()): Item {
  const f = issue.fields ?? {};
  const dueMs = f.duedate ? Date.parse(`${f.duedate}T17:30:00+07:00`) : undefined;
  const createdMs = Date.parse(f.created) || now;
  const since = statusSince(issue);
  const blockedBy = (f.issuelinks ?? []).filter((l: any) => /block/i.test(l.type?.inward ?? "") && l.inwardIssue).map((l: any) => l.inwardIssue.key);
  return {
    source: "jira",
    kind: "issue.assigned",
    id: issue.key,
    title: `${issue.key} ${f.summary ?? ""}`.trim(),
    url: `${base.replace(/\/$/, "")}/browse/${issue.key}`,
    waitingOn: blockedBy.length ? `blocked by ${blockedBy.join(", ")}` : WAITING_OTHERS[f.status?.name] ?? "me",
    dueAt: dueMs,
    slaPct: slaPct({ createdMs, dueMs, statusSinceMs: since, priority: f.priority?.name, status: f.status?.name }, now),
    priority: f.priority?.name,
    status: f.status?.name,
    updatedAt: Date.parse(f.updated) || since,
    statusSince: since,
    excerpt: clip(f.description, 300),
  };
}

export async function collectJira(): Promise<Item[]> {
  const { JIRA_BASE_URL: base, JIRA_PAT: pat } = getSecrets();
  if (!base || !pat) throw new Error("thiếu JIRA_BASE_URL/JIRA_PAT");
  const q = new URLSearchParams({
    jql: JQL,
    maxResults: "50",
    fields: "summary,status,priority,duedate,updated,created,issuelinks,description",
    expand: "changelog",
  });
  const r = await fetch(`${base}/rest/api/2/search?${q}`, { headers: { Authorization: `Bearer ${pat}`, "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`Jira HTTP ${r.status}: ${clip(await r.text(), 80)}`);
  const j: any = await r.json();
  const now = Date.now();
  return (j.issues ?? []).map((i: any) => toItem(i, base, now));
}
