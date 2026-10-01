# Chuyển trợ lý sang user `truong-work` (guide a Kenny 2026-10-01)

Nguồn: thread #solar-team-development `p1790824450982669`, file `guide-user-work-24-7.md`.
Máy: `avadagroups-mac-mini-2` — M4, 16G, 256G. Hiện trạng đo 2026-10-01 11:23: swap 1.7G, đĩa trống
**33G** (sát ngưỡng 30G của guide), FileVault Off, `disksleep 10`, `powernap 1`, chưa auto login.

Ký hiệu: **[admin]** chạy ở user `avada` (cần sudo) · **[work]** chạy ở `truong-work` ·
**[tay]** thao tác giao diện/điện thoại, không script được.

Thứ tự bắt buộc: bên work chạy ổn 1–2 ngày rồi mới dọn bên `avada` (guide §3 "Cuối cùng").
Trong lúc chuyển **không để 2 bản bot cùng chạy** — mỗi job sẽ chạy 2 lần (trả lời 2 lần, nháp trùng).

---

## 1. Chuẩn bị máy [admin]

```bash
sudo pmset -a sleep 0 disksleep 0 displaysleep 15 womp 1 autorestart 1 powernap 0 tcpkeepalive 1
sudo systemsetup -setrestartfreeze on
pmset -g | grep -E ' sleep|autorestart|womp'
```

- [tay] FileVault: đã Off — giữ nguyên.
- [tay] General > Software Update > (i) → tắt "Install macOS updates".
- [tay] Cắm LAN; không có màn hình thì cắm HDMI dummy plug.

## 2. Tạo user work [admin]

```bash
W=truong-work
sudo sysadminctl -addUser $W -fullName "Truong Work" -password "<pass>"
sudo createhomedir -c -u $W
sudo chmod 700 /Users/avada /Users/$W
sudo sysadminctl -autologin set -userName $W -password "<pass>"
sudo -u $W ls /Users/avada        # phải: Permission denied
```

Máy có sẵn user `kenny` — không đụng tới.

## 3. Chuyển việc sang user work

### 3a. Đồ cần chép từ `avada` (secret — chép bằng sudo, không qua Slack/email/Notion)

Home 700 nên user work không tự đọc được. Từ Terminal của work: `su avada` rồi:

```bash
W=truong-work; D=/Users/$W/Workspaces
sudo mkdir -p $D/MyOwnBrain-vault $D/slack-bot-assistant-secrets
sudo cp ~/Workspaces/MyOwnBrain/vault/{secrets.json,get-secret,git-credential-avada,README.md} $D/MyOwnBrain-vault/
sudo cp ~/Workspaces/slack-bot-assistant/.env ~/Workspaces/slack-bot-assistant/config/bot.jsonc $D/slack-bot-assistant-secrets/
sudo chown -R $W:staff $D && sudo chmod -R go-rwx $D
exit
```

Không chép `data/` của bot: watermark sẽ dựng lại (lần chạy đầu chỉ chốt mốc, không báo bù).

### 3b. Brain [work]

```bash
mkdir -p ~/Workspaces && cd ~/Workspaces
git clone https://github.com/Truonghioo4/celo-agents.git MyOwnBrain
mkdir -p MyOwnBrain/vault && chmod 700 MyOwnBrain/vault
mv MyOwnBrain-vault/* MyOwnBrain/vault/ && rmdir MyOwnBrain-vault
chmod 600 MyOwnBrain/vault/secrets.json && chmod 700 MyOwnBrain/vault/get-secret
zsh MyOwnBrain/install.sh          # nối brain vào ~/.claude/skills và ~/.agents/skills
mkdir -p ~/.local/bin && ln -sf ~/Workspaces/MyOwnBrain/vault/get-secret ~/.local/bin/get-secret
get-secret slack.user_id           # phải ra U09MH7CBLH2
```

⚠️ Memory/skill chỉ sang được phần **đã push**. Push brain ở `avada` trước khi clone.

### 3c. Công cụ [work] (cài vào home, không cần sudo)

```bash
curl -fsSL https://bun.sh/install | bash
curl -fsSL https://fnm.vercel.app/install | bash && fnm install 22
ssh-keygen -t ed25519 -C "truongnd1@avadagroup.com"   # add key vào git.avada.net
git config --global user.name "dinchandev"; git config --global user.email "<email git>"
get-secret gitlab.token | glab auth login --hostname git.avada.net --stdin
```

