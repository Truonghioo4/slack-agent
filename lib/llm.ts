// Spawn `claude` CLI (dùng OAuth token có sẵn trên máy — như slack-digest/elon-bot).
// Dùng alias model (haiku|sonnet|opus) => TỰ động lấy bản mới nhất của mỗi tier.

import { spawn } from "child_process";

const CLAUDE_BIN = process.env.CLAUDE_BIN || `${process.env.HOME}/.local/bin/claude`;
const CEO_BRAIN_DIR =
  process.env.CEO_BRAIN_DIR || `${process.env.HOME}/Desktop/sources/ceo-brain`;

export type Tier = "haiku" | "sonnet" | "opus";

export interface ClaudeResult {
  stdout: string;
  exitCode: number;
  timedOut: boolean; // bị giết vì quá timeoutMs (khác hẳn lỗi thường — caller cần báo Sam)
}

// Chặn tool cho mọi lượt chạy không cần tool (router, parse deadline) và BẮT BUỘC cho
// input đến từ NGƯỜI KHÁC Sam. Phải có cả Grep/Glob — hai tool đó đọc được nội dung file,
// tức đọc được `private/` (lương, API key). Task cũng chặn: subagent mang tool riêng của nó.
// (Không có "SlashCommand" — CLI báo "matches no known tool", chỉ tổ gây warning mỗi lượt chạy.)
const NO_TOOLS = "Bash,BashOutput,KillShell,Edit,Write,NotebookEdit,Read,Glob,Grep,WebFetch,WebSearch,Task";

/**
 * Chạy claude headless. `tier` là alias → luôn map tới model mới nhất của tier đó.
 * router (phân luồng) nên KHÔNG cần tool → dùng --disallowedTools để nhanh & rẻ.
 */
export function runClaude(
  prompt: string,
  tier: Tier,
  opts: { timeoutMs?: number; noTools?: boolean } = {}
): Promise<ClaudeResult> {
  const timeoutMs = opts.timeoutMs ?? 5 * 60 * 1000;
  const args = ["-p", prompt, "--model", tier, "--permission-mode", "bypassPermissions"];
  if (opts.noTools) args.push("--disallowedTools", NO_TOOLS);

  return new Promise((resolve) => {
    const child = spawn(CLAUDE_BIN, args, {
      cwd: CEO_BRAIN_DIR,
      env: { ...process.env, HOME: process.env.HOME },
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
