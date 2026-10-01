import { test, expect } from "bun:test";
import { telegramTarget, isUrgent, plain } from "./telegram.ts";
import type { Alert } from "./alerts.ts";

test("telegramTarget: cần token + user id số", () => {
  expect(telegramTarget("TELEGRAM_BOT_TOKEN=1:a\nTELEGRAM_ALLOWED_USERS=123,456\n")).toBe("telegram:123");
  expect(telegramTarget("TELEGRAM_ALLOWED_USERS=123\n")).toBeNull();
  expect(telegramTarget("TELEGRAM_BOT_TOKEN=1:a\n")).toBeNull();
  expect(telegramTarget("TELEGRAM_BOT_TOKEN=1:a\nTELEGRAM_ALLOWED_USERS=@me\n")).toBeNull();
});

test("isUrgent: pipeline, máy crit, quá hạn — còn lại thì không", () => {
  const a = (type: Alert["type"], state: string) => ({ type, state }) as Alert;
  expect([a("pipeline", "failed"), a("machine", "crit"), a("deadline", "overdue")].every(isUrgent)).toBe(true);
  expect([a("machine", "warn"), a("deadline", "due24h"), a("stale", "stale"), a("sla", "sla100")].some(isUrgent)).toBe(false);
});

test("plain: bỏ cú pháp Slack", () => {
  expect(plain("<@U1> 🔴 *pipeline fail* — <https://x|!12 fix>")).toBe("🔴 pipeline fail — !12 fix (https://x)");
});
