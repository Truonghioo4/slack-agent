// Nguồn GitLab cho snapshot (gitlab.example.com, header PRIVATE-TOKEN) — chỉ đọc:
//   mr.mine         : MR chủ mở (kèm trạng thái pipeline, discussion chưa resolve)
//   mr.review       : MR người khác nhờ chủ review
//   pipeline.failed : pipeline mới nhất của MR chủ đang failed

import { getSecrets } from "../secrets.ts";
import { clip, type Item } from "./types.ts";

async function gl(path: string): Promise<any> {
  const { GITLAB_API_BASE: base, GITLAB_TOKEN: token } = getSecrets();
  if (!base || !token) throw new Error("thiếu GITLAB_API_BASE/GITLAB_TOKEN");
  const r = await fetch(`${base.replace(/\/$/, "")}${path}`, { headers: { "PRIVATE-TOKEN": token }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`GitLab ${path.split("?")[0]} HTTP ${r.status}`);
  return r.json();
}

export function mrItems(mr: any, kind: "mr.mine" | "mr.review"): Item[] {
  const pipe = mr.head_pipeline?.status as string | undefined;
  const ref = `${mr.references?.full ?? `!${mr.iid}`}`;
  const notes: string[] = [];
  if (mr.draft || mr.work_in_progress) notes.push("draft");
  if (pipe) notes.push(`pipeline ${pipe}`);
  if (mr.blocking_discussions_resolved === false) notes.push("còn discussion chưa resolve");
  if (mr.has_conflicts) notes.push("conflict");
  const base: Item = {
    source: "gitlab",
    kind,
    id: `${mr.project_id}!${mr.iid}`,
    title: `${ref} ${mr.title ?? ""}`.trim(),
    url: mr.web_url,
    from: mr.author?.username,
    waitingOn: kind === "mr.review" ? "me" : mr.blocking_discussions_resolved === false || pipe === "failed" ? "me" : "reviewer",
    status: notes.join(" · ") || "open",
    updatedAt: Date.parse(mr.updated_at) || Date.now(),
    excerpt: clip(mr.description, 200),
  };
  const out = [base];
  if (kind === "mr.mine" && pipe === "failed")
    out.push({
      ...base,
      kind: "pipeline.failed",
      id: `${base.id}#${mr.head_pipeline.id}`,
      title: `pipeline fail — ${base.title}`,
      url: mr.head_pipeline.web_url ?? mr.web_url,
      waitingOn: "me",
      updatedAt: Date.parse(mr.head_pipeline.updated_at) || base.updatedAt,
    });
  return out;
}

export async function collectGitlab(): Promise<Item[]> {
  const me = await gl("/user");
  const [mine, review] = await Promise.all([
    gl("/merge_requests?scope=created_by_me&state=opened&per_page=50"),
    gl(`/merge_requests?scope=all&state=opened&reviewer_username=${encodeURIComponent(me.username)}&per_page=50`),
  ]);
  const items: Item[] = [];
  // list không kèm head_pipeline → lấy chi tiết từng MR (số MR mở của 1 người nhỏ, 15'/lần là ổn)
  for (const m of mine) items.push(...mrItems(await gl(`/projects/${m.project_id}/merge_requests/${m.iid}`), "mr.mine"));
  for (const m of review) if (m.author?.username !== me.username) items.push(...mrItems(m, "mr.review"));
  return items;
}
