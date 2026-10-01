import { test, expect } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

// Bất biến draft-only: gửi bằng tên chủ CHỈ đi qua sendDraft (lib/draftActions.ts). Thêm caller mới
// của postThreadAsOwner, hoặc gọi thẳng chat.postMessage bằng owner token, là test này đỏ.
const ROOT = resolve(import.meta.dir, "..");

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (["node_modules", ".git", "data", "logs"].includes(name)) return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return tsFiles(p);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [p] : [];
  });
}

test("postThreadAsOwner chỉ được gọi từ lib/draftActions.ts", () => {
  const callers = tsFiles(ROOT)
    .filter((f) => /postThreadAsOwner\s*\(/.test(readFileSync(f, "utf-8").replace(/export async function postThreadAsOwner\s*\(/, "")))
    .map((f) => relative(ROOT, f));
  expect(callers).toEqual(["lib/draftActions.ts"]);
});

test("owner token chỉ dùng cho chat.postMessage bên trong postThreadAsOwner", () => {
  const src = readFileSync(join(ROOT, "lib/slack.ts"), "utf-8");
  const ownerWrites = [...src.matchAll(/call\(\s*"owner"\s*,\s*"(chat\.[a-zA-Z]+)"/g)].map((m) => m[1]);
  expect(ownerWrites).toEqual(["chat.postMessage"]);
  const fn = src.slice(src.indexOf("export async function postThreadAsOwner"));
  expect(fn.slice(0, fn.indexOf("\n}\n"))).toContain('call("owner", "chat.postMessage"');
});
