#!/usr/bin/env bun
// Slack client cho elon follow-up bot.
// - user_token (Sam): READS — search.messages, reactions.get, conversations.replies, chat.getPermalink, users.info
// - bot_token (elon): WRITE mặc định — chat.postMessage (thread + #sam-daily-digest), reactions, join
// - user_token còn dùng để WRITE AS SAM (postThreadAsSam) ở 2 lối hẹp: lệnh "ok all"/bullet của Sam,
//   và nhắc hộ sau 24h — xem README mục "Nói bằng tên Sam".
// user_token tự refresh khi hết hạn (port từ slack-digest/pull-messages.ts).

import { readFileSync, writeFileSync } from "fs";
import { splitForSlack } from "./format.ts";

const KEYS_PATH =
  process.env.AG_KEYS_PATH || `${process.env.HOME}/Desktop/sources/ceo-brain/private/ag_keys.json`;

export const ELON_UID = "U0B7DNBLD8R"; // @elon (bot user)
export const SAM_UID = "US59J9CRM"; // Sam
export const SAM_DM = "D0B891RD22U"; // DM Sam ↔ elon (chỉ để NHẬN tin Sam nhắn, không dùng để báo)
export const SAM_CHANNEL = "C09JVHX2UBZ"; // #sam-daily-digest — nơi elon báo cho Sam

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

