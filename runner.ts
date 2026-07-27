#!/usr/bin/env bun
// elon follow-up bot — 3 subcommand:
//   heartbeat  : scan mention @elon mới + gửi reminder theo mốc 80/100/120% (chạy mỗi 30')
//   digest     : digest đầy đủ các follow-up đang mở (08:45)
//   checklist  : checklist ngắn + Slack link mỗi item (18:00)
//
// State: data/tasks.json. Reminder + digest gửi vào DM Sam qua bot elon.

import {
  searchElonMentions,
  samReacted,
  samClosedInThread,
  getPermalink,
  userName,
  postToSam,
  SAM_UID,
} from "./lib/slack";
import { parseTask, thresholds } from "./lib/parse";
import { load, save, openTasks, type Task } from "./lib/store";

const NOW = Date.now();
const cmd = process.argv[2] || "heartbeat";

function log(msg: string) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

// ---- time helpers ----
function humanLeft(deadlineMs: number): string {
  const d = deadlineMs - NOW;
  const abs = Math.abs(d);
  const days = Math.floor(abs / 86400000);
  const hours = Math.floor((abs % 86400000) / 3600000);
  const body = days > 0 ? `${days} ngày ${hours}h` : `${hours}h`;
  return d >= 0 ? `còn ${body}` : `quá hạn ${body}`;
}

function assigneeStr(t: Task): string {
  if (!t.assignees.length) return "(chưa giao ai)";
  return t.assignees.map((a) => `@${a.name}`).join(", ");
}

// ================= SCAN =================
async function scan(s: ReturnType<typeof load>) {
  const matches = await searchElonMentions();
  let added = 0;
  for (const m of matches) {
    if (m.user !== SAM_UID) continue; // chỉ task do Sam giao
    const id = `${m.channelId}:${m.ts}`;
    if (s.tasks[id]) continue; // đã track
    const createdMs = Math.round(parseFloat(m.ts) * 1000);
    const parsed = parseTask(m.text, createdMs);
    if (!parsed) continue; // không có deadline → bỏ qua

    const assignees = [];
    for (const uid of parsed.assigneeIds) assignees.push({ id: uid, name: await userName(uid) });
    const permalink = m.permalink || (await getPermalink(m.channelId, m.ts));

    // thay <@id> còn sót trong content bằng @Tên cho dễ đọc
    let content = parsed.content;
    for (const a of assignees) content = content.replace(new RegExp(`<@${a.id}>`, "g"), `@${a.name}`);
    content = content.replace(/<@U[A-Z0-9]+>/g, "").replace(/[ \t]+/g, " ").trim();

    s.tasks[id] = {
      id,
      channel: m.channelId,
      ts: m.ts,
      permalink,
      content,
      assignees,
      createdMs,
      deadlineMs: parsed.deadlineMs,
      deadlineLabel: parsed.deadlineLabel,
      remindersSent: [],
      status: "open",
      addedAt: new Date().toISOString(),
    };
    added++;
    log(`+ task: ${parsed.content.slice(0, 60)} | ${parsed.deadlineLabel}`);
  }
  if (added) log(`scan: thêm ${added} task mới`);
  return added;
}

// ================= HEARTBEAT =================
async function heartbeat() {
  const s = load();
  await scan(s);

  for (const t of openTasks(s)) {
    // 1. kiểm tra đã đóng chưa
    if ((await samReacted(t.channel, t.ts)) || (await samClosedInThread(t.channel, t.ts))) {
      t.status = "done";
      t.doneReason = "reaction/thread-comment";
      t.doneAt = new Date().toISOString();
      log(`✓ done: ${t.content.slice(0, 50)}`);
      continue;
    }

    // 2. mốc nhắc
    const th = thresholds(t.createdMs, t.deadlineMs);
    const stages: { key: string; at: number }[] = [
      { key: "80", at: th.t80 },
      { key: "100", at: th.t100 },
      { key: "120", at: th.t120 },
    ];
    // stage cao nhất đã vượt mà chưa gửi
    const due = stages.filter((x) => NOW >= x.at && !t.remindersSent.includes(x.key));
    if (!due.length) continue;
    const top = due[due.length - 1];

    await sendReminder(t, top.key);
    // đánh dấu mọi stage đã vượt là đã gửi (tránh spam bù khi tool từng chết)
    for (const x of due) if (!t.remindersSent.includes(x.key)) t.remindersSent.push(x.key);
  }

  save(s);
  log(`heartbeat xong — ${openTasks(s).length} task mở`);
}