- `brew` (glab, tmux, jq…) cần quyền → `su avada` → `brew install glab tmux` → `exit`.
- [tay] Claude Code, Codex CLI, Orca, Slack, IDE: cài/đăng nhập lại; `gws auth login` cho Gmail.
- [tay] General > Login Items: Orca, Slack, IDE (bot + Hermes đã có LaunchAgent, không cần thêm).

### 3d. Bot + Hermes [work]

```bash
cd ~/Workspaces && git clone <repo slack-bot-assistant> slack-bot-assistant && cd slack-bot-assistant
git checkout feat/agentic-assistant      # tới khi merge
mv ../slack-bot-assistant-secrets/.env . && mv ../slack-bot-assistant-secrets/bot.jsonc config/
rmdir ../slack-bot-assistant-secrets && chmod 600 .env
bun install
bun test                                 # xanh (trừ secrets.test cũ đọc nhầm .env thật)
bash scripts/hermes-setup.sh             # cài Hermes từ source, API 8642, approvals, skill, HERMES_API_KEY
hermes model                             # [tay] chọn OpenAI Codex, đăng nhập
```

Cắt bản cũ rồi mới bật bản mới — ở `avada` (`su avada`):

```bash
cd ~/Workspaces/slack-bot-assistant && bun run scripts/launchd.ts uninstall && exit
```

Rồi ở work:

```bash
bun run scripts/launchd.ts install && sleep 30 && bun run scripts/launchd.ts status
BOT_DRY=1 bun run runner.ts brief         # in brief, không gửi
```

### 3e. Test UI [work]
- Chrome profile riêng cho test (store test, partner, staging), login sẵn.
- `npx playwright install chromium`; Shopify CLI login.

### 3f. Dọn `avada` (sau 1–2 ngày work chạy ổn) [admin]
Logout Slack/IDE công ty, xoá repo/token công ty khỏi `avada`, **Log Out** (không chỉ switch user).

## 4. Giữ chạy 24/7 — đã làm trong repo

`scripts/launchd.ts` sinh plist đúng §4 (KeepAlive + ThrottleInterval, ProcessType Background,
Nice 10, LowPriorityIO, PATH). Xem README §Deploy.

## 5. Điều khiển từ xa

- [tay] Tailscale: login **trong user work**, bật Launch at login; admin console → máy này →
  **Disable key expiry**. Hiện máy đã online tailnet ở `avada` (`100.90.74.116`) — login lại ở work.
- [tay][admin] Sharing: Screen Sharing + Remote Login, Allow access = chỉ `truong-work` (+ `avada`).
- [tay] Orca > Settings > Mobile > Pair a phone — **lúc điện thoại đang bật Tailscale**.
- [tay] Điện thoại: Screens 5 / RealVNC (VNC `100.x.y.z`), Termius (ssh `truong-work@100.x.y.z`).
- Giao việc từ điện thoại có 2 đường: **DM `truongnd1_bot`** (→ Hermes → Orca, tới MR) hoặc Orca Mobile.

## 6. Tối ưu phần cứng — đã làm trong repo

- `bun run runner.ts health` = dòng health check guide; nguồn `machine` trong snapshot 15' → cảnh báo
  khi RAM free < 20%, swap > 2G, đĩa trống < 30G, load ≥ 6, `sleep ≠ 0`, `autorestart ≠ 1`
  (mức crit báo cả đêm). Brief sáng có dòng 🖥️ khi vượt mức.
- Skill Hermes: tối đa **2 agent code** song song, build/test tuần tự, `taskpolicy -b` cho lệnh nặng.
- [tay] Đĩa đang 33G trống: dọn theo guide §6 trước khi chuyển (clone mới + node_modules bên work
  sẽ ăn thêm vài GB).

## 7. Bài test → reply thread a Kenny kèm output/ảnh

| # | Bài | Cách lấy bằng chứng |
|---|---|---|
| 1 | Restart, không đụng vào → tự vào work, Orca/Hermes/Slack tự mở | ảnh màn hình + `bun run scripts/launchd.ts status` (hermes `running`) |
| 2 | Khoá màn 15' khi agent đang làm task | DM bot giao 1 task nhỏ → khoá màn → quay lại thấy MR |
| 3 | Điện thoại tắt wifi dùng 4G: Orca Mobile + VNC + Termius | 3 ảnh chụp điện thoại |
| 4 | Cách ly: `ls /Users/avada` → Permission denied; `sudo -v` → không có quyền | output Terminal ở work |
| 5 | Health check sau 1 ngày | `bun run runner.ts health` |