// setTimeout thay Bun.sleep: daemon chạy bằng Node (Bun's ws shim làm ping fail → reconnect loop).
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
      await sleep(parseInt(r.headers.get("retry-after") || "5") * 1000);
      continue;
    }
    const j: any = await r.json();
    if (j.ok) return j;
    if (j.error === "ratelimited") {
      await sleep(5000);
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

/** Tìm mọi message mention @Sam (bất kỳ ai viết) trong `daysBack` ngày qua — dùng cho mentions-watch. */
export async function searchSamMentions(daysBack?: number): Promise<SearchMatch[]> {
  return searchByQuery(`<@${SAM_UID}>${afterClause(daysBack)}`);
}

/** Tìm message do chính Sam viết trong `daysBack` ngày qua — để dò root thread cần theo dõi reply. */
export async function searchSamOwnMessages(daysBack?: number): Promise<SearchMatch[]> {
  return searchByQuery(`from:<@${SAM_UID}>${afterClause(daysBack)}`);
}

function afterClause(daysBack?: number): string {
  if (!daysBack) return "";
  const d = new Date(Date.now() - daysBack * 86400_000);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return ` after:${iso}`;
}

async function searchByQuery(query: string): Promise<SearchMatch[]> {
  const out: SearchMatch[] = [];
  let page = 1;
  for (; page <= 5; page++) {
    const j = await call("user", "search.messages", { query, count: "100", sort: "timestamp", page: String(page) });
    if (!j.ok) break;
    for (const m of j.messages?.matches ?? []) {
      out.push({
        channelId: m.channel?.id,
        channelName: m.channel?.name || m.channel?.id,
        ts: m.ts,
        user: m.user,
        text: m.text ?? "",
        permalink: m.permalink,
      });
    }
    const pg = j.messages?.pagination;
    if (!pg || page >= (pg.page_count || 1)) break;
  }
  return out;
}

/** true nếu Sam đã thả reaction bất kỳ lên message gốc.
 *  Dùng conversations.replies (messages[0] = chính message gốc, có sẵn mảng `reactions`)
 *  chứ KHÔNG dùng reactions.get: cả user_token lẫn bot_token đều thiếu `reactions:read`,
 *  reactions.get trả missing_scope → hàm này im lặng luôn false (đóng-task-bằng-react chết). */
export async function samReacted(channel: string, ts: string): Promise<boolean> {
  const j = await call("user", "conversations.replies", { channel, ts, limit: "1" });
  if (!j.ok) {
    console.error(`samReacted ${channel}/${ts}: ${j.error}`);
    return false;
  }
  const root = (j.messages ?? []).find((m: any) => m.ts === ts);
  const reactions = root?.reactions ?? [];
  // Chỉ reaction của SAM mới đóng task — reaction ⏳/✅ của chính elon thì không.
  return reactions.some((rx: any) => (rx.users ?? []).includes(SAM_UID));
}

export interface ThreadReply {
  ts: string;
  text: string;
}

// Prefix của các post TỰ ĐỘNG. Từ khi elon ghi bằng xoxb, post của elon mang user id bot nên đã bị
// filter `m.user === SAM_UID` loại sẵn. Vẫn giữ prefix này để chặn post tự động ĐỜI xoxp còn nằm
// trong thread cũ (mang user id Sam) bị đọc nhầm thành reply deadline/done.
const AUTO_PREFIX = /^(📌|✅|⏰|🔔|🚨|💬|⚙️|🗒️|❓|⏳|⚠️)/u;

/** Các reply THỰC của Sam trong thread (bỏ message gốc + bỏ post tự động của elon). */
export async function samThreadReplies(channel: string, ts: string): Promise<ThreadReply[]> {
  const j = await call("user", "conversations.replies", { channel, ts, limit: "50" });
  if (!j.ok) return [];
  return (j.messages ?? [])
    .filter((m: any) => m.ts !== ts && m.user === SAM_UID && m.text && !AUTO_PREFIX.test(m.text.trim()))
    .map((m: any) => ({ ts: m.ts, text: m.text as string }));
}

export interface OtherReply {
  ts: string;
  text: string;
  user: string;
}

export interface ThreadUpdate {
  rootText: string;
  rootUser: string;
  others: OtherReply[]; // reply của người khác sau `afterTs`
  samLatestTs: string | null; // reply MỚI NHẤT của Sam sau `afterTs` — tín hiệu "anh đã vào thread, chốt sổ phần trước"
  samLatestText: string; // nội dung câu đó → thành dòng "Sam: ..." cho vòng theo dõi kế tiếp
}

/** Một lượt quét thread: text gốc + reply mới của người khác + mốc Sam vừa reply. Gộp trong 1 call
 *  conversations.replies. `rootTs` là ts message Sam viết, có thể KHÔNG phải root thật của thread nếu
 *  Sam đăng giữa thread người khác mở — cùng giới hạn best-effort như samThreadReplies (API trả rỗng,
 *  không crash). */
export async function threadUpdate(
  channel: string,
  rootTs: string,
  afterTs: string
): Promise<ThreadUpdate | null> {
  const j = await call("user", "conversations.replies", { channel, ts: rootTs, limit: "100" });
  if (!j.ok) return null;
  const msgs: any[] = j.messages ?? [];
  const root = msgs.find((m) => m.ts === rootTs);
  const after = msgs.filter(
    (m: any) => m.ts !== rootTs && parseFloat(m.ts) > parseFloat(afterTs) && m.text
  );
  const samMsgs = after.filter((m: any) => m.user === SAM_UID && !AUTO_PREFIX.test(m.text.trim()));
  return {
    rootText: root?.text ?? "",
    rootUser: root?.user ?? "",
    others: after
      .filter((m: any) => m.user && m.user !== SAM_UID && m.user !== ELON_UID)
      .map((m: any) => ({ ts: m.ts, text: m.text as string, user: m.user as string })),
    samLatestTs: samMsgs.length ? (samMsgs[samMsgs.length - 1].ts as string) : null,
    samLatestText: samMsgs.length ? (samMsgs[samMsgs.length - 1].text as string) : "",
  };
}

/** Post reply trong thread AS ELON (xoxb). Tin dài tự tách thành nhiều message.
 *  Trả {ok,error} theo mẩu ĐẦU TIÊN để caller fallback DM nếu fail
 *  (bot chưa là member channel → not_in_channel). */
export async function postThread(channel: string, ts: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const parts = splitForSlack(text);
  if (!parts.length) return { ok: true };
  let first: { ok: boolean; error?: string } = { ok: true };
  for (const [i, part] of parts.entries()) {
    const j = await call(
      "bot",
      "chat.postMessage",
      { channel, thread_ts: ts, text: part, unfurl_links: "false" } as any,
      { post: true }
    );
    if (i === 0) {
      first = { ok: !!j.ok, error: j.error };
      if (!j.ok) return first; // mẩu đầu fail → caller lo fallback, đừng spam tiếp
    } else if (!j.ok) console.error(`postThread phần ${i + 1}/${parts.length}: ${j.error}`);
  }
  return first;
}

/** Reply trong thread AS SAM (xoxp) — elon nói bằng chính tài khoản anh. Chỉ dùng cho:
 *  (a) lệnh do CHÍNH Sam phát ra trong #sam-daily-digest ("ok all" / bullet theo số),
 *  (b) nhắc hộ sau 24h im lặng.
 *  Lợi kèm: xoxp không dính `not_in_channel` ở private channel Sam đã là member. */
export async function postThreadAsSam(
  channel: string,
  ts: string,
  text: string
): Promise<{ ok: boolean; error?: string }> {
  if (DRY) {
    console.log(`[DRY] postThreadAsSam → ${channel}/${ts}: ${text}`);
    return { ok: true };
  }
  const parts = splitForSlack(text);
  if (!parts.length) return { ok: true };
  let first: { ok: boolean; error?: string } = { ok: true };
  for (const [i, part] of parts.entries()) {
    const j = await call(
      "user",
      "chat.postMessage",
      { channel, thread_ts: ts, text: part, as_user: "true", unfurl_links: "false" } as any,
      { post: true }
    );
    if (i === 0) {
      first = { ok: !!j.ok, error: j.error };
      if (!j.ok) return first;
    } else if (!j.ok) console.error(`postThreadAsSam phần ${i + 1}/${parts.length}: ${j.error}`);
  }
  return first;
}

// ---- Bot-identity actions (bot_token): reaction + join. Tách khỏi Sam để tránh tự-đóng-task. ----
export async function botReact(channel: string, ts: string, name: string): Promise<void> {
  const j = await call("bot", "reactions.add", { channel, timestamp: ts, name }, { post: true });
  if (!j.ok && j.error !== "already_reacted" && j.error !== "not_in_channel")
    console.error(`botReact ${name}: ${j.error}`);
}
export async function botUnreact(channel: string, ts: string, name: string): Promise<void> {
  await call("bot", "reactions.remove", { channel, timestamp: ts, name }, { post: true });
}
export async function botJoin(channel: string): Promise<void> {
  if (!channel.startsWith("C")) return;
  const j = await call("bot", "conversations.join", { channel }, { post: true });
  if (!j.ok && j.error !== "already_in_channel") console.error(`botJoin ${channel}: ${j.error}`);
}
/**
 * Post AS ELON kèm Block Kit. `text` chỉ là fallback cho notification.
 * KHÔNG tách tin như botPost: block đã có cấu trúc riêng, cắt đôi là vỡ layout —
 * bên gọi phải tự giới hạn độ dài (Slack cho tối đa 50 block / tin).
 */
export async function botPostBlocks(channel: string, text: string, blocks: unknown[], threadTs?: string): Promise<void> {
  const p: any = { channel, text, blocks, unfurl_links: "false" };
  if (threadTs) p.thread_ts = threadTs;
  const j = await call("bot", "chat.postMessage", p, { post: true });
  if (!j.ok) throw new Error(`botPostBlocks: ${j.error}`);
}

/** Post AS ELON (bot) — dùng cho trợ lý hội thoại trong DM. Tin dài tự tách. */
export async function botPost(channel: string, text: string, threadTs?: string): Promise<void> {
  for (const part of splitForSlack(text)) {
    const p: any = { channel, text: part, unfurl_links: "false" };
    if (threadTs) p.thread_ts = threadTs;
    const j = await call("bot", "chat.postMessage", p, { post: true });
    if (!j.ok) throw new Error(`botPost: ${j.error}`);
  }
}

/** Ngữ cảnh thread (text các message khác, bỏ message gốc) — đọc bằng user_token. */
export async function threadContext(channel: string, threadTs: string, excludeTs: string): Promise<string | null> {
  if (!threadTs || threadTs === excludeTs) return null;
  const j = await call("user", "conversations.replies", { channel, ts: threadTs, limit: "30" });
  if (!j.ok) return null;
  return (j.messages ?? [])
    .filter((m: any) => m.ts !== excludeTs && m.text)
    .map((m: any) => m.text)
    .join("\n")
    .slice(0, 3000);
}

/** Reply đóng task: Sam nói done/xong/finish HOẶC bảo dừng theo dõi (stop fu, thôi fu, huỷ fu…)
 *  + có mention @elon. "stop fu" trước đây rơi vào luật "fu = FOLLOW_UP" nên chính câu bảo DỪNG
 *  lại đẻ ra task mới (case #sam-daily-digest 2026-08-12) — giờ nó đóng task. */
export const STOP_KW = /\b(stop|cancel|halt)\b|dừng|ngừng|thôi (fu|follow|theo dõi|nhắc)|huỷ|hủy|bỏ (fu|follow|theo dõi|qua đi)/i;
export function isDoneReply(text: string): boolean {
  const kw = /\b(done|finish|finished)\b|xong|hoàn thành/i;
  return (kw.test(text) || STOP_KW.test(text)) && text.includes(`<@${ELON_UID}>`);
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

// ELON_DRY=1 → mọi lượt GỬI chỉ in ra stdout. Có để test luồng "nói bằng tên Sam" mà không
// nhắn nhầm vào thread của người thật; không ảnh hưởng đường đọc.
const DRY = process.env.ELON_DRY === "1";

// ---- Writes: AS ELON (bot_token/xoxb). Cố ý KHÁC default xoxp của CLAUDE.md —
// elon là danh tính riêng, không giả danh Sam. ----

/** Báo Sam: post vào #sam-daily-digest (KHÔNG DM nữa), luôn mention @Sam để anh nhận notify. */
export async function postToSam(text: string): Promise<string> {
  const body = text.includes(`<@${SAM_UID}>`) ? text : `<@${SAM_UID}> ${text}`;
  if (DRY) {
    console.log(`\n--- [DRY] postToSam ---\n${body}\n-----------------------\n`);
    return "dry.0";
  }
  let firstTs = "";
  for (const part of splitForSlack(body)) {
    const j = await call("bot", "chat.postMessage", { channel: SAM_CHANNEL, text: part, unfurl_links: "false" } as any, {
      post: true,
    });
    if (!j.ok) throw new Error(`chat.postMessage failed: ${j.error}`);
    if (!firstTs) firstTs = j.ts as string;
  }
  return firstTs;
}

/** Có ai (không phải Sam/elon) nhắn trong `channel` sau `afterTs` không — dùng cho DM, nơi người ta
 *  trả lời bằng message mới chứ không phải reply trong thread. */
export async function anyOtherMessageAfter(channel: string, afterTs: string): Promise<boolean> {
  const j = await call("user", "conversations.history", { channel, oldest: afterTs, limit: "20" });
  if (!j.ok) return false;
  return (j.messages ?? []).some(
    (m: any) => m.user && m.user !== SAM_UID && m.user !== ELON_UID && m.text && parseFloat(m.ts) > parseFloat(afterTs)
  );
}

/** Lệnh Sam gõ trong #sam-daily-digest sau `afterTs`: cả tin top-level lẫn reply dưới digest
 *  (`digestTs`) — anh trả lời kiểu nào cũng bắt được. Chỉ lấy tin của CHÍNH Sam. */
export async function samCommands(afterTs: string, digestTs?: string | null): Promise<ThreadReply[]> {
  const out: ThreadReply[] = [];
  const take = (msgs: any[]) => {
    for (const m of msgs) {
      if (m.user !== SAM_UID || !m.text) continue;
      if (parseFloat(m.ts) <= parseFloat(afterTs || "0")) continue;
      if (AUTO_PREFIX.test(m.text.trim())) continue;
      out.push({ ts: m.ts, text: m.text as string });
    }
  };
  const h = await call("user", "conversations.history", {
    channel: SAM_CHANNEL,
    oldest: afterTs || "0",
    limit: "50",
  });
  if (h.ok) take(h.messages ?? []);
  if (digestTs) {
    const r = await call("user", "conversations.replies", { channel: SAM_CHANNEL, ts: digestTs, limit: "50" });
    if (r.ok) take((r.messages ?? []).filter((m: any) => m.ts !== digestTs));
  }
  const seen = new Set<string>();
  return out
    .filter((m) => (seen.has(m.ts) ? false : (seen.add(m.ts), true)))
    .sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
}
