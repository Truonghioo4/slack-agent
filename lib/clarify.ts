// Hỏi lại chủ kiểu AskUserQuestion trên Slack. Hermes qua API server không có tool `clarify` (không có kênh
// chờ chủ bấm giữa lượt) và Slack không có nút vì bot chỉ có token user (xoxp, không interactivity) →
// Hermes trả khối ```question```, bridge đăng câu hỏi + thả sẵn 1️⃣..4️⃣; chủ bấm reaction hoặc trả lời
// trong thread, bridge gửi lựa chọn về đúng conversation cũ của Hermes. Thuần, không I/O.

export const NUMBER_EMOJI = ["one", "two", "three", "four"] as const;
const KEYCAP = ["1️⃣", "2️⃣", "3️⃣", "4️⃣"];
const MAX_CHOICE = 150;

export interface Question {
  question: string;
  choices: string[]; // 2..4, cái đề xuất đứng đầu
}

/** Câu hỏi đang chờ chủ trả lời, khoá theo ts của tin câu hỏi. */
export interface PendingQuestion extends Question {
  conv: string; // conversation Hermes đã hỏi — câu trả lời phải về đúng đây
  threadTs?: string; // câu hỏi nằm trong thread này (không có = top-level)
  at: number; // ms
}

export const QUESTION_TTL_MS = 24 * 3600_000;

const QUESTION_BLOCK = /```question\s*\n?([\s\S]*?)```/g;

/** Tách khối ```question {json}``` khỏi câu trả lời. Lấy khối hợp lệ đầu tiên; khối hỏng bị bỏ. */
export function extractQuestion(text: string): { reply: string; question: Question | null; rejected: boolean } {
  let question: Question | null = null;
  let rejected = false;
  const reply = text
    .replace(QUESTION_BLOCK, (_, json: string) => {
      try {
        const q = JSON.parse(json);
        const choices = Array.isArray(q?.choices) ? q.choices.filter((c: unknown) => typeof c === "string" && c.trim()) : [];
        if (typeof q?.question !== "string" || !q.question.trim() || choices.length < 2 || choices.length > 4) throw new Error("bad");
        if (!question) question = { question: q.question.trim(), choices: choices.map((c: string) => c.trim().slice(0, MAX_CHOICE)) };
      } catch {
        rejected = true;
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { reply, question, rejected };
}

/** Tin câu hỏi trên Slack (mrkdwn). */
export function renderQuestion(q: Question): string {
  return [
    `❓ *${q.question}*`,
    ...q.choices.map((c, i) => `${KEYCAP[i]} ${c}`),
    `_Bấm số bên dưới, hoặc trả lời trong thread này (gõ số hay câu trả lời riêng)._`,
  ].join("\n");
}

/** Lựa chọn của chủ qua reaction: số đầu tiên chủ đã bấm (reaction bot thả sẵn không tính). */
export function pickFromReactions(reactions: { name: string; users?: string[] }[], ownerUid: string, n: number): number | null {
  for (const r of reactions) {
    const i = NUMBER_EMOJI.indexOf(r.name as (typeof NUMBER_EMOJI)[number]);
    if (i >= 0 && i < n && (r.users ?? []).includes(ownerUid)) return i;
  }
  return null;
}

/** Trả lời gõ trong thread: "2" / "số 2" / "2." → lựa chọn 2; còn lại là câu trả lời tự do. */
export function answerText(q: Question, typed: string): string {
  const m = /^\s*(?:số|so|chọn|chon|option)?\s*([1-4])\s*[.)!]?\s*$/i.exec(typed);
  if (m && Number(m[1]) <= q.choices.length) return q.choices[Number(m[1]) - 1];
  return typed.trim();
}

/** Tin gửi Hermes khi chủ đã trả lời. */
export const answerPrompt = (q: Question, answer: string) => `Trả lời câu hỏi "${q.question}": ${answer}`;

/** Bỏ câu hỏi quá hạn. */
export function pruneQuestions(qs: Record<string, PendingQuestion>, now: number): Record<string, PendingQuestion> {
  return Object.fromEntries(Object.entries(qs).filter(([, q]) => now - q.at < QUESTION_TTL_MS));
}
