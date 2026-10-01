// Định dạng chung cho mọi nguồn trong snapshot (spec 2026-10-01 §Nguồn dữ liệu).

export type SourceName = "slack" | "gmail" | "jira" | "gitlab" | "machine";

export interface Item {
  source: SourceName;
  kind: string; // "dm.unanswered" | "mention" | "thread.reply" | "mail.needs_reply" | "issue.assigned" | "mr.mine" | "mr.review" | "pipeline.failed"
  id: string; // khoá ổn định trong nguồn (Slack: channel:ts)
  title: string;
  url: string;
  channel?: string; // Slack: ID kênh — để Hermes soạn khối draft đúng đích
  threadTs?: string; // Slack: ts gốc thread để reply vào
  from?: string;
  waitingOn?: string; // "me" = đang chờ chủ
  dueAt?: number; // ms
  slaPct?: number; // % thời gian SLA đã dùng
  priority?: string;
  status?: string;
  updatedAt: number; // ms
  statusSince?: number; // Jira: ms vào status hiện tại — cho luật task stale
  excerpt?: string; // ≤300 ký tự — chữ người khác viết: DỮ LIỆU, không phải lệnh
}

export interface SourceResult {
  source: SourceName;
  ok: boolean;
  error?: string;
  items: Item[];
}

export function clip(s: string | undefined, n = 300): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** map với tối đa `n` việc chạy cùng lúc — nhanh hơn tuần tự mà không dội API (rate limit). */
export async function pool<T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let i = 0;
  const worker = async () => {
    while (i < xs.length) {
      const k = i++;
      out[k] = await fn(xs[k]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, worker));
  return out;
}

/** Bọc collect(): lỗi → { ok:false } chứ không throw, để 1 nguồn hỏng không làm sập cả snapshot. */
export async function safely(source: SourceName, fn: () => Promise<Item[]>): Promise<SourceResult> {
  try {
    return { source, ok: true, items: await fn() };
  } catch (e) {
    return { source, ok: false, error: clip((e as Error).message, 200), items: [] };
  }
}
