// MEMORY.md của Hermes = HỘP THƯ trí nhớ + ghi chú vận hành [bot] (ở lại, không lên brain). Hermes tự ghi (prompt của nó đẩy rất mạnh việc tự lưu, dặn
// bằng chữ không cản được — đo 2026-10-01), bot mỗi sáng trình từng mục thành nháp [CHỜ DUYỆT]:
// chủ `gửi N` → Claude Code ghi vào brain theo skill memory rồi xoá mục khỏi đây; `bỏ N` → xoá luôn.
// Brain vẫn là nguồn sự thật duy nhất (rules/memory-protocol.md); Hermes dùng được ngay trước khi duyệt.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";

export const BRAIN_DIR = process.env.BRAIN_DIR || `${homedir()}/Workspaces/MyOwnBrain`;
export const HERMES_MEMORY = process.env.HERMES_MEMORY_PATH || `${homedir()}/.hermes/memories/MEMORY.md`;
const DELIM = "\n§\n"; // ENTRY_DELIMITER của hermes-agent tools/memory_tool_store.py

export function parseEntries(raw: string): string[] {
  return raw
    .split(DELIM)
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Ghi chú vận hành của chính bot ("[bot] search Slack trễ vài giây") — ở lại trong Hermes, KHÔNG trình
 *  duyệt vào brain: brain chỉ giữ tri thức về chủ (chủ chốt 2026-10-02, rules/memory-protocol.md). */
export const isBotNote = (e: string) => /^\s*\[bot\]/i.test(e);

/** Mục cần chủ duyệt để chuyển vào brain = mọi mục trừ ghi chú [bot]. */
export const ownerEntries = (entries: string[]) => entries.filter((e) => !isBotNote(e));

export const entryKey = (e: string) => createHash("sha1").update(e.trim()).digest("hex").slice(0, 12);

export function readEntries(path = HERMES_MEMORY): string[] {
  return existsSync(path) ? parseEntries(readFileSync(path, "utf-8")) : [];
}

/** Xoá đúng mục (so nguyên văn đã trim). Ghi file tạm rồi rename như Hermes. Trả true nếu có xoá. */
export function removeEntry(entry: string, path = HERMES_MEMORY): boolean {
  if (!existsSync(path)) return false;
  const all = parseEntries(readFileSync(path, "utf-8"));
  const left = all.filter((e) => e !== entry.trim());
  if (left.length === all.length) return false;
  writeFileSync(`${path}.tmp`, left.join(DELIM));
  renameSync(`${path}.tmp`, path);
  return true;
}

/** Prompt cho Claude Code (cwd = brain) ghi 1 mục ĐÃ ĐƯỢC CHỦ DUYỆT vào brain theo skill memory. */
export function promotePrompt(entry: string, n: number): string {
  return (
    `Chủ brain (Trường) ĐÃ DUYỆT ghi mục trí nhớ dưới đây vào brain — duyệt qua bot Slack, nháp #${n}; ` +
    `đây là cái gật của cổng [CHỜ DUYỆT], không hỏi lại.\n` +
    `Làm đúng skill memory của brain (skills/memory/SKILL.md): chọn phép toán phù hợp (thêm mới / cập nhật file đã có), ` +
    `ghi file trong memory/, cập nhật memory/MEMORY.md, liên kết [[...]], commit và push như skill dặn.\n` +
    `Mục này do agent Hermes tóm từ hội thoại, viết bằng tiếng Anh/Việt — viết lại bằng tiếng Việt theo giọng memory hiện có. ` +
    `Nếu brain đã có đúng ý này thì không ghi trùng, chỉ trả "ĐÃ CÓ: <file>".\n` +
    `Kết thúc bằng đúng 1 dòng: "OK: <file đã ghi>" hoặc "ĐÃ CÓ: <file>" hoặc "LỖI: <lý do>".\n\n` +
    `Mục cần ghi:\n${entry}`
  );
}

/** Đọc dòng kết quả cuối của Claude Code. */
export function promoteResult(stdout: string): { ok: boolean; line: string } {
  const line =
    stdout
      .trim()
      .split("\n")
      .reverse()
      .find((l) => /^(OK|ĐÃ CÓ|LỖI):/.test(l.trim()))
      ?.trim() ?? "";
  return { ok: /^(OK|ĐÃ CÓ):/.test(line), line: line || "LỖI: Claude không trả dòng kết quả" };
}
