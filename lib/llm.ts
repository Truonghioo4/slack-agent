// Spawn `claude` CLI (dùng OAuth token có sẵn trên máy — như slack-digest/elon-bot).
// Dùng alias model (haiku|sonnet|opus) => TỰ động lấy bản mới nhất của mỗi tier.

import { spawn } from "child_process";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const CLAUDE_BIN = config.paths.claudeBin;
const CEO_BRAIN_DIR = config.paths.workDir;

export type Tier = "haiku" | "sonnet" | "opus";

export interface ClaudeResult {
  stdout: string;
  exitCode: number;
  timedOut: boolean; // bị giết vì quá timeoutMs (khác hẳn lỗi thường — caller cần báo chủ)
}

// Chặn tool cho mọi lượt chạy không cần tool (router, parse deadline) và BẮT BUỘC cho
// input đến từ NGƯỜI KHÁC với chủ. Phải có cả Grep/Glob — hai tool đó đọc được nội dung file,
// tức đọc được `private/` (lương, API key). Task cũng chặn: subagent mang tool riêng của nó.
// (Không có "SlashCommand" — CLI báo "matches no known tool", chỉ tổ gây warning mỗi lượt chạy.)
const NO_TOOLS = "Bash,BashOutput,KillShell,Edit,Write,NotebookEdit,Read,Glob,Grep,WebFetch,WebSearch,Task";

/**
 * Notracking, giống `cc --notrack` của claude-tracking: launchd (claude-telemetry) đặt
 * CLAUDE_CODE_ENABLE_TELEMETRY=1 + OTEL_LOG_USER_PROMPTS=1 cho MỌI job, nên mỗi prompt của bot
 * (tin nhắn, email, snapshot của người khác) bị đẩy lên Grafana. Tắt cho mọi lần bot gọi claude.
 */
export const NO_TRACKING_ENV = { CLAUDE_CODE_ENABLE_TELEMETRY: "0" };

/**
 * Chạy claude headless. `tier` là alias → luôn map tới model mới nhất của tier đó.
 * router (phân luồng) nên KHÔNG cần tool → dùng --disallowedTools để nhanh & rẻ.
 */
export function runClaude(
  prompt: string,
  tier: Tier,
  opts: { timeoutMs?: number; noTools?: boolean; cwd?: string } = {}
): Promise<ClaudeResult> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60 * 1000;
  const args = ["-p", prompt, "--model", tier, "--permission-mode", "bypassPermissions"];
  if (opts.noTools) args.push("--disallowedTools", NO_TOOLS);

  return new Promise((resolve) => {
    const child = spawn(CLAUDE_BIN, args, {
      cwd: opts.cwd ?? CEO_BRAIN_DIR,
      env: { ...process.env, HOME: process.env.HOME, ...NO_TRACKING_ENV },
    });
    child.stdin?.end(); // không có input → đóng ngay, khỏi chờ 3s
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (stderr) console.error(`[claude ${tier}] stderr: ${stderr.slice(0, 300)}`);
      if (timedOut)
        console.error(
          `[claude ${tier}] TIMEOUT sau ${timeoutMs >= 60000 ? `${Math.round(timeoutMs / 60000)} phút` : `${timeoutMs / 1000}s`}`
        );
      resolve({ stdout: stdout.trim(), exitCode: code ?? 1, timedOut });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      console.error(`[claude ${tier}] spawn error: ${err.message}`);
      resolve({ stdout: "", exitCode: 1, timedOut });
    });
  });
}

/** Công cụ duy nhất agent khách có — chỉ đọc. Danh sách TRẮNG qua `--tools`, không phải danh sách đen. */
export const GUEST_TOOLS = "Read,Grep,Glob";

/** Cờ CLI cho agent khách (tách hàm để test khẳng định được từng cờ an toàn). */
export function guestClaudeArgs(prompt: string, addDirs: string[]): string[] {
  return [
    "-p", prompt,
    "--model", "sonnet",
    "--tools", GUEST_TOOLS,
    // Chỉ settings của sandbox (.claude/settings.json: luật deny) — bỏ settings của chủ (allow rules,
    // additionalDirectories, hooks, plugin) để không quyền nào của chủ lọt sang khách.
    "--setting-sources", "project",
    // Không ai bấm duyệt: thao tác ngoài thư mục được phép bị từ chối luôn. KHÔNG bypassPermissions.
    "--permission-mode", "dontAsk",
    "--strict-mcp-config",
    ...addDirs.flatMap((d) => ["--add-dir", d]),
  ];
}

/**
 * Agent cho NGƯỜI KHÁC chủ (spec 2026-10-02-guest-access): cwd = sandbox, chỉ đọc, không memory/CLAUDE.md
 * của chủ. Ranh giới là công cụ + quyền, không phải lời dặn trong prompt.
 */
export function runGuestClaude(prompt: string, opts: { cwd: string; addDirs: string[]; timeoutMs: number }): Promise<ClaudeResult> {
  return new Promise((resolve) => {
    const child = spawn(CLAUDE_BIN, guestClaudeArgs(prompt, opts.addDirs), {
      cwd: opts.cwd,
      // Auto-memory + CLAUDE.md của chủ (MyOwnBrain/memory, ~/.claude/CLAUDE.md) bị nạp mặc định —
      // đo 2026-10-02: agent khách kể lại được nội dung memory của chủ khi chưa tắt hai biến này.
      env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", ...NO_TRACKING_ENV },
    });
    child.stdin?.end();
    let stdout = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", () => {});
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, opts.timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout: stdout.trim(), exitCode: code ?? 1, timedOut });
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ stdout: "", exitCode: 1, timedOut });
    });
  });
}
