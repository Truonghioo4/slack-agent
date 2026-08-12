// pm2 config cho elon bot trên Mac Mini (thay 4 launchd job cũ).
// Reboot: com.avada.pm2-resurrect.plist (RunAtLoad) chạy `pm2 resurrect` → dựng lại từ pm2 save.
//   pm2 start ecosystem.config.cjs && pm2 save
// daemon chạy bằng NODE (không bun): bun shim `ws` làm ping vỡ → socket rớt mỗi ~7s.
// 3 job định kỳ chạy bằng bun, autorestart:false + cron_restart → chạy xong là exit (status stopped là ĐÚNG).

const DIR = "/Users/sam/Desktop/sources/ceo-brain/tools/slack-elon-bot";
const BUN = "/Users/sam/.bun/bin/bun";
const NODE = "/opt/homebrew/bin/node";
const env = {
  HOME: "/Users/sam",
  TZ: "Asia/Ho_Chi_Minh",
  PATH: "/Users/sam/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
  BUN_NO_AUTO_INSTALL: "1",
  DO_NOT_TRACK: "1",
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
    job("elon-digest", "digest", "45 8 * * *"),
    job("elon-checklist", "checklist", "0 18 * * *"),
  ],
};
