// data/bridge.json (gitignored) — watermark cầu nối DM chủ ↔ Hermes.
// `lastTs`: tin top-level cuối đã nhận. `threads`: ts gốc → reply cuối đã nhận trong thread đó.

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "fs";
import { dirname } from "path";
import { loadConfig } from "./config.ts";

const DATA_PATH = process.env.BOT_BRIDGE_PATH || `${loadConfig().paths.dataDir}/bridge.json`;

export interface BridgeState {
  version: number;
  seeded?: boolean;
  lastTs: string;
  threads: Record<string, string>;
}

export function load(): BridgeState {
  const empty: BridgeState = { version: 1, lastTs: "0", threads: {} };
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
  mkdirSync(dirname(DATA_PATH), { recursive: true });
  writeFileSync(`${DATA_PATH}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${DATA_PATH}.tmp`, DATA_PATH);
}
