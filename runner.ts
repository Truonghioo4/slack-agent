#!/usr/bin/env bun
// elon follow-up bot (Stage 1 — poll ≤30', mọi giao tiếp elon→Sam qua DM).
//   heartbeat  : scan mention @elon MỚI → Haiku phân luồng → xử lý; nhắc mốc 80/100/120%; giải quyết deadline
//   digest     : 08:45 — digest follow-up đang mở + flush channel-wide (<!channel>) gom trong ngày
//   checklist  : 18:00 — checklist ngắn + link
//   mentions   : mỗi 30' — mention @Sam / reply message của Sam do người khác viết → báo ngay;
//                riêng broadcast <!channel> thì gom vào digest 08:45 (1 lần/ngày)
//   scan       : dry-run (chỉ phân luồng + in, KHÔNG execute/ack/save)
//
// 5 luồng: FOLLOW_UP / REMIND_ME (track+nhắc) · ACTION_NOW / QUESTION (execute 1 lần) · IGNORE.

import {
  searchElonMentions,
  searchSamMentions,
  searchSamOwnMessages,
  otherRepliesAfter,
  samReacted,
  samThreadReplies,
  isDoneReply,
  getPermalink,
  userName,
  postToSam,
  SAM_UID,
  ELON_UID,
  SAM_CHANNEL,
} from "./lib/slack.ts";
import { routeMention, parseDeadlineReply, executeMention, EXEC_TIMEOUT_MIN } from "./lib/route.ts";
import { thresholds, deadlineToMs, deadlineLabel } from "./lib/parse.ts";
import { load, save, openTasks, drainInbox, CLOSE_MARKER, type Task, type Store } from "./lib/store.ts";
import { baseRecord, buildFollowup } from "./lib/task.ts";
import {
  load as loadMentions,
  save as saveMentions,
  pruneRoots,
  isChannelWide,
  type ChannelWideItem,
  type WatchedRoot,
} from "./lib/mentionsStore.ts";

const NOW = Date.now();
const SIX_H = 6 * 3600_000;
const cmd = process.argv[2] || "heartbeat";

function log(msg: string) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function humanLeft(deadlineMs: number): string {
  const d = deadlineMs - NOW;
  const abs = Math.abs(d);
  const days = Math.floor(abs / 86400000);
  const hours = Math.floor((abs % 86400000) / 3600000);
  const body = days > 0 ? `${days} ngày ${hours}h` : `${hours}h`;
  return d >= 0 ? `còn ${body}` : `quá hạn ${body}`;
}

function assigneeStr(t: Task): string {
  if (t.lane === "REMIND_ME") return "anh (Sam)";
  if (!t.assignees.length) return "(chưa giao ai)";
  return t.assignees.map((a) => `@${a.name}`).join(", ");
}

/** Deep-link Slack luôn có (dựng lại từ channel+ts nếu permalink rỗng). */
function deepLink(t: Task): string {
  return t.permalink && t.permalink.startsWith("http")
    ? t.permalink
    : `https://avadaio.slack.com/archives/${t.channel}/p${t.ts.replace(".", "")}`;
}

/** 1 dòng, cắt bớt cho gọn trong digest — giữ nguyên cú pháp <@U..>/<!channel> để Slack tự render. */
function shortText(text: string, max = 200): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? oneLine.slice(0, max) + "…" : oneLine;
}

