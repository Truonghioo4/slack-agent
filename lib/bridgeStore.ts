// data/bridge.json (gitignored) — watermark cầu nối DM chủ ↔ Hermes.
// `lastTs`: tin top-level cuối đã nhận. `threads`: ts gốc → reply cuối đã nhận trong thread đó.
// `questions`: câu hỏi ```question``` đang chờ chủ (ts tin câu hỏi → …). `convOf`: thread → conversation Hermes
// cần nối tiếp (thread của câu hỏi top-level phải về conversation cũ, không mở conversation mới).

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "fs";
import { dirname } from "path";
import { loadConfig } from "./config.ts";
import { pruneQuestions, type PendingQuestion } from "./clarify.ts";

const DATA_PATH = process.env.BOT_BRIDGE_PATH || `${loadConfig().paths.dataDir}/bridge.json`;

export interface BridgeState {
  version: number;
  seeded?: boolean;
  lastTs: string;
  threads: Record<string, string>;
  questions: Record<string, PendingQuestion>;
  convOf: Record<string, string>;
}

export function load(): BridgeState {
  const empty: BridgeState = { version: 1, lastTs: "0", threads: {}, questions: {}, convOf: {} };
  if (!existsSync(DATA_PATH)) return empty;
  try {
    return { ...empty, ...JSON.parse(readFileSync(DATA_PATH, "utf-8")) };
  } catch {
    return empty;
  }
}

export function save(s: BridgeState): void {
  // bỏ mốc thread quá 2 ngày: history chỉ quét 24h nên mốc cũ hơn không còn dùng tới
  const cutoff = Date.now() / 1000 - 2 * 86400;
  for (const [root, last] of Object.entries(s.threads)) if (parseFloat(last) < cutoff) delete s.threads[root];
  s.questions = pruneQuestions(s.questions ?? {}, Date.now());
  for (const root of Object.keys(s.convOf ?? {})) if (parseFloat(root) < cutoff) delete s.convOf[root];
  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(`${DATA_PATH}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${DATA_PATH}.tmp`, DATA_PATH);
}
