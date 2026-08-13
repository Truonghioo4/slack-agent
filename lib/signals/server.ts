// HTTP receiver tối giản cho webhook: chỉ bind loopback vì proxy ngoài đã lo TLS/public ingress.
//
// PHẢI CHẠY BẰNG NODE, không Bun — cùng lý do với daemon.ts. Đo 2026-08-13: gửi body 2MB thì
// Node trả 413 đúng, còn Bun trả 200 rỗng vì shim `node:http` của nó nuốt mất exception ném ra
// giữa lúc iterate request stream. Vì vậy giới hạn body có HAI lớp: chặn theo `content-length`
// trước khi đọc (chạy đúng trên mọi runtime), rồi mới tới lớp đếm khi stream.

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { emit } from "./bus.ts";
import { touchHeartbeat } from "./heartbeat.ts";
import { parseGrafanaWebhook } from "./sources/grafana.ts";

const BODY_LIMIT = 1024 * 1024;

interface ServerDependencies {
  emit?: typeof emit;
  now?: () => number;
  /** Injection nội bộ cho test: tránh cần mở socket trong sandbox. */
  serverFactory?: (handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>) => SignalServerInstance;
}

interface SignalServer {
  close(): void;
  readonly port: number;
}

interface SignalServerInstance {
  listen(port: number, host: string): unknown;
  close(): void;
  address(): unknown;
}

class BodyTooLargeError extends Error {}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function matchesToken(request: IncomingMessage, expected: string): boolean {
  const header = request.headers["x-signal-token"];
  const actual = Array.isArray(header) ? header[0] : header;
  if (!actual) return false;
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(actualBuffer, expectedBuffer);
}

/** Lớp 1: từ chối theo `content-length` trước khi đọc byte nào. Không phụ thuộc runtime. */
function declaredTooLarge(request: IncomingMessage): boolean {
  const header = request.headers["content-length"];
  const declared = Number(Array.isArray(header) ? header[0] : header);
  return Number.isFinite(declared) && declared > BODY_LIMIT;
}

/** Lớp 2: đếm khi stream — bắt cả trường hợp chunked encoding không khai content-length. */
async function readJson(request: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const part of request) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += chunk.length;
    if (size > BODY_LIMIT) throw new BodyTooLargeError();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
}

/**
 * Khởi động webhook receiver trên loopback. `port` được trả thêm để test có thể dùng port 0.
 */
export function startSignalServer(port = Number(process.env.SIGNALS_PORT ?? 8787), dependencies: ServerDependencies = {}): SignalServer {
  const now = dependencies.now ?? Date.now;
  const emitSignal = dependencies.emit ?? emit;
  const startedAt = now();
  let lastSignalAt: number | null = startedAt;

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (request.method === "GET" && path === "/health") {
      sendJson(response, 200, { ok: true, uptimeMs: Math.max(0, now() - startedAt), lastSignalAt });
      return;
    }

    if (request.method !== "POST" || path !== "/webhook/grafana") {
      sendJson(response, 404, { ok: false });
      return;
    }

    const token = process.env.SIGNALS_WEBHOOK_TOKEN;
    if (!token) {
      console.error("[signals] Từ chối webhook: chưa cấu hình token.");
      sendJson(response, 503, { ok: false, error: "token-not-configured" });
      return;
    }
    if (!matchesToken(request, token)) {
      sendJson(response, 401, { ok: false, error: "unauthorized" });
      return;
    }

    if (declaredTooLarge(request)) {
      sendJson(response, 413, { ok: false, error: "body-too-large" });
      return;
    }

    try {
      const receivedAt = now();
      const signals = parseGrafanaWebhook(await readJson(request), receivedAt);
      const outcomes = await Promise.all(signals.map((signal) => emitSignal(signal)));
      lastSignalAt = receivedAt;
      const emitted = outcomes.filter((outcome) => outcome.action === "emitted").length;
      const failed = outcomes.filter((outcome) => outcome.action === "failed").length;
      // Trả 502 khi có signal chưa gửi được: `emit` đã hoàn tác state nên retry sẽ đi tiếp,
      // nhưng chỉ khi Grafana BIẾT là hỏng. Trả 200 ở đây là bảo Grafana "xong rồi" và
      // nó sẽ không gửi lại — alert mất đúng vào lúc Slack đang có sự cố.
      if (failed > 0) {
        sendJson(response, 502, { ok: false, error: "post-failed", emitted, failed });
        return;
      }
      sendJson(response, 200, { ok: true, emitted });
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendJson(response, 413, { ok: false, error: "body-too-large" });
        return;
      }
      if (error instanceof SyntaxError) {
        sendJson(response, 400, { ok: false, error: "invalid-json" });
        return;
      }
      console.error(`[signals] Xử lý Grafana webhook lỗi: ${error instanceof Error ? error.message : String(error)}`);
      sendJson(response, 500, { ok: false });
    }
  };
  const server: SignalServerInstance = dependencies.serverFactory ? dependencies.serverFactory(handler) : createServer(handler);

  const beat = () => {
    const at = now();
    touchHeartbeat(at);
    lastSignalAt = at;
  };
  beat();
  const interval = setInterval(beat, 60_000);
  interval.unref();
  server.listen(port, "127.0.0.1");

  return {
    get port(): number {
      const address = server.address();
      const boundPort = typeof address === "object" && address ? (address as { port?: unknown }).port : undefined;
      return typeof boundPort === "number" ? boundPort : port;
    },
    close(): void {
      clearInterval(interval);
      server.close();
    },
  };
}