async function sendReminder(t: Task, stage: string) {
  const link = `<${t.permalink}|Mở thread>`;
  let head: string;
  let tail = "";
  if (stage === "80") head = `⏰ *Sắp tới hạn* (${humanLeft(t.deadlineMs)})`;
  else if (stage === "100") head = `🔔 *Đến hạn hôm nay*`;
  else {
    head = `🚨 *QUÁ HẠN* (${humanLeft(t.deadlineMs)})`;
    tail = `\n<@${SAM_UID}> việc này quá hạn — anh follow-up trực tiếp nhé.`;
  }
  const text =
    `${head}\n` +
    `• Việc: ${t.content || "(không có mô tả)"}\n` +
    `• Giao: ${assigneeStr(t)}\n` +
    `• Deadline: ${t.deadlineLabel}\n` +
    `• ${link}` +
    tail;
  await postToSam(text);
  log(`→ reminder P${stage}: ${t.content.slice(0, 50)}`);
}

// ================= DIGEST (08:45) =================
async function digest() {
  const s = load();
  await scan(s);
  const open = openTasks(s).sort((a, b) => a.deadlineMs - b.deadlineMs);

  if (!open.length) {
    await postToSam("🗒️ *Follow-up @elon* — sáng nay không có việc nào đang chờ. 🎉");
    save(s);
    return;
  }

  const overdue = open.filter((t) => t.deadlineMs < NOW);
  const soon = open.filter((t) => t.deadlineMs >= NOW && t.deadlineMs - NOW <= 48 * 3600000);
  const later = open.filter((t) => t.deadlineMs - NOW > 48 * 3600000);

  const fmt = (t: Task) =>
    `• ${t.content || "(không mô tả)"} — ${assigneeStr(t)} — _${t.deadlineLabel}_ (${humanLeft(
      t.deadlineMs
    )}) <${t.permalink}|↗>`;

  let body = `🗒️ *Digest follow-up @elon* — ${new Date().toLocaleDateString("vi-VN")}\n`;
  if (overdue.length) body += `\n*🚨 Quá hạn (${overdue.length})*\n` + overdue.map(fmt).join("\n") + "\n";
  if (soon.length) body += `\n*⏰ Sắp tới hạn ≤48h (${soon.length})*\n` + soon.map(fmt).join("\n") + "\n";
  if (later.length) body += `\n*📌 Đang chờ (${later.length})*\n` + later.map(fmt).join("\n") + "\n";

  await postToSam(body.trim());
  save(s);
  log(`digest xong — ${open.length} task`);
}

// ================= CHECKLIST (18:00) =================
async function checklist() {
  const s = load();
  await scan(s);
  const open = openTasks(s).sort((a, b) => a.deadlineMs - b.deadlineMs);

  if (!open.length) {
    await postToSam("✅ *Chốt ngày* — không còn follow-up @elon nào đang mở.");
    save(s);
    return;
  }

  const lines = open.map((t) => {
    const flag = t.deadlineMs < NOW ? "🚨" : t.deadlineMs - NOW <= 48 * 3600000 ? "⏰" : "▫️";
    return `- [ ] ${flag} ${t.content || "(không mô tả)"} — ${assigneeStr(t)} — ${t.deadlineLabel} <${t.permalink}|xem>`;
  });
  const text = `✅ *Checklist follow-up cuối ngày* (${open.length})\n` + lines.join("\n");
  await postToSam(text);
  save(s);
  log(`checklist xong — ${open.length} task`);
}

// ================= SCAN-ONLY (test, không gửi gì) =================
async function scanOnly() {
  const s = load();
  await scan(s);
  const open = openTasks(s).sort((a, b) => a.deadlineMs - b.deadlineMs);
  log(`--- ${open.length} task đang mở ---`);
  for (const t of open) {
    const th = thresholds(t.createdMs, t.deadlineMs);
    console.log(
      `• ${t.content.slice(0, 70)} | giao: ${assigneeStr(t)} | DL ${t.deadlineLabel} (${humanLeft(
        t.deadlineMs
      )}) | sent:[${t.remindersSent.join(",")}] | T80=${new Date(th.t80).toLocaleString("vi-VN")}`
    );
  }
  if (process.env.ELON_SAVE === "1") save(s);
}

// ================= MAIN =================
try {
  if (cmd === "heartbeat") await heartbeat();
  else if (cmd === "digest") await digest();
  else if (cmd === "checklist") await checklist();
  else if (cmd === "scan") await scanOnly();
  else {
    console.error(`Unknown command: ${cmd} (dùng heartbeat|digest|checklist|scan)`);
    process.exit(1);
  }
} catch (e) {
  log(`ERROR: ${(e as Error).message}`);
  process.exit(1);
}
