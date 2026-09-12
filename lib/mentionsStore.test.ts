import { test, expect } from "bun:test";
import { pruneRoots, isChannelWide, ROOT_TTL_MS, type WatchedRoot } from "./mentionsStore.ts";

test("isChannelWide: có <!channel> → true", () => {
  expect(isChannelWide("xin chào <!channel> mọi người check giúp")).toBe(true);
});

test("isChannelWide: mention thường → false", () => {
  expect(isChannelWide("<@US59J9CRM> anh check giúp cái này")).toBe(false);
});

test("pruneRoots: giữ root mới, bỏ root quá 24h", () => {
  const now = 1_700_000_000_000;
  const fresh: WatchedRoot = { channel: "C1", ts: String((now - 1000) / 1000), lastCheckedTs: "0" };
  const old: WatchedRoot = {
    channel: "C1",
    ts: String((now - ROOT_TTL_MS - 60_000) / 1000),
    lastCheckedTs: "0",
  };
  expect(pruneRoots([fresh, old], now)).toEqual([fresh]);
});

test("pruneRoots: đúng biên 24h vẫn giữ", () => {
  const now = 1_700_000_000_000;
  const edge: WatchedRoot = { channel: "C1", ts: String((now - ROOT_TTL_MS) / 1000), lastCheckedTs: "0" };
  expect(pruneRoots([edge], now)).toEqual([edge]);
});
