// Phân luồng mention @elon bằng Haiku + thực thi lane 3-4 bằng Sonnet/Opus.

import { runClaude } from "./llm";
import { extractJson } from "./parse";

export type Lane = "FOLLOW_UP" | "REMIND_ME" | "ACTION_NOW" | "QUESTION" | "IGNORE";

export interface Route {
  lane: Lane;
  content: string; // tóm tắt việc / câu hỏi
  assignees: string[]; // tên người được giao (best-effort, trừ Sam & elon)
  deadline: string | null; // "YYYY-MM-DD HH:MM"
  deadline_confidence: "explicit" | "inferred" | "none";
  model_override: "opus" | null;
}

const LANES = new Set<Lane>(["FOLLOW_UP", "REMIND_ME", "ACTION_NOW", "QUESTION", "IGNORE"]);

function todayStr(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const wd = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"][d.getDay()];
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} (${wd})`;
}

/** Phân luồng 1 mention. Trả null nếu LLM lỗi/không parse được. */
export async function routeMention(text: string, context: string | null): Promise<Route | null> {
  const prompt = `Bạn là bộ PHÂN LUỒNG cho trợ lý "elon" của Sam (CEO Avada Group). Sam vừa mention @elon trong Slack. Đọc tin nhắn và phân vào ĐÚNG 1 luồng, trích thông tin ra JSON.

Hôm nay: ${todayStr()}. Giờ mặc định cho deadline chỉ có ngày = 18:00.

CÁC LUỒNG:
- FOLLOW_UP: Sam GIAO việc cho NGƯỜI KHÁC và muốn elon theo dõi/nhắc tiến độ.
- REMIND_ME: Sam muốn elon NHẮC CHÍNH SAM làm gì đó (không giao ai khác).
- ACTION_NOW: Sam nhờ elon LÀM NGAY 1 việc một lần (tổng hợp thread, soạn nháp, tra cứu, kiểm tra...). Không cần theo dõi lâu dài.
- QUESTION: Sam HỎI, cần elon trả lời.
- IGNORE: tán gẫu, cảm thán, mention nhầm, không rõ yêu cầu.

TRÍCH:
- content: tóm tắt ngắn gọn việc/câu hỏi (tiếng Việt).
- assignees: tên người được giao (chỉ FOLLOW_UP). Bỏ Sam và elon. Nếu không rõ → [].
- deadline: "YYYY-MM-DD HH:MM" nếu suy ra được (kể cả tương đối: "cuối tuần","trước T6","3 ngày nữa","mai"...). Không có manh mối → null.
- deadline_confidence: "explicit" (ghi rõ ngày/giờ) | "inferred" (suy từ ngôn ngữ tương đối) | "none".
- model_override: "opus" nếu Sam ghi muốn dùng Opus/model mạnh; ngược lại null.

CHỈ trả về JSON, không giải thích:
{"lane":"...","content":"...","assignees":[],"deadline":null,"deadline_confidence":"none","model_override":null}

TIN NHẮN:
"""${text}"""${context ? `\n\nNGỮ CẢNH XUNG QUANH (tham khảo):\n"""${context}"""` : ""}`;

  const { stdout, exitCode } = await runClaude(prompt, "haiku", { timeoutMs: 120000, noTools: true });
  if (exitCode !== 0) return null;
  const j = extractJson(stdout);
  if (!j || !LANES.has(j.lane)) return null;
  return {
    lane: j.lane,
    content: String(j.content ?? "").trim(),
    assignees: Array.isArray(j.assignees) ? j.assignees.map(String) : [],
    deadline: j.deadline ? String(j.deadline) : null,
    deadline_confidence: ["explicit", "inferred", "none"].includes(j.deadline_confidence)
      ? j.deadline_confidence
      : "none",
    model_override: j.model_override === "opus" ? "opus" : null,
  };
}

/** Parse 1 câu reply của Sam thành deadline (khi elon đã hỏi lại). Null nếu không có. */
export async function parseDeadlineReply(text: string): Promise<string | null> {
  const prompt = `Hôm nay: ${todayStr()}. Sam trả lời deadline cho 1 việc. Trích deadline thành JSON {"deadline":"YYYY-MM-DD HH:MM"} (chỉ có ngày → 18:00). Nếu câu này KHÔNG chứa deadline → {"deadline":null}. Chỉ JSON.

CÂU: """${text}"""`;
  const { stdout, exitCode } = await runClaude(prompt, "haiku", { timeoutMs: 90000, noTools: true });
  if (exitCode !== 0) return null;
  const j = extractJson(stdout);
  return j?.deadline ? String(j.deadline) : null;
}

/** Thực thi lane ACTION_NOW / QUESTION. Trả text kết quả. */
export async function executeMention(
  text: string,
  context: string | null,
  tier: "sonnet" | "opus"
): Promise<string> {
  const prompt = `Bạn là "elon" — trợ lý của Sam (CEO Avada Group). Sam vừa nhờ bạn qua Slack. Làm/tra lời NGẮN GỌN, tiếng Việt có dấu, đi thẳng vào kết quả (không lời dẫn, không hỏi lại trừ khi thật sự thiếu thông tin then chốt).

YÊU CẦU CỦA SAM:
"""${text}"""${context ? `\n\nNGỮ CẢNH:\n"""${context}"""` : ""}`;
  const { stdout, exitCode } = await runClaude(prompt, tier, { timeoutMs: 8 * 60 * 1000 });
  if (exitCode !== 0 || !stdout) return "(elon chưa xử lý được yêu cầu này — xem log)";
  // bỏ block [RECAP] mà CLAUDE.md ép claude CLI thêm vào
  return stdout.split(/\n+\[RECAP\]/)[0].trim();
}
