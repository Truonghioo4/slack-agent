#!/usr/bin/env bun
// Slack client cho bot follow-up.
// - user_token (chủ): READS — search.messages, reactions.get, conversations.replies, chat.getPermalink, users.info
// - bot_token (bot): WRITE mặc định — chat.postMessage (thread + digest), reactions, join
// - owner_token (xoxp CỦA CHỦ): WRITE AS OWNER (postThreadAsOwner) — chỉ qua nháp đã duyệt (lib/draftActions.ts).
// user_token tự refresh khi hết hạn (port từ slack-digest/pull-messages.ts).

import { splitForSlack } from "./format.ts";
import { loadConfig } from "./config.ts";
import { getSecrets, requireSecret, saveUserToken } from "./secrets.ts";

// Giữ kiểu export string để các caller cũ không đổi. Token mới là phần bắt buộc phải đọc lười:
// import lib/slack.ts vẫn chạy được trước khi người dùng làm `bun run setup`.
const config = loadConfig();
export const BOT_UID = config.bot.slackUserId; // bot user
export const OWNER_UID = config.owner.slackUserId; // Chủ workspace
export const OWNER_DM = config.channels.ownerDm; // DM chủ ↔ bot (chỉ để NHẬN tin, không dùng để báo)
export const DIGEST_CHANNEL = config.channels.digest; // Kênh bot báo cho chủ

let USER_TOKEN: string | null = null;
let BOT_TOKEN: string | null = null;
let OWNER_TOKEN: string | null = null;

// "owner" = xoxp của CHÍNH chủ. Khác "user": ở cấu hình Avada, "user" là xoxp của tài khoản bot
// (truongnd1_bot), không phải của chủ — search bằng nó chỉ thấy kênh tài khoản bot có mặt.
// "read" = token ĐỌC: xoxp của chủ nếu có (thấy mọi kênh chủ có mặt), không thì rơi về "user".
// Chỉ ĐỌC mới được rơi về; GHI bằng tên chủ ("owner") thì thiếu token là lỗi, không gửi nhầm danh tính.
type TokenKind = "user" | "bot" | "owner" | "read";

function tokenFor(kind: TokenKind): string {
  if (kind === "read") return getSecrets().SLACK_OWNER_TOKEN ? tokenFor("owner") : tokenFor("user");
  if (kind === "owner") return OWNER_TOKEN ?? (OWNER_TOKEN = requireSecret("SLACK_OWNER_TOKEN"));
  if (kind === "user") return USER_TOKEN ?? (USER_TOKEN = requireSecret("SLACK_USER_TOKEN"));
  return BOT_TOKEN ?? (BOT_TOKEN = requireSecret("SLACK_BOT_TOKEN"));
}

async function refreshUserToken(): Promise<void> {
  const secrets = getSecrets();
  if (!secrets.SLACK_REFRESH_TOKEN) throw new Error(`No refresh_token cho ${loadConfig().paths.keysBlock} — cần re-auth bot.`);
  const basic = Buffer.from(`${requireSecret("SLACK_CLIENT_ID")}:${requireSecret("SLACK_CLIENT_SECRET")}`).toString("base64");
  const r = await fetch("https://slack.com/api/oauth.v2.access", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: secrets.SLACK_REFRESH_TOKEN }),
  });
  const j: any = await r.json();
  if (!j.ok) throw new Error(`Refresh user_token failed: ${j.error}`);
  USER_TOKEN = j.access_token;
  saveUserToken(j.access_token, j.refresh_token);
  console.log("[token] user_token refreshed");
}

type Params = Record<string, string>;

/** Số lần dính 429 trong tiến trình này — log ở cuối job để biết chậm vì rate limit hay vì mạng. */
export let RATE_LIMITED = 0;

