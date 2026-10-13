import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Chạy runner thật với config tạm (dataDir tạm) — lệnh lạ thoát trước mọi tác vụ nên không đụng Slack/data thật.
test("runner không còn lệnh report", () => {
  const dir = mkdtempSync(join(tmpdir(), "bot-runner-"));
  try {
    const config = join(dir, "bot.jsonc");
    writeFileSync(config, JSON.stringify({
      owner: { slackUserId: "U_OWNER", name: "Chủ" },
      bot: { slackUserId: "U_BOT", name: "bot" },
      channels: { digest: "C_DIGEST", team: "C_TEAM_CU" },
      paths: { dataDir: join(dir, "data"), logFile: join(dir, "bot.log") },
    }));
    const r = Bun.spawnSync([process.execPath, "run", "runner.ts", "report"], {
      cwd: import.meta.dir,
      env: { ...process.env, BOT_CONFIG_PATH: config },
    });
    const err = r.stderr.toString();
    expect(r.exitCode).toBe(1);
    expect(err).toContain("Unknown command: report");
    expect(err).toContain("|brief|");
    expect(err).not.toContain("|report|");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