// ==================== SCAN + PHÂN LUỒNG ====================
async function scan(s: Store, dry = false): Promise<void> {
  const matches = await searchElonMentions();
  for (const m of matches) {
    if (m.user !== SAM_UID) continue; // chỉ Sam mention mới xử lý
    const id = `${m.channelId}:${m.ts}`;
    if (s.tasks[id]) continue; // đã xử lý

    const createdMs = Math.round(parseFloat(m.ts) * 1000);
    const route = await routeMention(m.text, m.context ?? null);
    if (!route) {
      log(`route FAIL: ${m.text.slice(0, 60)}`);
      if (dry) continue;
      const permalink = m.permalink || (await getPermalink(m.channelId, m.ts));
      await postToSam(`⚠️ elon chưa phân loại được mention này — anh xem giúp: <${permalink}|Mở>`);
      s.tasks[id] = baseRecord(id, m.channelId, m.ts, createdMs, "IGNORE", permalink, "route-error");
      continue;
    }
    log(`route ${route.lane}: ${route.content.slice(0, 60)}`);

    const permalink = m.permalink || (await getPermalink(m.channelId, m.ts));

    // ---- IGNORE ----
    if (route.lane === "IGNORE") {
      if (!dry) s.tasks[id] = baseRecord(id, m.channelId, m.ts, createdMs, "IGNORE", permalink, "ignored");
      continue;
    }

    // ---- ACTION_NOW / QUESTION: execute 1 lần ----
    if (route.lane === "ACTION_NOW" || route.lane === "QUESTION") {
      if (dry) {
        log(`  would execute (${route.model_override === "opus" ? "opus" : "sonnet"})`);
        continue;
      }
      const tier = route.model_override === "opus" ? "opus" : "sonnet";
      const result = await executeMention(m.text, m.context ?? null, tier);
      const head = result.timedOut
        ? "⏱️ *Quá hạn*"
        : route.lane === "QUESTION"
          ? "💬 *Trả lời*"
          : "⚙️ *Đã xử lý*";
      await postToSam(`${head} (${tier}) — <${permalink}|nguồn>\n\n${result.text}`);
      if (result.timedOut) log(`  TIMEOUT ${tier} sau ${EXEC_TIMEOUT_MIN} phút, đã báo Sam`);
      const rec = baseRecord(id, m.channelId, m.ts, createdMs, route.lane, permalink, "executed");
      rec.content = route.content;
      s.tasks[id] = rec;
      continue;
    }

    // ---- FOLLOW_UP / REMIND_ME: track + nhắc ----
    const rec = await buildFollowup(id, m, createdMs, route, permalink);
    if (dry) {
      log(`  track ${route.lane} | ${assigneeStr(rec)} | ${rec.needsDeadline ? "CHỜ HẠN" : rec.deadlineLabel}`);
      continue;
    }
    s.tasks[id] = rec;
    await sendAck(rec);
  }
}

async function sendAck(t: Task) {
  const link = `<${t.permalink}|Mở thread>`;
  if (t.needsDeadline) {
    await postToSam(
      `📌 *Đã ghi nhận việc cần theo dõi* — nhưng chưa rõ **deadline**:\n` +
        `• Việc: ${t.content}\n` +
        `• Giao: ${assigneeStr(t)}\n` +
        `• ${link}\n` +
        `<@${SAM_UID}> anh reply deadline ngay trong thread gốc giúp em. Sau 6h không có → em tạm dùng mặc định *+2 ngày (${t.deadlineLabel})*. Huỷ: react ❌ lên message gốc.`
    );
  } else {
    await postToSam(
      `📌 *Đã theo dõi* ${t.lane === "REMIND_ME" ? "(nhắc anh)" : ""}\n` +
        `• Việc: ${t.content}\n` +
        `• Giao: ${assigneeStr(t)}\n` +
        `• Deadline: ${t.deadlineLabel}${t.deadlineConfidence === "inferred" ? " (em suy ra)" : ""}\n` +
        `• ${link}\n` +
        `Sai thì anh react ❌ hoặc reply "done/xong" (kèm @elon) trong thread.`
    );
  }
}

/** Nạp inbox của daemon vào store. Dòng CLOSE_MARKER = lệnh đóng task đã có,
 *  KHÔNG phải task mới — đọc tuần tự nên task tạo trước, lệnh đóng sau, đúng thứ tự. */
