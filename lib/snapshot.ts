// data/snapshot.json — 4 nguồn gom lại, 15'/lần. Hermes/brief/alerts ĐỌC file này, không gọi API
// thẳng: 1 nguồn hỏng chỉ thành { ok:false } của nguồn đó, phần còn lại vẫn dùng được.

import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "fs";
import { dirname } from "path";
import { loadConfig } from "./config.ts";
import { safely, type SourceResult } from "./sources/types.ts";
import { collectSlack } from "./sources/slack.ts";
import { collectGmail } from "./sources/gmail.ts";
import { collectJira } from "./sources/jira.ts";
import { collectGitlab } from "./sources/gitlab.ts";
import { collectMachine } from "./sources/machine.ts";

export const SNAPSHOT_PATH = process.env.BOT_SNAPSHOT_PATH || `${loadConfig().paths.dataDir}/snapshot.json`;

export interface Snapshot {
  at: number;
  sources: SourceResult[];
}

export async function collectAll(): Promise<Snapshot> {
  const sources = await Promise.all([
    safely("slack", collectSlack),
    safely("gmail", collectGmail),
    safely("jira", collectJira),
    safely("gitlab", collectGitlab),
    safely("machine", collectMachine),
  ]);
  return { at: Date.now(), sources };
}

export function saveSnapshot(s: Snapshot, path = SNAPSHOT_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${path}.tmp`, path);
}

export function loadSnapshot(path = SNAPSHOT_PATH): Snapshot | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return null;
  }
}