// setTimeout thay Bun.sleep: daemon chạy bằng Node (Bun's ws shim làm ping fail → reconnect loop).
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function call(
  token: TokenKind,
  method: string,
  params: Params,
  opts: { post?: boolean } = {},
  retries = 8 // 429 của history/replies đòi chờ tới ~1 phút (retry-after 10 × nhiều lần)
): Promise<any> {
  for (let i = 0; i < retries; i++) {
    const bearer = tokenFor(token);
    let r: Response;
    if (opts.post) {
      r = await fetch(`https://slack.com/api/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8", Authorization: `Bearer ${bearer}` },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(30_000), // không có timeout thì 1 kết nối treo là cả job treo mãi
      });
    } else {
      r = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, {
        headers: { Authorization: `Bearer ${bearer}` },
        signal: AbortSignal.timeout(30_000),
      });
    }
    if (r.status === 429) {
      RATE_LIMITED++;
      await sleep(parseInt(r.headers.get("retry-after") || "5") * 1000);
      continue;
    }
    const j: any = await r.json();
    if (j.ok) return j;
    if (j.error === "ratelimited") {
      await sleep(5000);
      continue;
    }
    if ((token === "user" || (token === "read" && !getSecrets().SLACK_OWNER_TOKEN)) && (j.error === "invalid_auth" || j.error === "token_expired")) {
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

/** Tìm mọi message mention bot do chủ viết trong 7 ngày qua. */
export async function searchBotMentions(): Promise<SearchMatch[]> {
  const out: SearchMatch[] = [];
  let page = 1;
  for (; page <= 5; page++) {
    const j = await call("read", "search.messages", {
      query: `<@${BOT_UID}> from:<@${OWNER_UID}>`,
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

/** Tìm mọi message mention chủ (bất kỳ ai viết) trong `daysBack` ngày qua — dùng cho mentions-watch. */
export async function searchOwnerMentions(daysBack?: number): Promise<SearchMatch[]> {
  return searchByQuery(`<@${OWNER_UID}>${afterClause(daysBack)}`);
}

/** Tìm message do chính chủ viết trong `daysBack` ngày qua — để dò root thread cần theo dõi reply. */
export async function searchOwnerMessages(daysBack?: number): Promise<SearchMatch[]> {
  return searchByQuery(`from:<@${OWNER_UID}>${afterClause(daysBack)}`);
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
    const j = await call("read", "search.messages", { query, count: "100", sort: "timestamp", page: String(page) });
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

/** true nếu chủ đã thả reaction bất kỳ lên message gốc.
 *  Dùng conversations.replies (messages[0] = chính message gốc, có sẵn mảng `reactions`)
 *  chứ KHÔNG dùng reactions.get: cả user_token lẫn bot_token đều thiếu `reactions:read`,
 *  reactions.get trả missing_scope → hàm này im lặng luôn false (đóng-task-bằng-react chết). */
export async function ownerReacted(channel: string, ts: string): Promise<boolean> {
  const j = await call("read", "conversations.replies", { channel, ts, limit: "1" });
  if (!j.ok) {
    console.error(`ownerReacted ${channel}/${ts}: ${j.error}`);
    return false;
  }
  const root = (j.messages ?? []).find((m: any) => m.ts === ts);
  const reactions = root?.reactions ?? [];
  // Chỉ reaction của chủ mới đóng task — reaction ⏳/✅ của chính bot thì không.
  return reactions.some((rx: any) => (rx.users ?? []).includes(OWNER_UID));
}

export interface ThreadReply {
  ts: string;
  text: string;
  threadTs?: string; // có khi tin nằm trong thread (reply), khác ts
}

// Prefix của các post TỰ ĐỘNG. Từ khi bot ghi bằng xoxb, post của bot mang user id bot nên đã bị
// filter `m.user === OWNER_UID` loại sẵn. Vẫn giữ prefix này để chặn post tự động ĐỜI xoxp còn nằm
// trong thread cũ (mang user id chủ) bị đọc nhầm thành reply deadline/done.
const AUTO_PREFIX = /^(📌|✅|⏰|🔔|🚨|💬|⚙️|🗒️|❓|⏳|⚠️)/u;

/** Các reply THỰC của chủ trong thread (bỏ message gốc + bỏ post tự động của bot). */
export async function ownerThreadReplies(channel: string, ts: string): Promise<ThreadReply[]> {
  const j = await call("read", "conversations.replies", { channel, ts, limit: "50" });
  if (!j.ok) return [];
  return (j.messages ?? [])
    .filter((m: any) => m.ts !== ts && m.user === OWNER_UID && m.text && !AUTO_PREFIX.test(m.text.trim()))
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
  ownerLatestTs: string | null; // reply MỚI NHẤT của chủ sau `afterTs` — tín hiệu đã vào thread, chốt sổ phần trước
  ownerLatestText: string; // nội dung câu đó → thành dòng của chủ cho vòng theo dõi kế tiếp
}

/** Một lượt quét thread: text gốc + reply mới của người khác + mốc chủ vừa reply. Gộp trong 1 call
 *  conversations.replies. `rootTs` là ts message chủ viết, có thể KHÔNG phải root thật của thread nếu
 *  chủ đăng giữa thread người khác mở — cùng giới hạn best-effort như ownerThreadReplies (API trả rỗng,
 *  không crash). */
export async function threadUpdate(
  channel: string,
  rootTs: string,
  afterTs: string
): Promise<ThreadUpdate | null> {
  const j = await call("read", "conversations.replies", { channel, ts: rootTs, limit: "100" });
  if (!j.ok) return null;
  const msgs: any[] = j.messages ?? [];
  const root = msgs.find((m) => m.ts === rootTs);
  const after = msgs.filter(
    (m: any) => m.ts !== rootTs && parseFloat(m.ts) > parseFloat(afterTs) && m.text
  );
  const ownerMsgs = after.filter((m: any) => m.user === OWNER_UID && !AUTO_PREFIX.test(m.text.trim()));
  return {
    rootText: root?.text ?? "",
    rootUser: root?.user ?? "",
    others: after
      .filter((m: any) => m.user && m.user !== OWNER_UID && m.user !== BOT_UID)
      .map((m: any) => ({ ts: m.ts, text: m.text as string, user: m.user as string })),
    ownerLatestTs: ownerMsgs.length ? (ownerMsgs[ownerMsgs.length - 1].ts as string) : null,
    ownerLatestText: ownerMsgs.length ? (ownerMsgs[ownerMsgs.length - 1].text as string) : "",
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

/** Gửi AS OWNER (xoxp của chủ). CHỈ được gọi từ lib/draftActions.ts `sendDraft()` — tức sau khi
 *  chủ đã duyệt nháp (luật draft-only, có test bất biến). `ts` rỗng → tin top-level (report vào nhóm).
 *  Lợi kèm: xoxp không dính `not_in_channel` ở private channel chủ đã là member. */
export async function postThreadAsOwner(
  channel: string,
  ts: string,
  text: string
): Promise<{ ok: boolean; error?: string; ts?: string }> {
  if (DRY) {
    console.log(`[DRY] postThreadAsOwner → ${channel}/${ts || "(top)"}: ${text}`);
    return { ok: true, ts: "dry.0" };
  }
  const parts = splitForSlack(text);
  if (!parts.length) return { ok: true };
  let first: { ok: boolean; error?: string; ts?: string } = { ok: true };
  let threadTs = ts;
  for (const [i, part] of parts.entries()) {
    const params: Record<string, string> = { channel, text: part, as_user: "true", unfurl_links: "false" };
    if (threadTs) params.thread_ts = threadTs;
    const j = await call("owner", "chat.postMessage", params, { post: true });
    if (i === 0) {
      first = { ok: !!j.ok, error: j.error, ts: j.ts };
      if (!j.ok) return first;
      if (!threadTs) threadTs = j.ts; // tin dài top-level: phần sau nối vào thread của phần đầu
    } else if (!j.ok) console.error(`postThreadAsOwner phần ${i + 1}/${parts.length}: ${j.error}`);
  }
  return first;
}

// ---- Bot-identity actions (bot_token): reaction + join. Tách khỏi chủ để tránh tự-đóng-task. ----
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
  if (DRY) {
    console.log(`\n--- [DRY] botPost → ${channel}/${threadTs || "(top)"} ---\n${text}\n-----------------------\n`);
    return;
  }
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
  const j = await call("read", "conversations.replies", { channel, ts: threadTs, limit: "30" });
  if (!j.ok) return null;
  return (j.messages ?? [])
    .filter((m: any) => m.ts !== excludeTs && m.text)
    .map((m: any) => m.text)
    .join("\n")
    .slice(0, 3000);
}

/** Reply đóng task: chủ nói done/xong/finish HOẶC bảo dừng theo dõi (stop fu, thôi fu, huỷ fu…)
 *  + có mention bot. "stop fu" trước đây rơi vào luật "fu = FOLLOW_UP" nên chính câu bảo DỪNG
 *  lại đẻ ra task mới (case #sam-daily-digest 2026-08-12) — giờ nó đóng task. */
export const STOP_KW = /\b(stop|cancel|halt)\b|dừng|ngừng|thôi (fu|follow|theo dõi|nhắc)|huỷ|hủy|bỏ (fu|follow|theo dõi|qua đi)/i;
export function isDoneReply(text: string): boolean {
  const kw = /\b(done|finish|finished)\b|xong|hoàn thành/i;
  return (kw.test(text) || STOP_KW.test(text)) && text.includes(`<@${BOT_UID}>`);
}

export async function getPermalink(channel: string, ts: string): Promise<string> {
  const j = await call("read", "chat.getPermalink", { channel, message_ts: ts });
  return j.ok ? j.permalink : `https://${loadConfig().workspace.domain}/archives/${channel}/p${ts.replace(".", "")}`;
}

const userCache = new Map<string, string>();
export async function userName(id: string): Promise<string> {
  if (userCache.has(id)) return userCache.get(id)!;
  const j = await call("read", "users.info", { user: id });
  const name = j.ok
    ? j.user?.profile?.display_name || j.user?.real_name || j.user?.name || id
    : id;
  userCache.set(id, name);
  return name;
}

// BOT_DRY=1 → mọi lượt GỬI chỉ in ra stdout. ELON_DRY vẫn là alias tương thích. Có để test luồng "nói bằng tên chủ" mà không
// nhắn nhầm vào thread của người thật; không ảnh hưởng đường đọc.
const DRY = (process.env.BOT_DRY ?? process.env.ELON_DRY) === "1";

// ---- Writes: AS BOT (bot_token/xoxb). Cố ý KHÁC default xoxp của CLAUDE.md —
// bot là danh tính riêng, không giả danh chủ. ----

/** Báo chủ: post vào digest channel (KHÔNG DM nữa), luôn mention chủ để nhận notify. */
export async function postToOwner(text: string): Promise<string> {
  const body = text.includes(`<@${OWNER_UID}>`) ? text : `<@${OWNER_UID}> ${text}`;
  if (DRY) {
    console.log(`\n--- [DRY] postToOwner ---\n${body}\n-----------------------\n`);
    return "dry.0";
  }
  let firstTs = "";
  for (const part of splitForSlack(body)) {
    const j = await call("bot", "chat.postMessage", { channel: DIGEST_CHANNEL, text: part, unfurl_links: "false" } as any, {
      post: true,
    });
    if (!j.ok) throw new Error(`chat.postMessage failed: ${j.error}`);
    if (!firstTs) firstTs = j.ts as string;
  }
  return firstTs;
}

/** Có ai (không phải chủ/bot) nhắn trong `channel` sau `afterTs` không — dùng cho DM, nơi người ta
 *  trả lời bằng message mới chứ không phải reply trong thread. */
export async function anyOtherMessageAfter(channel: string, afterTs: string): Promise<boolean> {
  const j = await call("read", "conversations.history", { channel, oldest: afterTs, limit: "20" });
  if (!j.ok) return false;
  return (j.messages ?? []).some(
    (m: any) => m.user && m.user !== OWNER_UID && m.user !== BOT_UID && m.text && parseFloat(m.ts) > parseFloat(afterTs)
  );
}

/** Lệnh chủ gõ trong digest sau `afterTs`: cả tin top-level lẫn reply dưới digest
 *  (`digestTs`) — chủ trả lời kiểu nào cũng bắt được. Chỉ lấy tin của CHÍNH chủ. */
export async function ownerCommands(afterTs: string, digestTs?: string | null): Promise<ThreadReply[]> {
  const out: ThreadReply[] = [];
  const take = (msgs: any[]) => {
    for (const m of msgs) {
      if (m.user !== OWNER_UID || !m.text) continue;
      if (parseFloat(m.ts) <= parseFloat(afterTs || "0")) continue;
      if (AUTO_PREFIX.test(m.text.trim())) continue;
      out.push({ ts: m.ts, text: m.text as string });
    }
  };
  const h = await call("read", "conversations.history", {
    channel: DIGEST_CHANNEL,
    oldest: afterTs || "0",
    limit: "50",
  });
  if (h.ok) take(h.messages ?? []);
  if (digestTs) {
    const r = await call("read", "conversations.replies", { channel: DIGEST_CHANNEL, ts: digestTs, limit: "50" });
    if (r.ok) take((r.messages ?? []).filter((m: any) => m.ts !== digestTs));
  }
  const seen = new Set<string>();
  return out
    .filter((m) => (seen.has(m.ts) ? false : (seen.add(m.ts), true)))
    .sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
}

/** Tin CHỦ nhắn trong DM với bot: top-level sau `afterTs`, cộng reply trong MỌI thread của DM có
 *  hoạt động trong 24h (`latest_reply` của history) sau mốc `threadMarks[root]` (mặc định `afterTs`).
 *  Chủ trả lời dưới brief/nháp/cảnh báo kiểu nào cũng bắt được. Đọc bằng token bot (tài khoản
 *  bot là thành viên DM); tin của bot bị loại vì user khác OWNER_UID. */
// Đọc bằng search.messages, KHÔNG dùng conversations.history/replies: app token của Avada chỉ được
// ~1 lần/phút cho 2 method đó, tính chung cả app (đo 2026-10-01: nghỉ 75s vẫn bị chặn, retry-after 10).
// search.messages chịu được 12 lần/phút. `in:<@BOT>` = DM chủ ↔ bot; reply trong thread cũng có,
// thread_ts nằm trong permalink. Chỉ tin của chủ (`from:`). Index search trễ vài giây — chấp nhận.
export async function ownerDmMessages(afterTs: string, threadMarks: Record<string, string>): Promise<ThreadReply[]> {
  const d = new Date(Date.now() - 86400_000);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const j = await call("read", "search.messages", {
    query: `from:<@${OWNER_UID}> in:<@${BOT_UID}> after:${day}`,
    count: "50",
    sort: "timestamp",
  });
  if (!j.ok) throw new Error(`search.messages DM: ${j.error}`);
  const after = (ts: string, mark: string) => parseFloat(ts) > parseFloat(mark || "0");
  const out: ThreadReply[] = [];
  for (const m of j.messages?.matches ?? []) {
    if (m.channel?.id !== OWNER_DM || m.user !== OWNER_UID || !m.text) continue;
    const root = /[?&]thread_ts=(\d+\.\d+)/.exec(m.permalink ?? "")?.[1];
    const threadTs = root && root !== m.ts ? root : undefined;
    if (!after(m.ts, threadTs ? (threadMarks[threadTs] ?? afterTs) : afterTs)) continue;
    out.push({ ts: m.ts, text: m.text, ...(threadTs ? { threadTs } : {}) });
  }
  return out.sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
}

/** Gọi API đọc bất kỳ bằng token "read" — cho lib/sources/slack.ts. Trả nguyên body (có `ok`). */
export async function slackRead(method: string, params: Record<string, string>): Promise<any> {
  return call("read", method, params);
}

// ---- Khách (spec 2026-10-02-guest-access): người khác nhắn bot ----

export interface GuestMessage {
  ts: string;
  user: string;
  text: string;
  channel: string;
  where: "dm" | "channel";
  threadTs?: string; // gốc thread nếu tin nằm trong thread
}

/** Tin người khác gửi bot: DM tới bot + tag bot trong `channels`. Đọc bằng token BOT (DM của bot
 *  chỉ token bot thấy). Bỏ: tin của bot, DM chủ↔bot (đường của chủ đi bridge→Hermes), kênh ngoài
 *  danh sách, nhóm DM nhiều người. Search thay vì history vì giới hạn ~1 lần/phút của history. */
export async function guestMessages(afterTs: string, channels: string[]): Promise<GuestMessage[]> {
  const d = new Date(Date.now() - 86400_000);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const queries = [`to:<@${BOT_UID}> -from:<@${BOT_UID}> after:${day}`, `<@${BOT_UID}> -from:<@${BOT_UID}> after:${day}`];
  const seen = new Set<string>();
  const out: GuestMessage[] = [];
  for (const query of queries) {
    const j = await call("bot", "search.messages", { query, count: "50", sort: "timestamp" });
    if (!j.ok) throw new Error(`search.messages guest: ${j.error}`);
    for (const m of j.messages?.matches ?? []) {
      const ch = m.channel?.id as string | undefined;
      if (!ch || !m.user || !m.text || m.user === BOT_UID || ch === OWNER_DM) continue;
      if (parseFloat(m.ts) <= parseFloat(afterTs || "0") || seen.has(`${ch}:${m.ts}`)) continue;
      const isDm = !!m.channel?.is_im;
      if (!isDm && (m.channel?.is_mpim || !channels.includes(ch))) continue;
      if (!isDm && !m.text.includes(`<@${BOT_UID}`)) continue; // ở kênh chỉ nhận tin có tag bot
      seen.add(`${ch}:${m.ts}`);
      const root = /[?&]thread_ts=(\d+\.\d+)/.exec(m.permalink ?? "")?.[1];
      out.push({ ts: m.ts, user: m.user, text: m.text, channel: ch, where: isDm ? "dm" : "channel", ...(root && root !== m.ts ? { threadTs: root } : {}) });
    }
  }
  return out.sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts));
}

let teamIdCache = "";
/** team_id của workspace (auth.test bằng token bot). */
export async function workspaceTeamId(): Promise<string> {
  if (teamIdCache) return teamIdCache;
  const j = await call("bot", "auth.test", {});
  if (!j.ok) throw new Error(`auth.test: ${j.error}`);
  return (teamIdCache = j.team_id);
}

/** users.info đầy đủ (cho isMember). null nếu lỗi. */
export async function userInfo(uid: string): Promise<any | null> {
  const j = await call("bot", "users.info", { user: uid });
  return j.ok ? j.user : null;
}

/** Trả lời khách: có blocks (bảng) thì botPostBlocks, Slack từ chối thì rơi về chữ. */
export async function replyGuest(channel: string, msg: { text: string; blocks?: unknown[] }, threadTs?: string): Promise<void> {
  if (msg.blocks) {
    try {
      return await botPostBlocks(channel, msg.text, msg.blocks, threadTs);
    } catch (e) {
      console.error(`replyGuest blocks lỗi (${(e as Error).message}) — gửi dạng chữ`);
    }
  }
  await botPost(channel, msg.text, threadTs);
}

// ---- Hỏi lại chủ bằng reaction (lib/clarify.ts) ----

/** Post 1 tin (không tách) bằng bot, trả ts — cần ts để thả reaction và nhận câu trả lời. */
export async function botPostTs(channel: string, text: string, threadTs?: string): Promise<string> {
  if (DRY) {
    console.log(`\n--- [DRY] botPostTs → ${channel}/${threadTs || "(top)"} ---\n${text}\n`);
    return "dry.0";
  }
  const p: any = { channel, text, unfurl_links: "false" };
  if (threadTs) p.thread_ts = threadTs;
  const j = await call("bot", "chat.postMessage", p, { post: true });
  if (!j.ok) throw new Error(`botPostTs: ${j.error}`);
  return j.ts;
}

/** Reaction trên 1 tin. Dùng reactions.get, KHÔNG conversations.replies (~1 lần/phút cho cả app). */
export async function reactionsOf(channel: string, ts: string): Promise<{ name: string; users?: string[] }[]> {
  const j = await call("bot", "reactions.get", { channel, timestamp: ts, full: "true" });
  if (!j.ok) throw new Error(`reactions.get: ${j.error}`);
  return j.message?.reactions ?? [];
}