function drainInboxInto(s: Store): void {
  for (const t of drainInbox()) {
    if (t.doneReason === CLOSE_MARKER) {
      const cur = s.tasks[t.id];
      if (cur && cur.status === "open") {
        cur.status = "done";
        cur.doneReason = "thread-comment";
        cur.doneAt = t.doneAt;
        log(`✓ đóng (daemon realtime): ${cur.content.slice(0, 50)}`);
      }
      continue; // marker không bao giờ tạo task mới
    }
    if (!s.tasks[t.id]) s.tasks[t.id] = t;
  }
}

// ==================== HEARTBEAT ====================
async function heartbeat() {
  const s = load();
  if (await ensureSeeded(s)) return;
  // nạp task daemon (real-time) đã bắt vào tasks.json
  drainInboxInto(s);
  await scan(s); // lưới an toàn cho mention daemon bỏ sót

  for (const t of openTasks(s)) {
    // Đọc thread GỐC (t.threadTs) khi mention là reply: Sam thường react ✅ / gõ "done" ở
    // message gốc chứ không phải đúng cái reply đã sinh ra task. Chỉ tính reply SAU khi task
    // được tạo — reply cũ hơn không thể là lệnh đóng việc chưa giao.
    const root = t.threadTs ?? t.ts;
    const replies = (await samThreadReplies(t.channel, root)).filter(
      (r) => parseFloat(r.ts) > parseFloat(t.ts)
    );

    // 1. đóng task?
    const reacted =
      (await samReacted(t.channel, t.ts)) || (root !== t.ts && (await samReacted(t.channel, root)));
    if (reacted || replies.some((r) => isDoneReply(r.text))) {
      t.status = "done";
      t.doneReason = reacted ? "reaction" : "thread-comment";
      t.doneAt = new Date().toISOString();
      log(`✓ done: ${t.content.slice(0, 50)}`);
      continue;
    }

    // 2. giải quyết deadline nếu đang chờ
    if (t.needsDeadline) {
      const resolved = await resolveDeadline(t, replies);
      if (!resolved) continue; // vẫn chờ → chưa nhắc mốc
    }

    // 3. mốc nhắc
    const th = thresholds(t.createdMs, t.deadlineMs);
    const stages = [
      { key: "80", at: th.t80 },
      { key: "100", at: th.t100 },
      { key: "120", at: th.t120 },
    ];
    const due = stages.filter((x) => NOW >= x.at && !t.remindersSent.includes(x.key));
    if (!due.length) continue;
    await sendReminder(t, due[due.length - 1].key);
    for (const x of due) if (!t.remindersSent.includes(x.key)) t.remindersSent.push(x.key);
  }

  save(s);
  log(`heartbeat xong — ${openTasks(s).length} task mở`);
}

/** Trả true nếu deadline đã được chốt (Sam trả lời hoặc hết 6h). */
async function resolveDeadline(t: Task, replies: { ts: string; text: string }[]): Promise<boolean> {
  const candidate = [...replies].reverse().find((r) => !isDoneReply(r.text));
  if (candidate && candidate.ts !== t.deadlineReplyChecked) {
    t.deadlineReplyChecked = candidate.ts;
    const dlStr = await parseDeadlineReply(candidate.text);
    const ms = deadlineToMs(dlStr);
    if (ms) {
      t.deadlineMs = ms;
      t.deadlineLabel = deadlineLabel(ms);
      t.deadlineConfidence = "explicit";
      t.needsDeadline = false;
      await postToSam(`✅ Đã cập nhật deadline: *${t.deadlineLabel}* — ${t.content}`);
      return true;
    }
  }
  if (NOW - (t.deadlineAskedAt ?? t.createdMs) >= SIX_H) {
    t.needsDeadline = false; // chốt mặc định +2 ngày (deadlineMs đã set sẵn)
    await postToSam(
      `⏳ Không thấy anh phản hồi hạn — em dùng mặc định *+2 ngày (${t.deadlineLabel})* cho: ${t.content}`
    );
    return true;
  }
  return false;
}

