// Parse 1 message @elon thành task: nội dung, assignee, deadline.

export const ELON_UID = "U0B7DNBLD8R";

export interface ParsedTask {
  content: string;
  assigneeIds: string[]; // user ids (trừ elon)
  deadlineMs: number;
  deadlineLabel: string; // "dd/mm HH:MM"
}

/**
 * Parse deadline dạng "Deadline: dd/mm" hoặc "dd/mm/YYYY" (thiếu năm → năm của lúc post).
 * Deadline chỉ có ngày → quy về 18:00 (giờ local runner = ICT).
 * Trả null nếu không có deadline hợp lệ (=> không phải task cần follow-up).
 */
export function parseTask(text: string, createdMs: number): ParsedTask | null {
  const m = text.match(/deadline\s*:?\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/i);
  if (!m) return null;

  const day = Number(m[1]);
  const mon = Number(m[2]);
  if (day < 1 || day > 31 || mon < 1 || mon > 12) return null;

  let year: number;
  if (m[3]) {
    year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  } else {
    year = new Date(createdMs).getFullYear();
  }

  // 18:00 local (runner chạy ở ICT / Asia/Ho_Chi_Minh)
  const deadline = new Date(year, mon - 1, day, 18, 0, 0, 0);
  const deadlineMs = deadline.getTime();
  if (Number.isNaN(deadlineMs)) return null;

  const pad = (n: number) => String(n).padStart(2, "0");
  const deadlineLabel = `${pad(day)}/${pad(mon)}/${year} 18:00`;

  // assignees = mọi <@Uxxx> trừ elon
  const assigneeIds = [...text.matchAll(/<@(U[A-Z0-9]+)>/g)]
    .map((x) => x[1])
    .filter((id) => id !== ELON_UID);
  const uniqueAssignees = [...new Set(assigneeIds)];

  // content: bỏ token @elon và token deadline, gọn khoảng trắng
  const content = text
    .replace(new RegExp(`<@${ELON_UID}>`, "g"), "")
    .replace(/deadline\s*:?\s*\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/i, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

  return { content, assigneeIds: uniqueAssignees, deadlineMs, deadlineLabel };
}

export interface Thresholds {
  t80: number;
  t100: number;
  t120: number;
}

/** Mốc nhắc theo % khoảng thời gian tạo→deadline. */
export function thresholds(createdMs: number, deadlineMs: number): Thresholds {
  const dur = deadlineMs - createdMs;
  if (dur <= 0) {
    // deadline <= lúc tạo → coi như quá hạn ngay
    return { t80: deadlineMs, t100: deadlineMs, t120: deadlineMs };
  }
  return {
    t80: createdMs + 0.8 * dur,
    t100: deadlineMs,
    t120: deadlineMs + 0.2 * dur,
  };
}
