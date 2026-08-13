// Chuyển signal thành Block Kit, đồng thời giữ fallback text không có Slack mrkdwn.

import { toMrkdwn } from "../format.ts";
import type { Signal, Tier } from "./types.ts";

const EMOJI = { info: "🔵", warn: "🟡", critical: "🔴" } as const;

function plain(value: string): string {
  return value
    .replace(/<([^|>]+)\|([^>]+)>/g, "$2 ($1)")
    .replace(/[\*_~`]/g, "")
    .replace(/\[([^\]]+)]\(([^)]+)\)/g, "$1 ($2)");
}

function display(value: number | string | null | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

function signedPercent(value: number): string {
  return `${value >= 0 ? "+" : ""}${value}%`;
}

export function formatSignal(signal: Signal, tier: Tier, degraded: boolean): { text: string; blocks: unknown[] } {
  const heading = `${EMOJI[signal.severity]}${signal.bu ? ` [${signal.bu.toUpperCase()}]` : ""} ${toMrkdwn(signal.title)}`;
  const plainHeading = `${EMOJI[signal.severity]}${signal.bu ? ` [${signal.bu.toUpperCase()}]` : ""} ${plain(signal.title)}`;
  const hasMetric = signal.prev !== null && signal.prev !== undefined && signal.value !== undefined;
  const metric = hasMetric
    ? `${display(signal.prev)} → ${display(signal.value)}${typeof signal.deltaPct === "number" ? ` (${signedPercent(signal.deltaPct)})` : ""}`
    : "";
  const detail = signal.detail?.slice(0, 500);
  const lines = [heading, metric, detail ? toMrkdwn(detail) : "", degraded ? "_đã hạ tầng do chạm trần token_" : ""].filter(Boolean);
  const plainLines = [plainHeading, metric, detail ? plain(detail) : "", degraded ? "đã hạ tầng do chạm trần token" : ""].filter(Boolean);
  const blocks: unknown[] = [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } }];
  if (signal.url) blocks.push({ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Mở" }, url: signal.url }] });
  return { text: plainLines.join("\n"), blocks };
}
