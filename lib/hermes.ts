// Client Hermes API server (OpenAI Responses API, http://127.0.0.1:8642/v1) — dùng cho cầu nối DM.
// Dùng /v1/responses + `conversation` để server tự giữ lịch sử kèm tool call; /v1/chat/completions
// là stateless, phải tự gửi lại cả lịch sử.
// Hermes KHÔNG giữ token Slack: muốn nhắn ra ngoài thì trả khối ```draft``` — bot tách thành nháp.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getSecrets } from "./secrets.ts";

export const HERMES_URL = process.env.HERMES_API_URL || "http://127.0.0.1:8642/v1";

export interface HermesResult {
  ok: boolean;
  text: string;
  timedOut: boolean;
  error?: string;
}

/** Lấy chữ trả lời cuối từ body Responses API. Bỏ item `phase: "commentary"` (tiến độ giữa chừng). */
export function responseText(body: any): string {
  if (typeof body?.output_text === "string" && body.output_text.trim()) return body.output_text.trim();
  const parts: string[] = [];
  for (const item of body?.output ?? []) {
    if (item?.type !== "message" || item?.phase === "commentary") continue;
    for (const c of item.content ?? []) if (typeof c?.text === "string") parts.push(c.text);
  }
  return parts.join("\n").trim();
}

export async function askHermes(
  input: string,
  conversation: string,
  opts: { timeoutMs?: number; instructions?: string } = {}
): Promise<HermesResult> {
  const key = getSecrets().HERMES_API_KEY;
  if (!key) return { ok: false, text: "", timedOut: false, error: "thiếu HERMES_API_KEY" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20 * 60_000);
  try {
    const r = await fetch(`${HERMES_URL}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ input, conversation, store: true, ...(opts.instructions ? { instructions: opts.instructions } : {}) }),
      signal: ctrl.signal,
    });
    const body: any = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, text: "", timedOut: false, error: body?.error?.message || `HTTP ${r.status}` };
    return { ok: true, text: responseText(body), timedOut: false };
  } catch (e) {
    const timedOut = (e as Error).name === "AbortError";
    return { ok: false, text: "", timedOut, error: timedOut ? "timeout" : (e as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

export interface HermesDraft {
  channel: string;
  thread_ts?: string;
  label: string;
  text: string;
}

const DRAFT_BLOCK = /```draft\s*\n([\s\S]*?)\n```/g;
const CHANNEL_ID = /^[CDG][A-Z0-9]{6,}$/;
const TS = /^\d{9,}\.\d+$/;

/** Tách khối ```draft {json}``` khỏi câu trả lời. Khối hỏng/sai định dạng → bỏ, ghi vào `rejected`
 *  để báo chủ — không bao giờ đoán đích gửi. */
export function extractDrafts(text: string): { reply: string; drafts: HermesDraft[]; rejected: number } {
  const drafts: HermesDraft[] = [];
  let rejected = 0;
  const reply = text
    .replace(DRAFT_BLOCK, (_, json: string) => {
      try {
        const d = JSON.parse(json);
        const ok =
          d &&
          typeof d.channel === "string" &&
          CHANNEL_ID.test(d.channel) &&
          typeof d.text === "string" &&
          d.text.trim() &&
          (d.thread_ts === undefined || d.thread_ts === "" || (typeof d.thread_ts === "string" && TS.test(d.thread_ts)));
        if (!ok) throw new Error("bad");
        drafts.push({
          channel: d.channel,
          thread_ts: d.thread_ts || undefined,
          label: typeof d.label === "string" && d.label.trim() ? d.label.trim() : d.channel,
          text: d.text.trim(),
        });
      } catch {
        rejected++;
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { reply, drafts, rejected };
}

/** Mã phiên bản luật trình bày: hash khối `platform_hints:` trong config Hermes. Hermes giữ nguyên system
 *  prompt suốt một conversation → đổi luật mà giữ tên cũ thì bot vẫn trả lời kiểu cũ (đo 2026-10-02). */
export function hintRev(configYaml: string): string {
  const m = /^platform_hints:\n(?:[ \t].*\n?|\n)*/m.exec(configYaml);
  return m ? createHash("sha1").update(m[0]).digest("hex").slice(0, 6) : "";
}

const HERMES_CONFIG = process.env.HERMES_CONFIG_PATH || `${homedir()}/.hermes/config.yaml`;
// .hermes.md của brain cũng nằm trong system prompt → đổi nó cũng phải sang conversation mới.
const BRAIN = process.env.BRAIN_DIR || `${homedir()}/Workspaces/MyOwnBrain`;
const HERMES_CONTEXT = `${BRAIN}/.hermes.md`;
const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf-8") : "");

/** Nội dung mọi `memory/*.md` của brain, nối theo tên file. Hermes đọc memory một lần đầu hội thoại rồi giữ
 *  trong ngữ cảnh → memory đổi mà giữ tên hội thoại cũ thì bot vẫn làm theo bản cũ (đo 2026-10-05). */
export function memoryText(dir = `${BRAIN}/memory`): string {
  if (!existsSync(dir)) return "";
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => f + "\n" + read(join(dir, f)))
    .join("\n");
}

const currentRev = () => {
  const parts = hintRev(read(HERMES_CONFIG)) + read(HERMES_CONTEXT) + memoryText();
  return parts ? createHash("sha1").update(parts).digest("hex").slice(0, 6) : "";
};

/** Tên hội thoại Hermes cho 1 tin DM: theo thread nếu chủ nhắn trong thread, không thì theo ngày;
 *  kèm mã luật trình bày để đổi luật là sang conversation mới. */
export function conversationName(threadTs: string | undefined, now = new Date(), rev = currentRev()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const base = threadTs ? `dm-${threadTs}` : `dm-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  return rev ? `${base}-r${rev}` : base;
}
