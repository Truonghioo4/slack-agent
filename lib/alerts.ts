// Luật cảnh báo trên snapshot (spec 2026-10-01 §alerts) — hàm thuần, state ở data/alerts.json.
// Chỉ báo khi trạng thái ĐỔI (mới xuất hiện hoặc leo bậc), cooldown 12h mỗi khoá, quiet hours
// 22:00–07:00 và ngày nghỉ (trừ pipeline fail, máy crit). Lần chạy đầu chỉ chốt mốc, không báo — chống burst khi deploy.

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "fs";
import { dirname } from "path";
import { loadConfig } from "./config.ts";
import { businessDays } from "./sources/jira.ts";
import type { Item } from "./sources/types.ts";

const DATA_PATH = process.env.BOT_ALERTS_PATH || `${loadConfig().paths.dataDir}/alerts.json`;
export const COOLDOWN_MS = 12 * 3600_000;
export const STALE_DAYS = 2;
const QUIET_FROM = 22;
const QUIET_TO = 7;

export interface AlertState {
  version: number;
  seeded?: boolean;
  keys: Record<string, { state: string; firedAt: number }>;
}

export interface Alert {
  key: string;
  type: "pipeline" | "stale" | "blocker" | "deadline" | "sla" | "machine";
  state: string;
  item: Item;
  label: string;
}

/** Mọi cảnh báo ĐANG đúng với 1 item (chưa xét đã báo hay chưa). */
export function candidates(it: Item, now: number): Alert[] {
  const out: Alert[] = [];
  const add = (type: Alert["type"], state: string, label: string) => out.push({ key: `${it.source}:${it.id}:${type}`, type, state, item: it, label });

  if (it.kind === "pipeline.failed") add("pipeline", "failed", "pipeline fail");
  if (it.source === "machine") add("machine", it.status ?? "warn", "máy vượt mức guide");
  if ((it.kind === "mr.mine" || it.kind === "mr.review") && businessDays(it.updatedAt, now) >= STALE_DAYS)
    add("stale", "stale", it.kind === "mr.review" ? `MR chờ anh review ≥${STALE_DAYS} ngày` : `MR im ≥${STALE_DAYS} ngày`);
  if (it.source === "jira") {
    if (/^(Doing|In Progress)$/.test(it.status ?? "") && businessDays(it.updatedAt, now) >= STALE_DAYS)
      add("stale", "stale", `task đang làm không cập nhật ≥${STALE_DAYS} ngày`);
    if (it.waitingOn?.startsWith("blocked by")) add("blocker", "blocked", it.waitingOn);
    else if (/^(Highest|Blocker)$/.test(it.priority ?? "")) add("blocker", "highest", `priority ${it.priority}`);
  }
  if (it.dueAt && it.waitingOn === "me") {
    if (it.dueAt < now) add("deadline", "overdue", "quá deadline");
    else if (it.dueAt - now < 24 * 3600_000) add("deadline", "due24h", "deadline < 24h");
  }
  if (typeof it.slaPct === "number" && it.waitingOn === "me") {
    if (it.slaPct >= 100) add("sla", "sla100", `SLA ${it.slaPct}%`);
    else if (it.slaPct >= 80) add("sla", "sla80", `SLA ${it.slaPct}%`);
  }
  return out;
}

export function inQuietHours(now: number): boolean {
  const h = new Date(now).getHours();
  return h >= QUIET_FROM || h < QUIET_TO;
}

/** Ngày chủ nghỉ (mặc định T7/CN theo schedule.businessDays) — chủ chốt 2026-10-03: cuối tuần không báo. */
export function isOffDay(now: number, workdays = loadConfig().schedule.businessDays): boolean {
  return !workdays.includes(new Date(now).getDay());
}

/** Trả cảnh báo cần báo NGAY và state mới. Không đụng I/O. `failed` = nguồn lấy lỗi lượt này: item của
 *  nguồn đó vắng mặt KHÔNG có nghĩa là hết vượt mức. */
export function evaluate(
  items: Item[],
  prev: AlertState,
  now: number,
  opts: { failed?: string[]; workdays?: number[] } = {}
): { fire: Alert[]; next: AlertState } {
  const next: AlertState = { version: 1, seeded: true, keys: {} };
  const fire: Alert[] = [];
  const quiet = inQuietHours(now) || isOffDay(now, opts.workdays);
  for (const a of items.flatMap((it) => candidates(it, now))) {
    const old = prev.keys[a.key];
    const changed = !old || old.state !== a.state;
    const cooled = !old || now - old.firedAt >= COOLDOWN_MS;
    // pipeline fail và máy ở mức crit (sắp ngủ / hết đĩa / swap nặng) báo cả đêm: để sáng là agent đã chết
    const deferred = quiet && a.type !== "pipeline" && !(a.type === "machine" && a.state === "crit");
    if (prev.seeded && changed && cooled && !deferred) {
      fire.push(a);
      next.keys[a.key] = { state: a.state, firedAt: now };
    } else if (!prev.seeded) {
      next.keys[a.key] = { state: a.state, firedAt: now }; // lần đầu: chốt mốc, không báo
    } else if (old) {
      next.keys[a.key] = old; // giữ mốc cũ: hết cooldown/quiet mà vẫn đổi thì nhịp sau báo
    }
    // khoá đang deferred mà chưa từng báo: không ghi → nhịp sau (hết quiet hours) báo
  }
  // Khoá không còn vượt mức: GIỮ mốc tới hết cooldown rồi mới bỏ. Bỏ ngay thì chỉ số dao động quanh
  // ngưỡng (đĩa 29G↔30G, swap 1.9↔2.1G) báo lại mỗi 15' — đo 2026-10-01: 3 lần trong 45'.
  // Nguồn lấy lỗi (mạng chập): giữ nguyên khoá của nó dù quá cooldown — đo 2026-10-03: GitLab lỗi 1 nhịp
  // lúc 22:45 làm rơi khoá "MR !370 im", nhịp sau MR hiện lại thành cảnh báo MỚI, báo lặp 07:00 Chủ nhật.
  const failed = new Set(opts.failed ?? []);
  for (const [key, old] of Object.entries(prev.keys)) {
    if (!next.keys[key] && (now - old.firedAt < COOLDOWN_MS || failed.has(key.split(":")[0]))) next.keys[key] = old;
  }
  return { fire, next };
}

export function render(alerts: Alert[]): string {
  const icon: Record<Alert["type"], string> = { pipeline: "🔴", stale: "🐢", blocker: "⛔", deadline: "⏰", sla: "📉", machine: "🖥️" };
  const lines = alerts.map((a) => `${icon[a.type]} *${a.label}* — ${a.item.url ? `<${a.item.url}|${a.item.title}>` : a.item.title}`);
  return `🚨 *Cảnh báo* (${alerts.length})\n${lines.join("\n")}`;
}

export function load(): AlertState {
  if (!existsSync(DATA_PATH)) return { version: 1, keys: {} };
  try {
    return { version: 1, keys: {}, ...JSON.parse(readFileSync(DATA_PATH, "utf-8")) };
  } catch {
    return { version: 1, keys: {} };
  }
}

export function save(s: AlertState): void {
  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(`${DATA_PATH}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${DATA_PATH}.tmp`, DATA_PATH);
}