async function sendReminder(t: Task, stage: string) {
  const link = `<${deepLink(t)}|🔗 xem thread>`;
  let head: string;
  let tail = "";
  if (stage === "80") head = `⏰ *Sắp tới hạn* (${humanLeft(t.deadlineMs)})`;
  else if (stage === "100") head = `🔔 *Đến hạn*`;
  else {
    head = `🚨 *QUÁ HẠN* (${humanLeft(t.deadlineMs)})`;
    tail = `\n<@${SAM_UID}> việc này quá hạn — anh follow-up trực tiếp nhé.`;
  }
  await postToSam(
    `${head}\n• Việc: ${t.content}\n• Giao: ${assigneeStr(t)}\n• Deadline: ${t.deadlineLabel}\n• ${link}${tail}`
  );
  log(`→ reminder P${stage}: ${t.content.slice(0, 50)}`);
}

// ==================== MENTIONS/REPLIES WATCH (mỗi 30') ====================
// "fu tất cả message mention anh, hoặc reply lại message của a" (Sam yêu cầu 2026-09-12).
// Khác heartbeat (mention @elon do chính Sam viết, có deadline, track task) — đây là mention/reply
// @Sam do NGƯỜI KHÁC viết, chỉ cần báo, không track/nhắc mốc. Broadcast <!channel> lẫn trong đó thì
// gom vào digest 08:45 (1 lần/ngày) thay vì báo ngay mỗi nhịp, tránh spam #sam-daily-digest.
const MENTIONS_LOOKBACK_DAYS = 2; // giới hạn search.messages — bound cost, root theo dõi tự prune riêng ở 24h

async function mentionsScan() {
  const s = loadMentions();
  const firstRun = !s.seeded;
  const immediate: string[] = [];
  const bufferNew: ChannelWideItem[] = [];

  // 1. Mention @Sam do người khác viết — bỏ elon, bỏ #sam-daily-digest (elon tự mention Sam ở đó
  //    trong mọi tin báo — không lọc sẽ tạo vòng lặp tự-thấy-mình), bỏ chính Sam tự nhắc mình.
  const mentionMatches = await searchSamMentions(MENTIONS_LOOKBACK_DAYS);
  let maxMentionTs = s.lastMentionTs;
  for (const m of mentionMatches) {
    if (parseFloat(m.ts) > parseFloat(maxMentionTs)) maxMentionTs = m.ts;
    if (parseFloat(m.ts) <= parseFloat(s.lastMentionTs)) continue;
    if (m.user === SAM_UID || m.user === ELON_UID || m.channelId === SAM_CHANNEL) continue;
    if (firstRun) continue; // seed: chỉ chốt mốc, không báo lịch sử
    const who = await userName(m.user);
    const permalink = m.permalink || (await getPermalink(m.channelId, m.ts));
    if (isChannelWide(m.text)) {
      bufferNew.push({
        channel: m.channelId,
        channelName: m.channelName,
        ts: m.ts,
        user: m.user,
        userName: who,
        text: m.text,
        permalink,
        kind: "mention",
      });
    } else {
      immediate.push(`• _mention_ ${shortText(m.text)} — ${who} — #${m.channelName} — <${permalink}|🔗 xem>`);
    }
  }

  // 2. Root mới cần theo dõi: message Sam vừa viết (để bắt reply không @-mention Sam).
  const ownMatches = await searchSamOwnMessages(MENTIONS_LOOKBACK_DAYS);
  let maxOwnTs = s.lastOwnMsgTs;
  const roots: WatchedRoot[] = [...s.watchedRoots];
  for (const m of ownMatches) {
    if (parseFloat(m.ts) > parseFloat(maxOwnTs)) maxOwnTs = m.ts;
    if (parseFloat(m.ts) <= parseFloat(s.lastOwnMsgTs)) continue;
    if (m.channelId === SAM_CHANNEL) continue; // Sam nói chuyện với elon ở đây, không cần theo dõi reply
    roots.push({ channel: m.channelId, ts: m.ts, lastCheckedTs: m.ts });
  }

  // 3. Reply mới trên các root đang theo dõi (kể cả root từ lượt chạy trước, trong hạn 24h).
  const liveRoots: WatchedRoot[] = [];
  for (const r of pruneRoots(roots, NOW)) {
    const replies = firstRun ? [] : await otherRepliesAfter(r.channel, r.ts, r.lastCheckedTs);
    let lastChecked = r.lastCheckedTs;
    for (const rep of replies) {
      if (parseFloat(rep.ts) > parseFloat(lastChecked)) lastChecked = rep.ts;
      const who = await userName(rep.user);
      const permalink = await getPermalink(r.channel, rep.ts);
      if (isChannelWide(rep.text)) {
        bufferNew.push({
          channel: r.channel,
          channelName: r.channel,
          ts: rep.ts,
          user: rep.user,
          userName: who,
          text: rep.text,
          permalink,
          kind: "reply",
        });
      } else {
        immediate.push(`• _reply_ ${shortText(rep.text)} — ${who} — <${permalink}|🔗 xem>`);
      }
    }
    liveRoots.push({ ...r, lastCheckedTs: lastChecked });
  }

  if (immediate.length) {
    await postToSam(`👋 *Mention/reply mới* (${immediate.length})\n` + immediate.join("\n"));
  }

  s.seeded = true;
  s.lastMentionTs = maxMentionTs;
  s.lastOwnMsgTs = maxOwnTs;
  s.watchedRoots = liveRoots;
  s.channelWideBuffer = [...s.channelWideBuffer, ...bufferNew];
  saveMentions(s);
  log(
    `mentions xong — ${immediate.length} báo ngay, ${bufferNew.length} channel-wide gom vào digest, ${liveRoots.length} root đang theo dõi`
  );
}

