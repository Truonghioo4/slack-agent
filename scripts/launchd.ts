#!/usr/bin/env bun
// Sinh + nạp LaunchAgent cho bot và Hermes ở user hiện tại — theo guide user-work-24-7 §4:
// KeepAlive + ThrottleInterval (chết tự bật, không crash-loop), ProcessType Background + Nice 10 +
// LowPriorityIO (macOS đẩy sang E-core, nhường P-core cho IDE/Orca), PATH khai rõ (PATH của launchd
// tối thiểu → "command not found").
//
//   bun run scripts/launchd.ts install     # ghi plist vào ~/Library/LaunchAgents rồi bootstrap
//   bun run scripts/launchd.ts install guest   # chỉ job nêu tên — không làm gián đoạn hermes đang trả lời
//   bun run scripts/launchd.ts uninstall   # bootout + xoá plist
//   bun run scripts/launchd.ts status      # state / pid / last exit từng job
//   bun run scripts/launchd.ts print       # in plist ra stdout, không đụng gì
//
// Vòng lặp (heartbeat/bridge/hermes) = chạy 1 lượt rồi thoát, KeepAlive bật lại sau ThrottleInterval:
// không cần `while true` và không bao giờ bị giết giữa lượt (khác cron_restart của pm2).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME = homedir();
const AGENTS = `${HOME}/Library/LaunchAgents`;
const LOGS = `${HOME}/logs`;
const config = loadConfig();
const SLUG = (config.bot.name || "bot").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "") || "bot";
const PATH = [`${HOME}/.local/bin`, `${HOME}/.bun/bin`, `${HOME}/bin`, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");

function which(cmd: string): string {
  try {
    return execFileSync("/usr/bin/which", [cmd], { encoding: "utf8", env: { PATH } }).trim();
  } catch {
    return "";
  }
}
const BUN = process.env.BUN_BIN || which("bun") || process.execPath;
const HERMES = process.env.HERMES_BIN || `${HOME}/.local/bin/hermes`;
// Hermes chạy TRONG brain: tự nạp `.hermes.md` (con trỏ tới rules/profile/memory) từ thư mục làm việc.
const BRAIN = process.env.BRAIN_DIR || `${HOME}/Workspaces/MyOwnBrain`;

type Cal = { Minute?: number; Hour?: number; Weekday?: number };
interface Job {
  name: string;
  args: string[];
  cwd?: string; // mặc định là repo bot
  keepAlive?: number; // ThrottleInterval (giây) — có giá trị = job chạy liên tục
  calendar?: Cal[];
}

const WEEKDAYS = [1, 2, 3, 4, 5];
const every = (minutes: number[], hours?: number[], days?: number[]): Cal[] =>
  (days ?? [undefined]).flatMap((d) =>
    (hours ?? [undefined]).flatMap((h) =>
      minutes.map((m) => ({ Minute: m, ...(h === undefined ? {} : { Hour: h }), ...(d === undefined ? {} : { Weekday: d }) }))
    )
  );

export const JOBS: Job[] = [
  { name: "heartbeat", args: [BUN, "run", "runner.ts", "heartbeat"], keepAlive: 60 },
  { name: "bridge", args: [BUN, "run", "runner.ts", "bridge"], keepAlive: 30 },
  { name: "guest", args: [BUN, "run", "runner.ts", "guest"], keepAlive: 120 }, // 2 search/lượt; search.messages của app chịu ~12/phút chung với bridge — tắt bằng guest.enabled
  { name: "hermes", args: [HERMES, "gateway", "run"], keepAlive: 30, cwd: existsSync(`${BRAIN}/.hermes.md`) ? BRAIN : undefined },
  { name: "snapshot", args: [BUN, "run", "runner.ts", "snapshot"], calendar: every([0, 15, 30, 45]) },
  { name: "mentions", args: [BUN, "run", "runner.ts", "mentions"], calendar: every([0, 30]) },
  { name: "memsync", args: [BUN, "run", "runner.ts", "memsync"], calendar: every([20], [8], WEEKDAYS) }, // T7/CN chủ nghỉ — không báo (2026-10-03)
  { name: "brief", args: [BUN, "run", "runner.ts", "brief"], calendar: every([30], [8], WEEKDAYS) },
  { name: "report", args: [BUN, "run", "runner.ts", "report"], calendar: every([30], [17], WEEKDAYS) },
  { name: "nudge", args: [BUN, "run", "runner.ts", "nudge"], calendar: every([0, 30], [8, 9, 10, 11, 12, 13, 14, 15, 16, 17], WEEKDAYS) },
  { name: "digest", args: [BUN, "run", "runner.ts", "digest"], calendar: every([45], [8], WEEKDAYS) },
  { name: "checklist", args: [BUN, "run", "runner.ts", "checklist"], calendar: every([0], [18], WEEKDAYS) },
];

export const label = (j: Job) => `com.work.${SLUG}.${j.name}`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const str = (s: string) => `<string>${esc(s)}</string>`;

export function plist(j: Job): string {
  // SLACK_BOT_DIR: để Hermes (chạy trong brain) gọi được `bun run $SLACK_BOT_DIR/runner.ts propose …`
  const env: Record<string, string> = { PATH, HOME, BUN_NO_AUTO_INSTALL: "1", DO_NOT_TRACK: "1", SLACK_BOT_DIR: REPO };
  if (config.schedule.tz) env.TZ = config.schedule.tz;
  const cal = j.calendar
    ? `<key>StartCalendarInterval</key><array>${j.calendar
        .map((c) => `<dict>${Object.entries(c).map(([k, v]) => `<key>${k}</key><integer>${v}</integer>`).join("")}</dict>`)
        .join("")}</array>`
    : "";
  const alive = j.keepAlive ? `<key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>${j.keepAlive}</integer>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key>${str(label(j))}
<key>ProgramArguments</key><array>${j.args.map(str).join("")}</array>
<key>WorkingDirectory</key>${str(j.cwd ?? REPO)}
<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key>${str(v)}`).join("")}</dict>
<key>RunAtLoad</key>${j.keepAlive ? "<true/>" : "<false/>"}
${alive}${cal}
<key>ProcessType</key><string>Background</string>
<key>Nice</key><integer>10</integer>
<key>LowPriorityIO</key><true/>
<key>StandardOutPath</key>${str(`${LOGS}/${label(j)}.log`)}
<key>StandardErrorPath</key>${str(`${LOGS}/${label(j)}.err`)}
</dict></plist>
`;
}

const uid = () => execFileSync("/usr/bin/id", ["-u"], { encoding: "utf8" }).trim();
function launchctl(...args: string[]): string {
  try {
    return execFileSync("/bin/launchctl", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e: any) {
    return `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
}

