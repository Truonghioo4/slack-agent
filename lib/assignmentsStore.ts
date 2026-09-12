// data/assignments.json (gitignored) — việc Sam GIAO kèm hạn, để nhắc hộ sau 24h im lặng.
// Khác lib/store.ts (task do Sam mention @elon nhờ theo dõi): ở đây Sam KHÔNG nhờ gì cả,
// elon tự đọc message Sam viết rồi tự nhắc — nên mỗi việc chỉ nhắc ĐÚNG 1 LẦN.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";

const DATA_PATH =
  process.env.ELON_ASSIGNMENTS_PATH ||
  `${process.env.HOME}/Desktop/sources/ceo-brain/tools/slack-elon-bot/data/assignments.json`;

export interface Assignment {
  id: string; // `${channel}:${ts}`
  channel: string;
  channelName: string;
  ts: string;
  permalink: string;
  content: string; // tóm tắt việc (Haiku)
  assignees: string[]; // tên người được giao, best-effort
  deadline: string | null;
  createdMs: number;
  status: "open" | "replied" | "nudged";
  nudgedAt?: string;
  draft?: string; // câu nhắc — tuần đầu dry-run thì chỉ lưu + cho Sam xem, không gửi
  dryRun?: boolean;
}

export interface AssignState {
  version: number;
  seeded?: boolean;
  lastCheckedTs: string; // ts message Sam viết mới nhất đã chấm "có phải giao việc không"
  items: Record<string, Assignment>;
}

const EMPTY: AssignState = { version: 1, lastCheckedTs: "0", items: {} };

export function load(): AssignState {
  if (!existsSync(DATA_PATH)) return { ...EMPTY, items: {} };
  try {
    return { ...EMPTY, ...JSON.parse(readFileSync(DATA_PATH, "utf-8")) };
  } catch {
    return { ...EMPTY, items: {} };
  }
}

export function save(s: AssignState): void {
  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(DATA_PATH, JSON.stringify(s, null, 2));
}

export function openAssignments(s: AssignState): Assignment[] {
  return Object.values(s.items).filter((a) => a.status === "open");
}

/** Cửa an toàn: 7 ngày đầu sau deploy chỉ soạn nháp + cho Sam xem, KHÔNG nhắn ra ngoài.
 *  Qua mốc này là tự gửi thật, không cần bật tay. */
export const NUDGE_LIVE_FROM_MS = new Date("2026-09-19T08:30:00+07:00").getTime();
export function nudgeIsLive(nowMs: number): boolean {
  if (process.env.ELON_NUDGE_LIVE === "1") return true;
  if (process.env.ELON_NUDGE_LIVE === "0") return false;
  return nowMs >= NUDGE_LIVE_FROM_MS;
}