/** Gom broadcast <!channel> (mention hoặc reply) tích luỹ trong ngày → 1 tin duy nhất, rồi xoá buffer. */
async function flushChannelWideDigest() {
  const ms = loadMentions();
  if (!ms.channelWideBuffer.length) return;
  const lines = [...ms.channelWideBuffer]
    .sort((a, b) => parseFloat(a.ts) - parseFloat(b.ts))
    .map(
      (it) =>
        `• _${it.kind}_ ${shortText(it.text)} — ${it.userName} — #${it.channelName} — <${it.permalink}|🔗 xem>`
    );
  await postToSam(`📢 *Channel-wide hôm qua* (${lines.length})\n` + lines.join("\n"));
  ms.channelWideBuffer = [];
  saveMentions(ms);
}

// ==================== DIGEST (08:45) ====================
async function digest() {
  const s = load();
  if (await ensureSeeded(s)) return;
  drainInboxInto(s);
  await scan(s);
  await flushChannelWideDigest();
  const open = openTasks(s).sort((a, b) => a.deadlineMs - b.deadlineMs);
  if (!open.length) {
    await postToSam("🗒️ *Follow-up @elon* — sáng nay không có việc nào đang chờ. 🎉");
    save(s);
    return;
  }
  const overdue = open.filter((t) => !t.needsDeadline && t.deadlineMs < NOW);
  const soon = open.filter((t) => !t.needsDeadline && t.deadlineMs >= NOW && t.deadlineMs - NOW <= 48 * 3600000);
  const later = open.filter((t) => !t.needsDeadline && t.deadlineMs - NOW > 48 * 3600000);
  const waiting = open.filter((t) => t.needsDeadline);

  const fmt = (t: Task) =>
    `• ${t.content} — ${assigneeStr(t)} — _${t.deadlineLabel}_ (${humanLeft(t.deadlineMs)}) <${deepLink(t)}|🔗 xem>`;
  const fmtW = (t: Task) => `• ${t.content} — ${assigneeStr(t)} — _chờ anh cho hạn_ <${deepLink(t)}|🔗 xem>`;

  let body = `🗒️ *Digest follow-up @elon* — ${new Date().toLocaleDateString("vi-VN")}\n`;
  if (overdue.length) body += `\n*🚨 Quá hạn (${overdue.length})*\n` + overdue.map(fmt).join("\n") + "\n";
  if (soon.length) body += `\n*⏰ Sắp tới hạn ≤48h (${soon.length})*\n` + soon.map(fmt).join("\n") + "\n";
  if (later.length) body += `\n*📌 Đang chờ (${later.length})*\n` + later.map(fmt).join("\n") + "\n";
  if (waiting.length) body += `\n*❓ Chờ deadline (${waiting.length})*\n` + waiting.map(fmtW).join("\n") + "\n";

  await postToSam(body.trim());
  save(s);
  log(`digest xong — ${open.length} task`);
}

