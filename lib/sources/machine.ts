// Sức khoẻ máy (guide user-work-24-7 §6, mac mini M4 16G/256G). Mức OK theo guide:
// memory free > 20% · swap < 2G · đĩa trống > 30G · load < 6 · sleep 0 + autorestart 1.
// Chỉ đẻ item khi VƯỢT mức — snapshot không có item "machine" nghĩa là máy ổn.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Item } from "./types.ts";

const run = promisify(execFile);

export const LIMITS = { memFreePct: 20, swapGB: 2, diskFreeGB: 30, load: 6 };

export interface Health {
  memFreePct: number | null;
  swapUsedGB: number | null;
  diskFreeGB: number | null;
  load1: number | null;
  sleep: number | null;
  autorestart: number | null;
}

const num = (re: RegExp, s: string) => {
  const m = re.exec(s);
  return m ? Number(m[1]) : null;
};

export function parseHealth(o: { mem: string; swap: string; df: string; load: string; pmset: string }): Health {
  const dfCols = o.df.trim().split("\n").pop()!.trim().split(/\s+/);
  const swapM = num(/used = ([\d.]+)M/, o.swap);
  return {
    memFreePct: num(/memory free percentage:\s*(\d+)%/, o.mem),
    swapUsedGB: swapM === null ? null : Math.round((swapM / 1024) * 10) / 10,
    diskFreeGB: dfCols.length > 3 && /^\d+$/.test(dfCols[3]) ? Math.round(Number(dfCols[3]) / 1048576) : null, // df -k
    load1: num(/\{\s*([\d.]+)/, o.load),
    sleep: num(/^\s*sleep\s+(\d+)/m, o.pmset),
    autorestart: num(/^\s*autorestart\s+(\d+)/m, o.pmset),
  };
}

/** Item cho từng chỉ số VƯỢT mức guide. `state` gắn mức để alert chỉ báo khi đổi bậc. */
export function healthItems(h: Health, now = Date.now()): Item[] {
  const out: Item[] = [];
  const add = (id: string, title: string, status: string) =>
    out.push({ source: "machine", kind: `machine.${id}`, id, title, url: "", waitingOn: "me", status, updatedAt: now });
  if (h.memFreePct !== null && h.memFreePct < LIMITS.memFreePct)
    add("mem", `RAM còn ${h.memFreePct}% (< ${LIMITS.memFreePct}%) — đóng tab Chrome/agent thừa`, h.memFreePct < 10 ? "crit" : "warn");
  if (h.swapUsedGB !== null && h.swapUsedGB > LIMITS.swapGB)
    // macOS không trả swap về tới khi reboot: swap cao mà RAM còn trống = vết cũ, chỉ nhắc nhẹ.
    // Chỉ "crit" (báo đêm + Telegram) khi swap cao VÀ RAM đang thật sự cạn.
    add(
      "swap",
      `swap ${h.swapUsedGB}G (> ${LIMITS.swapGB}G)${(h.memFreePct ?? 100) < LIMITS.memFreePct ? " và RAM cạn — giảm agent/build song song" : " — RAM vẫn còn, có thể là vết cũ, reboot sẽ hết"}`,
      h.swapUsedGB > 4 && (h.memFreePct ?? 100) < LIMITS.memFreePct ? "crit" : "warn"
    );
  if (h.diskFreeGB !== null && h.diskFreeGB < LIMITS.diskFreeGB)
    add("disk", `đĩa trống ${h.diskFreeGB}G (< ${LIMITS.diskFreeGB}G) — dọn theo guide §6`, h.diskFreeGB < 15 ? "crit" : "warn");
  if (h.load1 !== null && h.load1 >= LIMITS.load) add("load", `load ${h.load1} (≥ ${LIMITS.load})`, "warn");
  if (h.sleep !== null && h.sleep !== 0) add("sleep", `pmset sleep = ${h.sleep} — máy sẽ ngủ, agent dừng`, "crit");
  if (h.autorestart !== null && h.autorestart !== 1) add("autorestart", "pmset autorestart = 0 — mất điện không tự bật", "warn");
  return out;
}

/** Đúng dòng health check của guide §6 (cho bài test 5). */
export function healthLine(h: Health): string {
  const ok = healthItems(h).length === 0;
  return (
    `mem free ${h.memFreePct ?? "?"}% · swap ${h.swapUsedGB ?? "?"}G · đĩa trống ${h.diskFreeGB ?? "?"}G · ` +
    `load ${h.load1 ?? "?"} · sleep ${h.sleep ?? "?"} · autorestart ${h.autorestart ?? "?"} → ${ok ? "OK" : "VƯỢT MỨC"}`
  );
}

async function out(cmd: string, args: string[]): Promise<string> {
  try {
    return (await run(cmd, args, { timeout: 15_000 })).stdout;
  } catch {
    return "";
  }
}

export async function readHealth(): Promise<Health> {
  const [mem, swap, df, load, pmset] = await Promise.all([
    out("/usr/bin/memory_pressure", []),
    out("/usr/sbin/sysctl", ["-n", "vm.swapusage"]),
    out("/bin/df", ["-k", "/"]),
    out("/usr/sbin/sysctl", ["-n", "vm.loadavg"]),
    out("/usr/bin/pmset", ["-g"]),
  ]);
  return parseHealth({ mem, swap, df, load, pmset });
}

export async function collectMachine(): Promise<Item[]> {
  return healthItems(await readHealth());
}
