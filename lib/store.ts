// Lưu trạng thái task vào data/tasks.json (gitignored).

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";

const DATA_PATH =
  process.env.ELON_TASKS_PATH ||
  `${process.env.HOME}/Desktop/sources/ceo-brain/tools/slack-elon-bot/data/tasks.json`;

export type Lane = "FOLLOW_UP" | "REMIND_ME" | "ACTION_NOW" | "QUESTION" | "IGNORE";

export interface Task {
  id: string; // `${channel}:${ts}`
  channel: string;
  ts: string;
  permalink: string;
  lane: Lane;
  content: string;
  assignees: { id: string; name: string }[];
  createdMs: number;
  deadlineMs: number;
  deadlineLabel: string;
  deadlineConfidence: "explicit" | "inferred" | "none";
  needsDeadline: boolean; // chờ Sam trả lời hạn (tạm chưa nhắc mốc)
  deadlineAskedAt?: number; // epoch ms lúc elon hỏi hạn (đếm 6h → default +2 ngày)
  deadlineReplyChecked?: string; // ts reply cuối đã thử parse hạn (tránh parse lại)
  modelOverride?: "opus";
  remindersSent: string[]; // "80" | "100" | "120"
  status: "open" | "done" | "ignored";
  doneReason?: string; // reaction | thread-comment | executed | ignored | route-error | default-deadline
  doneAt?: string;
  addedAt: string;
}

export interface Store {
  version: number;
  seeded?: boolean; // đã backfill mention lịch sử chưa (chống burst lúc deploy)
  tasks: Record<string, Task>;
}

export function load(): Store {
  if (!existsSync(DATA_PATH)) return { version: 1, tasks: {} };
  try {
    return JSON.parse(readFileSync(DATA_PATH, "utf-8"));
  } catch {
    return { version: 1, tasks: {} };
  }
}

export function save(s: Store): void {
  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(DATA_PATH, JSON.stringify(s, null, 2));
}

export function openTasks(s: Store): Task[] {
  return Object.values(s.tasks).filter((t) => t.status === "open");
}