// ==================== CHECKLIST (18:00) ====================
async function checklist() {
  const s = load();
  if (await ensureSeeded(s)) return;
  drainInboxInto(s);
  await scan(s);
  const open = openTasks(s).sort((a, b) => a.deadlineMs - b.deadlineMs);
  if (!open.length) {
    await postToSam("✅ *Chốt ngày* — không còn follow-up @elon nào đang mở.");
    save(s);
    return;
  }
  const lines = open.map((t) => {
    const flag = t.needsDeadline ? "❓" : t.deadlineMs < NOW ? "🚨" : t.deadlineMs - NOW <= 48 * 3600000 ? "⏰" : "▫️";
    const dl = t.needsDeadline ? "chờ hạn" : t.deadlineLabel;
    return `- [ ] ${flag} ${t.content} — ${assigneeStr(t)} — ${dl} <${deepLink(t)}|🔗 xem thread>`;
  });
  await postToSam(`✅ *Checklist follow-up cuối ngày* (${open.length})\n` + lines.join("\n"));
  save(s);
  log(`checklist xong — ${open.length} task`);
}

// ==================== SCAN-ONLY (dry) ====================
async function scanOnly() {
  const s = load();
  await scan(s, true);
  log("dry-run xong (không execute/ack/save).");
}

// ==================== SEED (backfill lúc deploy) ====================
// Đánh dấu MỌI mention hiện có là đã xử lý (KHÔNG route/execute/ack) để bot
// chỉ hành động với mention MỚI kể từ thời điểm deploy.
async function seedInto(s: Store): Promise<number> {
  const matches = await searchElonMentions();
  let n = 0;
  for (const m of matches) {
    if (m.user !== SAM_UID) continue;
    const id = `${m.channelId}:${m.ts}`;
    if (s.tasks[id]) continue;
    const createdMs = Math.round(parseFloat(m.ts) * 1000);
    s.tasks[id] = baseRecord(id, m.channelId, m.ts, createdMs, "IGNORE", m.permalink ?? "", "backfill");
    n++;
  }
  s.seeded = true;
  return n;
}

async function seed() {
  const s = load();
  const n = await seedInto(s);
  save(s);
  log(`seed xong — backfill ${n} mention (bot chỉ xử lý mention mới từ giờ).`);
}

/** First-run guard: chưa seeded thì seed rồi return true (caller nên dừng, không hành động). */
async function ensureSeeded(s: Store): Promise<boolean> {
  if (s.seeded) return false;
  const n = await seedInto(s);
  save(s);
  log(`first-run seed — backfill ${n} mention, bỏ qua hành động lượt này.`);
  return true;
}

// ==================== MAIN ====================
try {
  if (cmd === "heartbeat") await heartbeat();
  else if (cmd === "digest") await digest();
  else if (cmd === "checklist") await checklist();
  else if (cmd === "mentions") await mentionsScan();
  else if (cmd === "scan") await scanOnly();
  else if (cmd === "seed") await seed();
  else {
    console.error(`Unknown command: ${cmd} (heartbeat|digest|checklist|mentions|scan|seed)`);
    process.exit(1);
  }
} catch (e) {
  log(`ERROR: ${(e as Error).message}`);
  process.exit(1);
}
