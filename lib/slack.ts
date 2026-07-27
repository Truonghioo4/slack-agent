#!/usr/bin/env bun
// Slack client cho elon follow-up bot.
// - user_token (Sam): search.messages, reactions.get, conversations.replies, chat.getPermalink, users.info
// - bot_token (elon): chat.postMessage vào DM Sam
// user_token tự refresh khi hết hạn (port từ slack-digest/pull-messages.ts).

import { readFileSync, writeFileSync } from "fs";

const KEYS_PATH =
  process.env.AG_KEYS_PATH || `${process.env.HOME}/Desktop/sources/ceo-brain/private/ag_keys.json`;

export const ELON_UID = "U0B7DNBLD8R"; // @elon (bot user)
export const SAM_UID = "US59J9CRM"; // Sam
export const SAM_DM = "D0B891RD22U"; // DM Sam ↔ elon

const keys = JSON.parse(readFileSync(KEYS_PATH, "utf-8"));
let USER_TOKEN: string = keys.slack_elon_bot.user_token;
const BOT_TOKEN: string = keys.slack_elon_bot.bot_token;

async function refreshUserToken(): Promise<void> {
  const k = keys.slack_elon_bot;
  if (!k.refresh_token) throw new Error("No refresh_token cho slack_elon_bot — cần re-auth bot.");
  const basic = Buffer.from(`${k.client_id}:${k.client_secret}`).toString("base64");
  const r = await fetch("https://slack.com/api/oauth.v2.access", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: k.refresh_token }),
  });
  const j: any = await r.json();
  if (!j.ok) throw new Error(`Refresh user_token failed: ${j.error}`);
  USER_TOKEN = j.access_token;
  keys.slack_elon_bot.user_token = j.access_token;
  if (j.refresh_token) keys.slack_elon_bot.refresh_token = j.refresh_token;
  writeFileSync(KEYS_PATH, JSON.stringify(keys, null, 2));
  console.log("[token] user_token refreshed");
}

type Params = Record<string, string>;

async function call(
  token: "user" | "bot",
  method: string,
  params: Params,
  opts: { post?: boolean } = {},
  retries = 5
): Promise<any> {
  for (let i = 0; i < retries; i++) {
    const bearer = token === "user" ? USER_TOKEN : BOT_TOKEN;
    let r: Response;
    if (opts.post) {
      r = await fetch(`https://slack.com/api/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${bearer}` },
        body: JSON.stringify(params),
      });
    } else {
      r = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, {
        headers: { Authorization: `Bearer ${bearer}` },
      });
    }
    if (r.status === 429) {
      await Bun.sleep(parseInt(r.headers.get("retry-after") || "5") * 1000);
      continue;
    }
    const j: any = await r.json();
    if (j.ok) return j;
    if (j.error === "ratelimited") {
      await Bun.sleep(5000);
      continue;
    }
    if (token === "user" && (j.error === "invalid_auth" || j.error === "token_expired")) {
      await refreshUserToken();
      continue;
    }
    return j; // trả error cho caller xử lý
  }
  throw new Error(`Slack ${method} failed sau ${retries} lần`);
}

// ---- Reads (user_token) ----

export interface SearchMatch {
  channelId: string;
  channelName: string;
  ts: string;
  user: string;
  text: string;
  permalink?: string;
  context?: string; // message xung quanh (previous/next) để router hiểu ngữ cảnh
}

/** Tìm mọi message mention @elon do Sam viết trong 7 ngày qua. */
export async function searchElonMentions(): Promise<SearchMatch[]> {
  const out: SearchMatch[] = [];
  let page = 1;
  for (; page <= 5; page++) {
    const j = await call("user", "search.messages", {
      query: `<@${ELON_UID}> from:<@${SAM_UID}>`,
      count: "100",
      sort: "timestamp",
      page: String(page),
    });
    if (!j.ok) break;
    for (const m of j.messages?.matches ?? []) {
      const ctx = [m.previous_2?.text, m.previous?.text, m.next?.text, m.next_2?.text]
        .filter(Boolean)
        .join("\n");
      out.push({
        channelId: m.channel?.id,
        channelName: m.channel?.name || m.channel?.id,
        ts: m.ts,
        user: m.user,
        text: m.text ?? "",
        permalink: m.permalink,
        context: ctx || undefined,
      });
    }
    const pg = j.messages?.pagination;
    if (!pg || page >= (pg.page_count || 1)) break;
  }
  return out;
}

/** true nếu Sam đã thả reaction bất kỳ lên message gốc. */
export async function samReacted(channel: string, ts: string): Promise<boolean> {
  const j = await call("user", "reactions.get", { channel, timestamp: ts, full: "true" });
  if (!j.ok) return false;
  const reactions = j.message?.reactions ?? [];
  return reactions.some((rx: any) => (rx.users ?? []).includes(SAM_UID));
}

export interface ThreadReply {
  ts: string;
  text: string;
}

/** Các reply CỦA SAM trong thread của message gốc (bỏ chính message gốc). */
export async function samThreadReplies(channel: string, ts: string): Promise<ThreadReply[]> {
  const j = await call("user", "conversations.replies", { channel, ts, limit: "50" });
  if (!j.ok) return [];
  return (j.messages ?? [])
    .filter((m: any) => m.ts !== ts && m.user === SAM_UID && m.text)
    .map((m: any) => ({ ts: m.ts, text: m.text as string }));
}

/** Reply đóng task: Sam nói done/xong/finish + có mention @elon. */
export function isDoneReply(text: string): boolean {
  const kw = /\b(done|finish|finished)\b|xong|hoàn thành/i;
  return kw.test(text) && text.includes(`<@${ELON_UID}>`);
}

export async function getPermalink(channel: string, ts: string): Promise<string> {
  const j = await call("user", "chat.getPermalink", { channel, message_ts: ts });
  return j.ok ? j.permalink : `https://avadaio.slack.com/archives/${channel}/p${ts.replace(".", "")}`;
}

const userCache = new Map<string, string>();
export async function userName(id: string): Promise<string> {
  if (userCache.has(id)) return userCache.get(id)!;
  const j = await call("user", "users.info", { user: id });
  const name = j.ok
    ? j.user?.profile?.display_name || j.user?.real_name || j.user?.name || id
    : id;
  userCache.set(id, name);
  return name;
}

// ---- Writes (bot_token) ----

export async function postToSam(text: string): Promise<void> {
  const j = await call("bot", "chat.postMessage", { channel: SAM_DM, text, unfurl_links: false } as any, {
    post: true,
  });
  if (!j.ok) throw new Error(`chat.postMessage failed: ${j.error}`);
}
