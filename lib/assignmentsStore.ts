// data/assignments.json (gitignored) — việc chủ GIAO kèm hạn, để nhắc hộ sau 24h im lặng.
// Khác lib/store.ts (task do chủ mention bot nhờ theo dõi): ở đây chủ KHÔNG nhờ gì cả,
// bot tự đọc message chủ viết rồi tự nhắc — nên mỗi việc chỉ nhắc ĐÚNG 1 LẦN.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";
import { loadConfig } from "./config.ts";

const DATA_PATH =
  process.env.BOT_ASSIGNMENTS_PATH ||
  process.env.ELON_ASSIGNMENTS_PATH ||
  `${loadConfig().paths.dataDir}/assignments.json`;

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
  draft?: string; // câu nhắc đã soạn — đi qua lib/drafts.ts, chủ duyệt mới gửi
  dryRun?: boolean; // field cũ (thời dry-run 7 ngày), giữ để đọc được data cũ
}

export interface AssignState {
  version: number;
  seeded?: boolean;
  lastCheckedTs: string; // ts message chủ viết mới nhất đã chấm "có phải giao việc không"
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
