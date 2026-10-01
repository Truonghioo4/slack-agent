#!/bin/bash
# Cài + cấu hình Hermes cho user hiện tại (guide user-work-24-7 §3) — chạy lại nhiều lần vẫn an toàn.
#   1. clone + cài runtime từ source (không cần sudo)       4. chặn lệnh nguy hiểm (approvals.deny)
#   2. wrapper ~/.local/bin/hermes                            5. nạp skill avada-assistant của repo này
#   3. API server 127.0.0.1:8642 + key (~/.hermes/.env)       6. ghi HERMES_API_KEY vào .env của bot
# Đăng nhập codex là bước TAY sau cùng: `hermes model` → OpenAI Codex.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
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
"$H" config set skills.external_dirs "[\"$REPO/hermes/skills\"]" >/dev/null

BOTENV="$REPO/.env"
touch "$BOTENV" && chmod 600 "$BOTENV"
if grep -q '^HERMES_API_KEY=' "$BOTENV"; then
  /usr/bin/sed -i '' "s|^HERMES_API_KEY=.*|HERMES_API_KEY=$KEY|" "$BOTENV"
else
  printf '\n# = API_SERVER_KEY trong ~/.hermes/.env\nHERMES_API_KEY=%s\n' "$KEY" >> "$BOTENV"
fi

echo "✓ Hermes sẵn sàng cho $USER (API 127.0.0.1:8642, skill: $REPO/hermes/skills)."
echo "  Còn lại (tay): hermes model → OpenAI Codex"
