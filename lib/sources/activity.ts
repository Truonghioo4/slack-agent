// Việc chủ ĐÃ LÀM trong ngày — nguồn cho daily report (mục completed/running/evidence).
// GitLab: events của chính chủ (push, mở/merge MR, comment review). Jira: task chủ đổi status hôm nay.

import { getSecrets } from "../secrets.ts";
import { clip } from "./types.ts";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export interface Activity {
  gitlab: { action: string; target: string; ref?: string; at: string }[];
  jira: { key: string; summary: string; status: string; url: string }[];
  errors: string[];
}

function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Event GitLab → 1 dòng gọn. Bỏ event không nói lên tiến độ. */
export function eventLine(e: any): { action: string; target: string; ref?: string; at: string } | null {
  const action: string = e.action_name ?? "";
  if (!/pushed|opened|accepted|merged|commented|approved/.test(action)) return null;
  return {
    action,
    target: clip(e.target_title ?? e.push_data?.commit_title ?? e.target_type ?? "", 120),
    ref: e.push_data?.ref,
    at: e.created_at,
  };
}

export async function collectActivity(now = new Date()): Promise<Activity> {
  const out: Activity = { gitlab: [], jira: [], errors: [] };
  const s = getSecrets();
  const yesterday = ymd(new Date(now.getTime() - 86400_000)); // `after` của GitLab là ngày, không gồm chính ngày đó
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  try {
    const base = s.GITLAB_API_BASE.replace(/\/$/, "");
    const h = { "PRIVATE-TOKEN": s.GITLAB_TOKEN };
    const me: any = await (await fetch(`${base}/user`, { headers: h, signal: AbortSignal.timeout(30_000) })).json();
    const r = await fetch(`${base}/users/${me.id}/events?after=${yesterday}&per_page=100`, { headers: h, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    for (const e of await r.json()) {
      if (Date.parse(e.created_at) < startToday) continue;
      const l = eventLine(e);
      if (l) out.gitlab.push(l);
    }
  } catch (e) {
    out.errors.push(`gitlab: ${(e as Error).message}`);
  }
  try {
    const q = new URLSearchParams({ jql: "status changed BY currentUser() DURING (startOfDay(), now())", fields: "summary,status", maxResults: "50" });
    const r = await fetch(`${s.JIRA_BASE_URL}/rest/api/2/search?${q}`, { headers: { Authorization: `Bearer ${s.JIRA_PAT}`, "User-Agent": UA }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j: any = await r.json();
    out.jira = (j.issues ?? []).map((i: any) => ({
      key: i.key,
      summary: clip(i.fields?.summary, 120),
      status: i.fields?.status?.name ?? "",
      url: `${s.JIRA_BASE_URL.replace(/\/$/, "")}/browse/${i.key}`,
    }));
  } catch (e) {
    out.errors.push(`jira: ${(e as Error).message}`);
  }
  return out;
}
