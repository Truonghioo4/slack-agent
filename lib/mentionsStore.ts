// Lưu trạng thái watch mention/reply @Sam vào data/mentions.json (gitignored).
// Tách riêng khỏi lib/store.ts (tasks FOLLOW_UP/REMIND_ME) — namespace khác, không đụng nhau.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";

const DATA_PATH =
  process.env.ELON_MENTIONS_PATH ||
  `${process.env.HOME}/Desktop/sources/ceo-brain/tools/slack-elon-bot/data/mentions.json`;

export interface ChannelWideItem {
  channel: string;
  channelName: string;
  ts: string;
  user: string;
  userName: string;
  text: string;
  permalink: string;
  kind: "mention" | "reply";
}

/** Message Sam viết đang được theo dõi chờ ai đó reply. */
export interface WatchedRoot {
  channel: string;
  ts: string; // ts message Sam viết (dùng làm root cho conversations.replies — xem caveat trong README)
  lastCheckedTs: string; // reply mới nhất đã xét (init = ts gốc)
}

export interface MentionsState {
  version: number;
  seeded?: boolean; // first-run guard, giống lib/store.ts — chặn burst lịch sử lúc deploy
  lastMentionTs: string; // ts message-mention-Sam mới nhất đã xử lý
  lastOwnMsgTs: string; // ts message Sam viết mới nhất đã dùng để dò root cần theo dõi
  watchedRoots: WatchedRoot[];
  channelWideBuffer: ChannelWideItem[]; // gom <!channel> broadcast, flush 1 lần/ngày ở digest 08:45
}

const EMPTY: MentionsState = {
  version: 1,
  lastMentionTs: "0",
  lastOwnMsgTs: "0",
  watchedRoots: [],
  channelWideBuffer: [],
};

export function load(): MentionsState {
  if (!existsSync(DATA_PATH)) return { ...EMPTY };
  try {
    return { ...EMPTY, ...JSON.parse(readFileSync(DATA_PATH, "utf-8")) };
  } catch {
    return { ...EMPTY };
  }
}

export function save(s: MentionsState): void {
  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(DATA_PATH, JSON.stringify(s, null, 2));
}

/** Root quá 24h kể từ ts gốc → thôi theo dõi (chặn state + số lượt gọi conversations.replies phình vô hạn). */
export const ROOT_TTL_MS = 24 * 3600_000;
export function pruneRoots(roots: WatchedRoot[], nowMs: number): WatchedRoot[] {
  return roots.filter((r) => nowMs - Math.round(parseFloat(r.ts) * 1000) <= ROOT_TTL_MS);
}

/** true nếu text có broadcast <!channel> — bundle vào digest 1 ngày/lần thay vì báo ngay mỗi 30'. */
export function isChannelWide(text: string): boolean {
  return text.includes("<!channel>");
}
