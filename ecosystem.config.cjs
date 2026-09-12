// pm2 config cho elon bot trên Mac Mini (thay 4 launchd job cũ).
// Reboot: com.avada.pm2-resurrect.plist (RunAtLoad) chạy `pm2 resurrect` → dựng lại từ pm2 save.
//   pm2 start ecosystem.config.cjs && pm2 save
// daemon chạy bằng NODE (không bun): bun shim `ws` làm ping vỡ → socket rớt mỗi ~7s.
// 3 job định kỳ chạy bằng bun, autorestart:false + cron_restart → chạy xong là exit (status stopped là ĐÚNG).

const DIR = "/Users/sam/Desktop/sources/ceo-brain/tools/slack-elon-bot";
const BUN = "/Users/sam/.bun/bin/bun";
const NODE = "/opt/homebrew/bin/node";

// Token webhook đọc từ ag_keys.json (gitignored) chứ KHÔNG ghi thẳng vào file này — file này
// được commit. Thiếu token thì signal server vẫn lên nhưng từ chối mọi webhook (fail-closed).
function signalsToken() {
  try {
    return JSON.parse(require("fs").readFileSync(`${process.env.HOME || "/Users/sam"}/Desktop/sources/ceo-brain/private/ag_keys.json`, "utf8")).signals_webhook.token;
  } catch {
    return "";
  }
}

const env = {
  HOME: "/Users/sam",
  TZ: "Asia/Ho_Chi_Minh",
  PATH: "/Users/sam/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
  BUN_NO_AUTO_INSTALL: "1",
  DO_NOT_TRACK: "1",
  SIGNALS_WEBHOOK_TOKEN: signalsToken(),
  SIGNALS_PORT: "8788", // 8787 da bi `bun run src/cli.ts bot:serve` chiem tren Mac Mini
  // IP Tailscale co dinh cua sams-mac-mini-m4-home. Bind vao day de Grafana (VM106, LAN khac)
  // va deadman tren S200 goi toi duoc, ma khong mo endpoint nao ra internet. Doi IP nay khi
  // node bi xoa/tao lai tren tailnet.
  SIGNALS_HOST: "100.105.144.109",
};

const job = (name, arg, cron) => ({
  name,
  cwd: DIR,
  // Gọi THẲNG binary bun (interpreter "none"). Đặt `interpreter: BUN` thì pm2 chạy qua
  // ProcessContainerForkBun.js → `require()` runner.ts và chết ngay vì file có top-level await
  // ("require() async module ... is unsupported").
  script: BUN,
  args: `run runner.ts ${arg}`,
  interpreter: "none",
  autorestart: false,
  cron_restart: cron,
  env,
});

module.exports = {
  apps: [
    {
      name: "elon-daemon",
      cwd: DIR,
      script: "daemon.ts",
      interpreter: NODE,
      autorestart: true,
      restart_delay: 15000,
      max_restarts: 50,
      env,
    },
    job("elon-heartbeat", "heartbeat", "*/30 * * * *"),
    job("elon-mentions", "mentions", "*/30 * * * *"),
    // inbox: bắt lệnh Sam trả lời dưới digest ("ok all" / "1. ok") → nhắn vào thread AS SAM.
    // 5' vì đây là lệnh trực tiếp của Sam, để 30' thì anh gõ xong phải chờ quá lâu.
    job("elon-inbox", "inbox", "*/5 * * * *"),
    // nudge: chỉ chạy giờ hành chính T2-T6 (Sam chốt 08:30-17:30) — code còn gác inBusinessHours()
    // lần nữa để nhịp 08:00 và 17:30-18:00 không lọt.
    job("elon-nudge", "nudge", "*/30 8-17 * * 1-5"),
    job("elon-digest", "digest", "45 8 * * *"),
    job("elon-checklist", "checklist", "0 18 * * *"),
  ],
};