/** pm2 còn chạy app của bot ở user này → nạp launchd nữa là mọi job chạy 2 lần (trả lời 2 lần). */
function pm2Running(): string[] {
  try {
    const list = JSON.parse(execFileSync(which("pm2") || "pm2", ["jlist"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    return list
      .filter((a: any) => (a.name.startsWith(`${SLUG}-`) || a.name === "hermes-gateway") && a.pm2_env?.status === "online")
      .map((a: any) => a.name);
  } catch {
    return [];
  }
}

const cmd = process.argv[2] ?? "status";
if (import.meta.main) {
  if (cmd === "print") {
    for (const j of JOBS) console.log(`<!-- ${AGENTS}/${label(j)}.plist -->\n${plist(j)}`);
  } else if (cmd === "install") {
    const pm2 = pm2Running();
    if (pm2.length) {
      console.error(`pm2 đang chạy ${pm2.join(", ")} — dừng trước: pm2 delete ${pm2.join(" ")} && pm2 save`);
      process.exit(1);
    }
    if (!existsSync(BUN)) throw new Error(`không thấy bun ở ${BUN}`);
    mkdirSync(AGENTS, { recursive: true });
    mkdirSync(LOGS, { recursive: true });
    const only = process.argv.slice(3);
    for (const j of JOBS.filter((x) => !only.length || only.includes(x.name))) {
      if (j.name === "hermes" && !existsSync(HERMES)) {
        console.warn(`bỏ qua hermes: chưa có ${HERMES} (chạy scripts/hermes-setup.sh)`);
        continue;
      }
      const path = `${AGENTS}/${label(j)}.plist`;
      const target = `gui/${uid()}/${label(j)}`;
      launchctl("bootout", target);
      // bootout trả về NGAY nhưng job cũ có thể chưa thoát (hermes gateway dọn dẹp vài giây) —
      // bootstrap lúc đó lỗi im lặng và job biến mất (đo 2026-10-01). Chờ job cũ gỡ hẳn.
      for (let i = 0; i < 30 && /state = /.test(launchctl("print", target)); i++) Bun.sleepSync(500);
      writeFileSync(path, plist(j));
      const out = launchctl("bootstrap", `gui/${uid()}`, path);
      console.log(`${out.trim() ? "✗" : "✓"} ${label(j)}${out.trim() ? ` — ${out.trim()}` : ""}`);
    }
  } else if (cmd === "uninstall") {
    for (const j of JOBS) {
      launchctl("bootout", `gui/${uid()}/${label(j)}`);
      const path = `${AGENTS}/${label(j)}.plist`;
      if (existsSync(path)) unlinkSync(path);
      console.log(`– ${label(j)}`);
    }
  } else if (cmd === "status") {
    for (const j of JOBS) {
      const out = launchctl("print", `gui/${uid()}/${label(j)}`);
      const pick = (k: string) => new RegExp(`^\\s*${k} = (.+)$`, "m").exec(out)?.[1] ?? "-";
      console.log(`${label(j).padEnd(36)} state=${pick("state")} pid=${pick("pid")} last exit=${pick("last exit code")}`);
    }
  } else {
    console.error("dùng: bun run scripts/launchd.ts install|uninstall|status|print");
    process.exit(1);
  }
}
