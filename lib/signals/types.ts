export type Bu = "falcon" | "solar" | "starlink" | "tesla" | "xteam";
export type Tier = "notify" | "summarize" | "act";
export type Severity = "info" | "warn" | "critical";
export type Source = "nexus" | "slack" | "shopify-rank" | "grafana" | "crisp" | "gitlab" | "meta";

/** Một sự kiện thô đã chuẩn hoá, trước khi qua rule engine. */
export interface Signal {
  source: Source;
  kind: string;
  entity: string;
  title: string;
  detail?: string;
  value?: number | string;
  prev?: number | string | null;
  delta?: number | null;
  deltaPct?: number | null;
  severity: Severity;
  bu?: Bu;
  url?: string;
  ts: number;
}

export interface Rule {
  id: string;
  match: { source: Source; kind: string };
  tier: Tier;
  minDeltaPct?: number;
  minDeltaAbs?: number;
  cooldownMs: number;
  dedupeWindowMs?: number;
  escalateAfter?: number;
  ignoreQuietHours?: boolean;
}

export type Outcome =
  | { action: "emitted"; tier: Tier; degraded: boolean; reason?: string }
  | { action: "dropped"; reason: "duplicate" | "cooldown" | "below-threshold" | "no-rule" }
  | { action: "deferred"; reason: "quiet-hours" };
