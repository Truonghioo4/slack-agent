// Nguồn Slack cho snapshot — việc đang chờ CHỦ trả lời (đọc bằng xoxp của chủ, chỉ đọc):
//   dm.unanswered : DM/nhóm DM mà tin cuối là của người khác
//   mention       : người khác mention chủ, chủ chưa nói gì trong thread đó sau đó
// Chỉ dùng search.messages (3 lượt), không conversations.replies.
// Loại: tin của bot, kênh digest/DM với bot (bot tự mention chủ trong mọi tin báo).

import { slackRead, OWNER_UID, BOT_UID, DIGEST_CHANNEL, OWNER_DM } from "../slack.ts";
import { clip, type Item } from "./types.ts";

const LOOKBACK_DAYS = 2;

export interface Match {
  channel: { id: string; name?: string; is_im?: boolean; is_mpim?: boolean };
  user?: string;
  username?: string;
  ts: string;
  text?: string;
  permalink?: string;
}


const ms = (ts: string) => Math.round(parseFloat(ts) * 1000);
const skipChannel = (id: string) => id === DIGEST_CHANNEL || id === OWNER_DM;

/** thread_ts nằm trong permalink của tin reply (`?thread_ts=…`); tin top-level thì không có. */
export function threadOf(m: Match): string | undefined {
  return /[?&]thread_ts=(\d+\.\d+)/.exec(m.permalink ?? "")?.[1];
}

/** DM mà tin CUỐI (trong cửa sổ search) là của người khác → đang chờ chủ. */
export function dmUnanswered(matches: Match[], owner: string, bot: string): Item[] {
  const last = new Map<string, Match>();
  for (const m of matches) {
    if (!(m.channel.is_im || m.channel.is_mpim) || skipChannel(m.channel.id) || threadOf(m)) continue;
    const cur = last.get(m.channel.id);
    if (!cur || parseFloat(m.ts) > parseFloat(cur.ts)) last.set(m.channel.id, m);
  }
  return [...last.values()]
    .filter((m) => m.user && m.user !== owner && m.user !== bot)
    .map((m) => ({
      source: "slack" as const,
      kind: "dm.unanswered",
      id: `${m.channel.id}:${m.ts}`,
      title: `DM từ <@${m.user}>`,
      url: m.permalink ?? "",
      channel: m.channel.id,
      from: m.user,
      waitingOn: "me",
      updatedAt: ms(m.ts),
      excerpt: clip(m.text),
    }));
}

function afterClause(): string {
  const d = new Date(Date.now() - LOOKBACK_DAYS * 86400_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return ` after:${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function search(query: string): Promise<Match[]> {
  const out: Match[] = [];
  for (let page = 1; page <= 3; page++) {
    const j = await slackRead("search.messages", { query, count: "100", sort: "timestamp", page: String(page) });
    if (!j.ok) throw new Error(`search.messages: ${j.error}`);
    out.push(...(j.messages?.matches ?? []));
    if (page >= (j.messages?.pagination?.page_count ?? 1)) break;
  }
  return out;
}

export async function collectSlack(): Promise<Item[]> {
  const after = afterClause();
  const [dms, mentions, own] = await Promise.all([
    search(`is:dm${after}`),
    search(`<@${OWNER_UID}>${after}`),
    search(`from:<@${OWNER_UID}>${after}`),
  ]);
  const items = dmUnanswered(dms, OWNER_UID, BOT_UID);

  // Mention đang chờ chủ: chủ CHƯA nói gì trong cùng thread sau lúc bị mention — suy ra từ search
  // `from:chủ`, không đọc conversations.replies (app của workspace chỉ ~1 lần/phút, đo 2026-10-01).
  // Reply mới trong thread chủ đã tham gia (không mention) do job `mentions` lo — không lặp ở đây.
  const ownerLast = new Map<string, number>();
  for (const m of own) {
    const key = `${m.channel.id}:${threadOf(m) ?? m.ts}`;
    ownerLast.set(key, Math.max(ownerLast.get(key) ?? 0, parseFloat(m.ts)));
  }
  const seen = new Set<string>();
  for (const m of mentions) {
    if (skipChannel(m.channel.id) || !m.user || m.user === OWNER_UID || m.user === BOT_UID) continue;
    const root = threadOf(m) ?? m.ts;
    const key = `${m.channel.id}:${root}`;
    if (seen.has(key) || (ownerLast.get(key) ?? 0) > parseFloat(m.ts)) continue;
    seen.add(key);
    items.push({
      source: "slack",
      kind: "mention",
      id: key,
      title: `<@${m.user}> nhắc tới anh`,
      url: m.permalink ?? "",
      channel: m.channel.id,
      threadTs: root,
      from: m.user,
      waitingOn: "me",
      updatedAt: Math.round(parseFloat(m.ts) * 1000),
      excerpt: clip(m.text),
    });
  }
  return items;
}
