#!/bin/bash
# Cài + cấu hình Hermes cho user hiện tại (guide user-work-24-7 §3) — chạy lại nhiều lần vẫn an toàn.
#   1. clone + cài runtime từ source (không cần sudo)       4. chặn lệnh nguy hiểm (approvals.deny)
#   2. wrapper ~/.local/bin/hermes                            5. nạp skill avada-assistant của repo này
#   3. API server 127.0.0.1:8642 + key (~/.hermes/.env)       6. ghi HERMES_API_KEY vào .env của bot
#   8. Telegram nếu vault có telegram.bot_token + telegram.user_id (allowlist bắt buộc)
#   7. nối brain (~/Workspaces/MyOwnBrain): nạp skills/ của brain; MEMORY.md của Hermes chỉ giữ ghi chú
#      vận hành, tri thức về chủ/dự án đi qua brain với cổng [CHỜ DUYỆT] (rules/memory-protocol.md)
# Đăng nhập codex là bước TAY sau cùng: `hermes model` → OpenAI Codex.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BRAIN="${BRAIN_DIR:-$HOME/Workspaces/MyOwnBrain}"
SRC="$HOME/.hermes/hermes-agent"

if [ ! -x "$SRC/setup-hermes.sh" ]; then
  git clone --depth 50 https://github.com/NousResearch/hermes-agent "$SRC"
fi
ls "$HOME"/.hermes/installs/*/pm-runtime/selected.json >/dev/null 2>&1 || (cd "$SRC" && ./setup-hermes.sh --runtime-only)

mkdir -p "$HOME/.local/bin"
ln -sf "$REPO/scripts/hermes.sh" "$HOME/.local/bin/hermes"
H="$HOME/.local/bin/hermes"

ENVF="$HOME/.hermes/.env"
touch "$ENVF" && chmod 600 "$ENVF"
if ! grep -q '^API_SERVER_KEY=' "$ENVF"; then
  printf 'API_SERVER_ENABLED=true\nAPI_SERVER_HOST=127.0.0.1\nAPI_SERVER_PORT=8642\nAPI_SERVER_KEY=%s\n' "$(openssl rand -hex 24)" >> "$ENVF"
fi
KEY=$(grep '^API_SERVER_KEY=' "$ENVF" | cut -d= -f2-)

"$H" config set approvals.unattended_mode deny >/dev/null
"$H" config set approvals.deny '["git push * master", "git push * main", "git push *:master", "git push *:main", "git push --force*", "git push -f*", "git push * --force*", "glab mr merge*", "*chat.postMessage*", "*gmail*send*", "*drafts send*"]' >/dev/null
if [ -d "$BRAIN/skills" ]; then
  "$H" config set skills.external_dirs "[\"$REPO/hermes/skills\", \"$BRAIN/skills\"]" >/dev/null
  # Gateway hiểu terminal.cwd "." là placeholder → MESSAGING_CWD hoặc ~ (gateway/cwd_placeholder.py), KHÔNG
  # phải cwd của tiến trình — phải đặt tuyệt đối, không thì .hermes.md của brain không bao giờ được nạp.
  "$H" config set terminal.cwd "$BRAIN" >/dev/null
  "$H" config set memory.memory_enabled true >/dev/null        # MEMORY.md = ghi chú vận hành của Hermes
  "$H" config set memory.user_profile_enabled false >/dev/null  # hồ sơ chủ đã ở brain (profile.md, memory/)
  "$H" config set skills.write_approval true >/dev/null   # skill Hermes tự tạo chỉ được stage, không tự áp
else
  "$H" config set skills.external_dirs "[\"$REPO/hermes/skills\"]" >/dev/null
  echo "  (chưa có brain ở $BRAIN — Hermes dùng memory riêng)"
fi

# Telegram (tuỳ chọn): token + user id cất trong vault — chỉ chủ (allowlist) điều khiển được Hermes.
if command -v get-secret >/dev/null 2>&1; then
  TG_TOKEN=$(get-secret telegram.bot_token 2>/dev/null || true)
  TG_USER=$(get-secret telegram.user_id 2>/dev/null || true)
  if [ -n "$TG_TOKEN" ] && [ -n "$TG_USER" ]; then
    /usr/bin/sed -i '' '/^TELEGRAM_BOT_TOKEN=/d;/^TELEGRAM_ALLOWED_USERS=/d;/^TELEGRAM_HOME_CHANNEL=/d' "$ENVF"
    # home channel = chat riêng với chủ (chat id = user id) — không đặt thì Hermes hỏi /sethome ở tin đầu
    printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_ALLOWED_USERS=%s\nTELEGRAM_HOME_CHANNEL=%s\n' "$TG_TOKEN" "$TG_USER" "$TG_USER" >> "$ENVF"
    echo "  ✓ Telegram: chỉ user $TG_USER được nói chuyện với bot"
  fi
fi

BOTENV="$REPO/.env"
touch "$BOTENV" && chmod 600 "$BOTENV"
if grep -q '^HERMES_API_KEY=' "$BOTENV"; then
  /usr/bin/sed -i '' "s|^HERMES_API_KEY=.*|HERMES_API_KEY=$KEY|" "$BOTENV"
else
  printf '\n# = API_SERVER_KEY trong ~/.hermes/.env\nHERMES_API_KEY=%s\n' "$KEY" >> "$BOTENV"
fi

echo "✓ Hermes sẵn sàng cho $USER (API 127.0.0.1:8642, skill: $REPO/hermes/skills)."
echo "  Còn lại (tay): hermes model → OpenAI Codex"
