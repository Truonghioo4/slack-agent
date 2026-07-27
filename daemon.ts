#!/usr/bin/env bun
// elon real-time daemon (Stage 2) — Socket Mode.
// - app_mention ở channel: Haiku phân luồng → xử lý NGAY, reply trong thread gốc (auto-join public).
// - message trong DM Sam: trợ lý hội thoại (Opus) như elon-bot cũ.
// CHỈ Sam (US59J9CRM) mới được xử lý. Task FOLLOW_UP/REMIND_ME → append inbox cho poll nhắc.

import { SocketModeClient } from "@slack/socket-mode";
import { WebClient } from "@slack/web-api";
import { readFileSync, appendFileSync } from "fs";
import { routeMention, executeMention } from "./lib/route";
import { buildFollowup, baseRecord } from "./lib/task";
import { appendInbox, knownIds } from "./lib/store";
import { SAM_UID, SAM_DM, type SearchMatch } from "./lib/slack";

const KEYS_PATH = process.env.AG_KEYS_PATH || `${process.env.HOME}/Desktop/sources/ceo-brain/private/ag_keys.json`;
const keys = JSON.parse(readFileSync(KEYS_PATH, "utf-8")).slack_elon_bot;
const BOT_TOKEN: string = keys.bot_token;
const APP_TOKEN: string = keys.app_token;
const LOG = `${process.env.HOME}/Library/Logs/com.avada.elon-daemon.log`;

const web = new WebClient(BOT_TOKEN);
const processed = knownIds(); // bỏ qua id đã biết + event replay

function log(msg: string) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  process.stdout.write(line);
  try {
    appendFileSync(LOG, line);
  } catch {}
}
process.on("unhandledRejection", (r: any) => log(`unhandledRejection: ${r?.message || r}`));
process.on("uncaughtException", (e: any) => log(`uncaughtException: ${e?.message || e}`));

async function ensureJoined(channel: string) {
  if (!channel.startsWith("C")) return; // chỉ join public channel
  try {
    await web.conversations.join({ channel });
  } catch (e: any) {
    if (e?.data?.error !== "already_in_channel" && e?.data?.error !== "method_not_supported_for_channel_type")
      log(`join ${channel}: ${e?.data?.error || e}`);
  }
}

async function react(channel: string, ts: string, name: string) {
  try {
    await web.reactions.add({ channel, timestamp: ts, name });
  } catch (e: any) {
    if (e?.data?.error !== "already_reacted") log(`react ${name}: ${e?.data?.error || e}`);
  }
}
async function unreact(channel: string, ts: string, name: string) {
  try {
    await web.reactions.remove({ channel, timestamp: ts, name });
  } catch {}
}

/** Post trong thread gốc; nếu không được (không phải member/private) → fallback DM Sam. */
async function replyThreadOrDM(channel: string, ts: string, text: string, permalink: string) {
  try {
    await web.chat.postMessage({ channel, thread_ts: ts, text, unfurl_links: false });
  } catch (e: any) {
    if (e?.data?.error === "not_in_channel" || e?.data?.error === "channel_not_found") {
      await ensureJoined(channel);
      try {
        await web.chat.postMessage({ channel, thread_ts: ts, text, unfurl_links: false });
        return;
      } catch {}
    }
    log(`post channel fail (${e?.data?.error}) → DM fallback`);
    await web.chat.postMessage({ channel: SAM_DM, text: `${text}\n<${permalink}|↗ nguồn>`, unfurl_links: false });
  }
}

async function permalinkOf(channel: string, ts: string): Promise<string> {
  try {
    const r = await web.chat.getPermalink({ channel, message_ts: ts });
    return (r as any).permalink;
  } catch {
    return `https://avadaio.slack.com/archives/${channel}/p${ts.replace(".", "")}`;
  }
}

async function threadContext(channel: string, ts: string, threadTs?: string): Promise<string | null> {
  if (!threadTs || threadTs === ts) return null;
  try {
    const r: any = await web.conversations.replies({ channel, ts: threadTs, limit: 30 });
    return (r.messages ?? [])
      .filter((m: any) => m.ts !== ts && m.text)
      .map((m: any) => m.text)
      .join("\n")
      .slice(0, 3000);
  } catch {
    return null;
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
  await ensureJoined(channel);
  await react(channel, ts, "hourglass_flowing_sand");

  const ctx = await threadContext(channel, ts, event.thread_ts);
  const permalink = await permalinkOf(channel, ts);
  const createdMs = Math.round(parseFloat(ts) * 1000);
  const route = await routeMention(text, ctx);

  await unreact(channel, ts, "hourglass_flowing_sand");

  if (!route) {
    await replyThreadOrDM(channel, ts, "⚠️ elon chưa rõ ý anh — anh nói cụ thể hơn giúp em nhé.", permalink);
    appendInbox(baseRecord(id, channel, ts, createdMs, "IGNORE", permalink, "route-error"));
    await react(channel, ts, "question");
    return;
  }
  log(`  → ${route.lane}`);

  if (route.lane === "IGNORE") {
    appendInbox(baseRecord(id, channel, ts, createdMs, "IGNORE", permalink, "ignored"));
    return;
  }

  if (route.lane === "ACTION_NOW" || route.lane === "QUESTION") {
    const tier = route.model_override === "opus" ? "opus" : "sonnet";
    await react(channel, ts, "hourglass_flowing_sand");
    const result = await executeMention(text, ctx, tier);
    await unreact(channel, ts, "hourglass_flowing_sand");
    await replyThreadOrDM(channel, ts, result, permalink);
    await react(channel, ts, "white_check_mark");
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
    await replyThreadOrDM(
      channel,
      ts,
      `📌 elon đã ghi nhận việc này. <@${SAM_UID}> cho em xin *deadline* với ạ (reply ngay thread này). Không thì sau 6h em để mặc định *+2 ngày (${rec.deadlineLabel})*.`,
      permalink
    );
    await react(channel, ts, "question");
  } else {
    await replyThreadOrDM(
      channel,
      ts,
      `📌 elon đang theo dõi — deadline *${rec.deadlineLabel}*. Xong thì anh react ✅ hoặc reply "done @elon".`,
      permalink
    );
    await react(channel, ts, "pushpin");
  }
}

async function handleDM(event: any) {
  if (event.channel !== SAM_DM || event.user !== SAM_UID || event.bot_id || event.subtype) return;
  const text: string = event.text ?? "";
  if (!text.trim()) return;
  log(`DM: ${text.slice(0, 80)}`);
  await react(event.channel, event.ts, "hourglass_flowing_sand");
  const result = await executeMention(text, null, "opus"); // DM = trợ lý hội thoại, dùng Opus
  await unreact(event.channel, event.ts, "hourglass_flowing_sand");
  await web.chat.postMessage({ channel: event.channel, thread_ts: event.ts, text: result, unfurl_links: false });
  await react(event.channel, event.ts, "white_check_mark");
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
  log(`elon-daemon running (bỏ qua ${processed.size} id đã biết).`);

  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, async () => {
      log(`${sig} — shutting down`);
      await client.disconnect().catch(() => {});
      process.exit(0);
    });
  }
}

await main();
