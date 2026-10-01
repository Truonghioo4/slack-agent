// Đẩy cảnh báo GẤP sang Telegram (chủ chọn 2026-10-01: brief/report vẫn ở Slack, Telegram chỉ nhận thứ
// cần điện thoại reo). Đi qua `hermes send` — dùng lại token Telegram của Hermes, không LLM, không gateway.
// Telegram chưa cấu hình (thiếu TELEGRAM_BOT_TOKEN/ALLOWED_USERS trong ~/.hermes/.env) → bỏ qua im lặng.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { promisify } from "node:util";
import type { Alert } from "./alerts.ts";

const run = promisify(execFile);
const HERMES_ENV = `${homedir()}/.hermes/.env`;
const HERMES_BIN = process.env.HERMES_BIN || `${homedir()}/.local/bin/hermes`;

/** Chat id nhận cảnh báo = user id đầu tiên trong allowlist (DM giữa chủ và bot Telegram). */
export function telegramTarget(envText: string): string | null {
  const get = (k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(envText)?.[1]?.trim() ?? "";
  if (!get("TELEGRAM_BOT_TOKEN")) return null;
  const user = get("TELEGRAM_ALLOWED_USERS").split(",")[0]?.trim();
  return user && /^-?\d+$/.test(user) ? `telegram:${user}` : null;
}

/** Cảnh báo nào đáng làm điện thoại reo: pipeline fail, máy mức crit, deadline đã quá. */
export function isUrgent(a: Alert): boolean {
  return a.type === "pipeline" || (a.type === "machine" && a.state === "crit") || (a.type === "deadline" && a.state === "overdue");
}

/** Bỏ cú pháp Slack (<url|chữ>, *đậm*) cho Telegram đọc được dạng chữ thường. */
export function plain(text: string): string {
  return text.replace(/<([^|>]+)\|([^>]+)>/g, "$2 ($1)").replace(/<@U[A-Z0-9]+>\s*/g, "").replace(/\*([^*\n]+)\*/g, "$1");
}

export async function notifyTelegram(text: string): Promise<boolean> {
  if (!existsSync(HERMES_ENV) || !existsSync(HERMES_BIN)) return false;
  const target = telegramTarget(readFileSync(HERMES_ENV, "utf-8"));
  if (!target) return false;
  try {
    await run(HERMES_BIN, ["send", "-q", "-t", target, plain(text)], { timeout: 60_000 });
    return true;
  } catch (e) {
    console.error(`[telegram] gửi hỏng: ${(e as Error).message.slice(0, 200)}`);
    return false;
  }
}
