#!/usr/bin/env bun
// elon real-time daemon (Stage 2) — Socket Mode.
// - app_mention ở channel: Haiku phân luồng → xử lý NGAY, reply trong thread gốc AS SAM (xoxp).
// - message trong DM Sam: trợ lý hội thoại (Opus), trả lời AS ELON (bot).
// CHỈ Sam (US59J9CRM). Reaction trạng thái để BOT (khác Sam → không tự-đóng-task).
// Nhận event vẫn cần bot (app_token) + bot là member channel (auto-join public).

import { SocketModeClient } from "@slack/socket-mode";
import { readFileSync, appendFileSync } from "fs";
import { routeMention, executeMention } from "./lib/route";
import { buildFollowup, baseRecord } from "./lib/task";
import { appendInbox, knownIds } from "./lib/store";
import {
  postThread,
  postToSam,
  botPost,
  botReact,
  botUnreact,
  botJoin,
  threadContext,
  getPermalink,
  SAM_UID,
  SAM_DM,
  type SearchMatch,
} from "./lib/slack";

const KEYS_PATH = process.env.AG_KEYS_PATH || `${process.env.HOME}/Desktop/sources/ceo-brain/private/ag_keys.json`;
const APP_TOKEN: string = JSON.parse(readFileSync(KEYS_PATH, "utf-8")).slack_elon_bot.app_token;
const LOG = `${process.env.HOME}/Library/Logs/com.avada.elon-daemon.log`;
const processed = knownIds();

function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  process.stdout.write(line);
  try {
    appendFileSync(LOG, line);
  } catch {}
}
process.on("unhandledRejection", (r: any) => log(`unhandledRejection: ${r?.message || r}`));
process.on("uncaughtException", (e: any) => log(`uncaughtException: ${e?.message || e}`));

/** Reply trong thread AS SAM; không được thì fallback DM Sam. */
async function reply(channel: string, ts: string, text: string, permalink: string) {
  const r = await postThread(channel, ts, text);
  if (!r.ok) {
    log(`postThread fail (${r.error}) → DM Sam`);
    await postToSam(`${text}\n<${permalink}|↗ nguồn>`);
  }
}

async function handleMention(event: any) {
  if (event.user !== SAM_UID) return; // chỉ Sam
  const channel: string = event.channel;
  const ts: string = event.ts;
  const text: string = event.text ?? "";
  const id = `${channel}:${ts}`;
  if (processed.has(id)) return;
  processed.add(id);

  log(`mention ${channel} ${ts}: ${text.slice(0, 80)}`);
  await botJoin(channel); // để bot nhận event lần sau + được react
  await botReact(channel, ts, "hourglass_flowing_sand");

  const ctx = await threadContext(channel, event.thread_ts ?? "", ts);
  const permalink = await getPermalink(channel, ts);
  const createdMs = Math.round(parseFloat(ts) * 1000);
  const route = await routeMention(text, ctx);
  await botUnreact(channel, ts, "hourglass_flowing_sand");

  if (!route) {
    await reply(channel, ts, "⚠️ elon chưa rõ ý anh — anh nói cụ thể hơn giúp em nhé.", permalink);
    appendInbox(baseRecord(id, channel, ts, createdMs, "IGNORE", permalink, "route-error"));
    await botReact(channel, ts, "question");
    return;
  }
  log(`  → ${route.lane}`);

  if (route.lane === "IGNORE") {
    appendInbox(baseRecord(id, channel, ts, createdMs, "IGNORE", permalink, "ignored"));
    return;
  }

  if (route.lane === "ACTION_NOW" || route.lane === "QUESTION") {
    const tier = route.model_override === "opus" ? "opus" : "sonnet";
    await botReact(channel, ts, "hourglass_flowing_sand");
    const result = await executeMention(text, ctx, tier);
    await botUnreact(channel, ts, "hourglass_flowing_sand");
    await reply(channel, ts, result, permalink);
    await botReact(channel, ts, "white_check_mark");
    const rec = baseRecord(id, channel, ts, createdMs, route.lane, permalink, "executed");
    rec.content = route.content;
    appendInbox(rec);
    return;
  }

  // FOLLOW_UP / REMIND_ME
  const m: SearchMatch = { channelId: channel, channelName: channel, ts, user: SAM_UID, text, permalink };
  const rec = await buildFollowup(id, m, createdMs, route, permalink);
  appendInbox(rec);
  if (rec.needsDeadline) {
    await reply(
      channel,
      ts,
      `📌 elon đã ghi nhận. <@${SAM_UID}> cho xin *deadline* việc này với (reply thread này). Không thì sau 6h dùng mặc định *+2 ngày (${rec.deadlineLabel})*.`,
      permalink
    );
    await botReact(channel, ts, "question");
  } else {
    await reply(
      channel,
      ts,
      `📌 elon đang theo dõi — deadline *${rec.deadlineLabel}*. Xong thì react ✅ hoặc reply "done @elon".`,
      permalink
    );
    await botReact(channel, ts, "pushpin");
  }
}

async function handleDM(event: any) {
  if (event.channel !== SAM_DM || event.user !== SAM_UID || event.bot_id || event.subtype) return;
  const text: string = event.text ?? "";
  if (!text.trim()) return;
  log(`DM: ${text.slice(0, 80)}`);
  await botReact(event.channel, event.ts, "hourglass_flowing_sand");
  const result = await executeMention(text, null, "opus"); // trợ lý hội thoại
  await botUnreact(event.channel, event.ts, "hourglass_flowing_sand");
  await botPost(event.channel, result, event.ts); // trả lời AS ELON trong DM
  await botReact(event.channel, event.ts, "white_check_mark");
}

async function main() {
  const client = new SocketModeClient({ appToken: APP_TOKEN });
  client.on("slack_event", async (args: any) => {
    try {
      if (typeof args?.ack === "function") await args.ack();
    } catch {}
    const event = args?.event ?? args?.body?.event;
    if (!event) return;
    if (event.type === "app_mention") handleMention(event).catch((e) => log(`mention err: ${e?.message || e}`));
    else if (event.type === "message") handleDM(event).catch((e) => log(`dm err: ${e?.message || e}`));
  });
  client.on("connected", () => log("Socket Mode connected"));
  client.on("reconnecting", () => log("reconnecting..."));
  await client.start();
  log(`elon-daemon running (posts AS SAM/xoxp; bỏ qua ${processed.size} id đã biết).`);

  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, async () => {
      log(`${sig} — shutting down`);
      await client.disconnect().catch(() => {});
      process.exit(0);
    });
  }
}

await main();
