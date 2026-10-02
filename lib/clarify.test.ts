import { describe, expect, test } from "bun:test";
import { answerPrompt, answerText, extractQuestion, pickFromReactions, pruneQuestions, renderQuestion } from "./clarify.ts";

const Q = { question: "Gỡ conflict MR !370 theo hướng nào?", choices: ["Rebase lên master (đề xuất)", "Merge master vào nhánh", "Để a Hưng xử lý"] };
const block = (o: unknown) => "Em cần anh chọn:\n\n```question\n" + JSON.stringify(o) + "\n```";

describe("extractQuestion", () => {
  test("tách khối hợp lệ, phần chữ còn lại là reply", () => {
    const r = extractQuestion(block(Q));
    expect(r.question).toEqual(Q);
    expect(r.reply).toBe("Em cần anh chọn:");
    expect(r.rejected).toBe(false);
  });
  test("không có khối → question null, reply nguyên văn", () => expect(extractQuestion("chào anh")).toEqual({ reply: "chào anh", question: null, rejected: false }));
  test.each([
    ["1 lựa chọn", { question: "q", choices: ["a"] }],
    ["5 lựa chọn", { question: "q", choices: ["a", "b", "c", "d", "e"] }],
    ["thiếu câu hỏi", { choices: ["a", "b"] }],
  ])("bỏ khối sai: %s", (_, o) => {
    const r = extractQuestion(block(o));
    expect(r.question).toBeNull();
    expect(r.rejected).toBe(true);
    expect(r.reply).not.toContain("```");
  });
  test("JSON hỏng → bỏ, không ném lỗi", () => expect(extractQuestion("```question\n{oops\n```").rejected).toBe(true));
});

test("renderQuestion: câu hỏi đậm, mỗi lựa chọn một số", () => {
  expect(renderQuestion(Q)).toBe(
    "❓ *Gỡ conflict MR !370 theo hướng nào?*\n1️⃣ Rebase lên master (đề xuất)\n2️⃣ Merge master vào nhánh\n3️⃣ Để a Hưng xử lý\n" +
      "_Bấm số bên dưới, hoặc trả lời trong thread này (gõ số hay câu trả lời riêng)._"
  );
});

describe("pickFromReactions", () => {
  const bot = "UBOT";
  const owner = "UOWN";
  test("reaction bot thả sẵn không tính", () =>
    expect(pickFromReactions([{ name: "one", users: [bot] }, { name: "two", users: [bot] }], owner, 3)).toBeNull());
  test("chủ bấm số 2", () => expect(pickFromReactions([{ name: "one", users: [bot] }, { name: "two", users: [bot, owner] }], owner, 3)).toBe(1));
  test("số vượt quá số lựa chọn bị bỏ", () => expect(pickFromReactions([{ name: "four", users: [owner] }], owner, 3)).toBeNull());
  test("reaction khác bỏ qua", () => expect(pickFromReactions([{ name: "eyes", users: [owner] }], owner, 3)).toBeNull());
});

describe("answerText", () => {
  test.each([["2", "Merge master vào nhánh"], ["số 3", "Để a Hưng xử lý"], ["1.", "Rebase lên master (đề xuất)"]])("%s → lựa chọn", (t, want) =>
    expect(answerText(Q, t)).toBe(want));
  test("số ngoài khoảng → giữ nguyên", () => expect(answerText(Q, "4")).toBe("4"));
  test("câu tự do giữ nguyên", () => expect(answerText(Q, " cứ để đó mai tính ")).toBe("cứ để đó mai tính"));
});

test("answerPrompt nhắc lại câu hỏi cho Hermes", () =>
  expect(answerPrompt(Q, "Merge master vào nhánh")).toBe('Trả lời câu hỏi "Gỡ conflict MR !370 theo hướng nào?": Merge master vào nhánh'));

test("pruneQuestions bỏ câu quá 24h", () => {
  const now = 100 * 3600_000;
  const qs = { a: { ...Q, conv: "c", at: now - 25 * 3600_000 }, b: { ...Q, conv: "c", at: now - 3600_000 } };
  expect(Object.keys(pruneQuestions(qs, now))).toEqual(["b"]);
});
