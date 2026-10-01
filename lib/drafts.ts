// data/drafts.json (gitignored) — nháp tin sẽ gửi RA NGOÀI DM chủ (bằng tên chủ hoặc vào nhóm).
// Luật draft-only (spec 2026-10-01): không tin nào rời DM chủ khi chủ chưa duyệt. File này chỉ
// giữ state + phân tích lệnh duyệt (thuần, có test); gửi thật nằm ở lib/draftActions.ts.

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "fs";
import { dirname } from "path";
import { loadConfig } from "./config.ts";

const DATA_PATH = process.env.BOT_DRAFTS_PATH || `${loadConfig().paths.dataDir}/drafts.json`;
export const DRAFT_TTL_MS = 24 * 3600_000;

export interface DraftTarget {
  channel: string;
  threadTs?: string; // rỗng → tin top-level (vd report vào nhóm)
  label: string; // mô tả đích cho chủ đọc: "a Hưng — thread #team-4"
  permalink?: string;
}

export type DraftStatus = "pending" | "sending" | "sent" | "dropped" | "expired";

export interface Draft {
  n: number;
  kind?: "slack" | "brain-memory"; // rỗng = slack. brain-memory: duyệt thì ghi vào brain, không nhắn Slack
  target: DraftTarget;
  text: string;
  origin: string; // "nudge" | "inbox" | "report" | "hermes"
  createdAt: number;
  status: DraftStatus;
  sentAt?: number;
  error?: string;
}

export interface DraftState {
  version: number;
  nextN: number;
  items: Draft[];
}

const EMPTY: DraftState = { version: 1, nextN: 1, items: [] };

export function load(path = DATA_PATH): DraftState {
  if (!existsSync(path)) return { ...EMPTY, items: [] };
  try {
    return { ...EMPTY, ...JSON.parse(readFileSync(path, "utf-8")) };
  } catch {
    return { ...EMPTY, items: [] };
  }
}

export function save(s: DraftState, path = DATA_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  // ghi file tạm rồi rename: chết giữa chừng không để lại JSON cụt
  writeFileSync(`${path}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${path}.tmp`, path);
}

export function addDraft(
  s: DraftState,
  target: DraftTarget,
  text: string,
  origin: string,
  now = Date.now(),
  kind: Draft["kind"] = "slack"
): Draft {
  const d: Draft = { n: s.nextN++, kind, target, text, origin, createdAt: now, status: "pending" };
  s.items.push(d);
  return d;
}

/** Nháp quá 24h chưa duyệt → expired. Trả số nháp vừa hết hạn. Giữ lại 7 ngày cho chủ tra cứu. */
export function expire(s: DraftState, now = Date.now()): number {
  let n = 0;
  for (const d of s.items) {
    if (d.status === "pending" && now - d.createdAt > DRAFT_TTL_MS) {
      d.status = "expired";
      n++;
    }
  }
  s.items = s.items.filter((d) => now - d.createdAt < 7 * 86400_000);
  return n;
}

export function find(s: DraftState, n: number): Draft | undefined {
  return s.items.find((d) => d.n === n);
}

export function pending(s: DraftState): Draft[] {
  return s.items.filter((d) => d.status === "pending");
}

export type Approval =
  | { kind: "send"; ns: number[] }
  | { kind: "send_all" }
  | { kind: "edit"; n: number; text: string }
  | { kind: "drop"; ns: number[] };

const NUMS = String.raw`#?\d+(?:\s*[,\s]\s*#?\d+)*`;
const SEND_ALL = /^(gửi|gui|send)\s+(tất\s*cả|tat\s*ca|hết|het|all)\s*$/iu;
const SEND = new RegExp(String.raw`^(?:gửi|gui|send)\s+(${NUMS})\s*$`, "iu");
const DROP = new RegExp(String.raw`^(?:bỏ|bo|drop|huỷ|hủy|huy)\s+(${NUMS})\s*$`, "iu");
const EDIT = /^(?:sửa|sua|edit)\s+#?(\d+)\s*[:\-]?\s+([\s\S]+)$/iu;

function nums(raw: string): number[] {
  return [...new Set((raw.match(/\d+/g) ?? []).map(Number))];
}

/** Lệnh duyệt nháp — regex thuần, KHÔNG hỏi LLM. Không khớp → null (để tầng sau xử lý).
 *  Sai kiểu "không làm gì" chấp nhận được; sai kiểu "gửi nhầm" thì không, nên khớp phải chặt. */
export function parseApproval(text: string): Approval | null {
  const raw = text.trim();
  if (SEND_ALL.test(raw)) return { kind: "send_all" };
  const e = EDIT.exec(raw);
  if (e) return { kind: "edit", n: Number(e[1]), text: e[2].trim() };
  const s = SEND.exec(raw);
  if (s) return { kind: "send", ns: nums(s[1]) };
  const d = DROP.exec(raw);
  if (d) return { kind: "drop", ns: nums(d[1]) };
  return null;
}

/** Tin trình nháp cho chủ trong DM. */
export function renderDraft(d: Draft): string {
  if (d.kind === "brain-memory") {
    const body = d.text.split("\n").map((l) => `> ${l}`).join("\n");
    return `🧠 *[CHỜ DUYỆT] nháp #${d.n}* → ghi vào brain (memory) — Hermes đã tự nhớ:\n${body}\n\`gửi ${d.n}\` = ghi vào brain · \`bỏ ${d.n}\` = quên luôn`;
  }
  const where = d.target.permalink ? `<${d.target.permalink}|${d.target.label}>` : d.target.label;
  const body = d.text
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  return `✉️ *nháp #${d.n}* → ${where}\n${body}\n\`gửi ${d.n}\` · \`sửa ${d.n} <nội dung>\` · \`bỏ ${d.n}\``;
}
