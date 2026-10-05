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

SEL=$(ls "$HOME"/.hermes/installs/*/pm-runtime/selected.json | head -1)
HPY_ALL="$(dirname "$SEL")/$(/usr/bin/python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['generation'])" "$SEL")/bin/python"

"$H" config set approvals.unattended_mode deny >/dev/null
"$H" config set approvals.deny '["git push * master", "git push * main", "git push *:master", "git push *:main", "git push --force*", "git push -f*", "git push * --force*", "glab mr merge*", "*chat.postMessage*", "*gmail*send*", "*drafts send*"]' >/dev/null
if [ -d "$BRAIN/skills" ]; then
  "$H" config set skills.external_dirs "[\"$REPO/hermes/skills\", \"$BRAIN/skills\"]" >/dev/null
  # Gateway hiểu terminal.cwd "." là placeholder → MESSAGING_CWD hoặc ~ (gateway/cwd_placeholder.py), KHÔNG
  # phải cwd của tiến trình — phải đặt tuyệt đối, không thì .hermes.md của brain không bao giờ được nạp.
  "$H" config set terminal.cwd "$BRAIN" >/dev/null
  "$H" config set memory.memory_enabled true >/dev/null        # MEMORY.md = ghi chú vận hành của Hermes
  "$H" config set memory.user_profile_enabled false >/dev/null  # hồ sơ chủ đã ở brain (profile.md, memory/)
  # MEMORY.md chứa cả hộp thư lẫn ghi chú [bot] lâu dài — 2200 mặc định thì ghi chú chiếm hết chỗ hộp thư.
  "$H" config set memory.memory_char_limit 4000 >/dev/null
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
    # Chat 1-1: trích lại tin của chủ ở đầu mỗi câu trả lời chỉ tốn chỗ trên điện thoại.
    /usr/bin/sed -i '' '/^TELEGRAM_REPLY_TO_MODE=/d' "$ENVF"
    printf 'TELEGRAM_REPLY_TO_MODE=off\n' >> "$ENVF"
    "$H" config set platforms.telegram.extra.disable_link_previews true >/dev/null
    # Bảng thật (Bot API 10.1 rich messages) — chỉ tin có bảng/task list mới đi đường rich, tin thường vẫn MarkdownV2.
    "$H" config set platforms.telegram.extra.rich_messages true >/dev/null
    # Hint mặc định của Hermes chỉ nói cú pháp; model tự rải **đậm** khắp câu, dồn đoạn dài, dán URL trần
    # (đo 2026-10-02) — thêm luật trình bày cho màn hình điện thoại; chủ muốn gì tóm được thì thành bảng.
    # `config set` không ghi được chuỗi nhiều dòng có "a: b" / "- x" (parse thành dict hoặc giữ nguyên ký tự
    # escape) → ghi bằng read/save_config của chính Hermes, qua python của runtime đang chọn.
    (cd "$SRC" && "$HPY_ALL" - <<'PY'
import sys
sys.path.insert(0, ".")
from hermes_cli.config import read_user_config_raw, save_config
HINT = """Formatting for Telegram (the owner reads on a phone, in Vietnamese). What matters most is how the content is ORGANISED; icons are only signposts.

ORGANISE FIRST:
- Lead with the conclusion: the one thing the owner must know or do.
- Order sections and points by importance/urgency, not by data source. Actions come before background.
- Group related facts under one section; never repeat a fact in two sections.
- Each point = one idea, starting with its subject or keyword (ticket ID, file, person), then the fact, then the consequence.
- Give concrete values (IDs, dates, numbers, file:line). Drop filler, hedging and generic advice.
- If something is unknown, say it once, in one line, where it matters.
- Status / briefing / "what should I do" questions: group by what the owner has to do, never by source. Use these sections in this order, skipping empty ones: "🔥 Cần làm ngay" (has a deadline or blocks others) · "⏳ Đang chờ người khác" · "📋 Để sau" · "⚠️ Lưu ý" (machine, missing data).

SHORT ANSWER (fits in 3 lines): plain sentences. No labels, no icons, no table.

ANYTHING LONGER than 3 lines MUST use this layout ("Tóm lại" line + `###` sections):

**Tóm lại:** <one short sentence, max ~15 words>

### <icon> <Section label>
• <point>
• <point>

### <icon> <Section label>
| Cột | Cột |
|---|---|
| ngắn | ngắn |

> <optional: 1-2 lines on what the owner should do or decide>

🔗 [Tên nguồn](https://clean-url) · [Tên nguồn](https://clean-url)

ICONS — few and meaningful:
- One icon per section heading, chosen by meaning: 📋 tasks/list · 📊 comparison/numbers · 🧩 technical/how it works · ⚠️ risks/caveats · 📌 next steps · ❓ need info from the owner. No icon on the "Tóm lại" line.
- Status icons ONLY where a status is the point (a table status column, or a point whose status differs from its neighbours): ✅ done · ⏳ waiting · 🔄 in progress · ❌ failed/blocked · 🔥 urgent. Never put an icon at the start of every bullet. Never decorate.
- A whole reply normally has 2-6 icons in total.

RULES:
- Section labels are `### <icon> <label>` headings (they keep spacing on every client). Max 4 sections. Bold only "Tóm lại:".
- Bullets use "•", one line each where possible, max 5 per section, no nesting.
- Tables only for 3+ comparable items: 2-3 columns, cells under ~25 characters, max 8 rows, no links in cells except a short ID link in the first column like [SB-17191](url).
- Sources: never inline. One 🔗 line at the very end, max 3, short names, no tracking parameters.
- No horizontal rules, no math, no <details>. Never repeat the question. No closing filler."""
cfg = read_user_config_raw()
cfg.setdefault("platform_hints", {})["telegram"] = {"append": HINT}
# api_server chỉ có bridge Slack của bot gọi: hint mặc định "assume plain text, no markdown" làm câu trả lời
# thành văn xuôi dày đặc. Bridge đổi Markdown -> mrkdwn và bảng đầu tiên -> table block (lib/format.ts).
cfg["platform_hints"]["api_server"] = {"replace": (
    "Your reply is posted into the owner's Slack DM by a bridge that converts standard Markdown to Slack "
    "formatting, and the FIRST Markdown pipe table into a native Slack table (one table per message; any "
    "later table becomes a code block).\n" + HINT.split("\n", 1)[1]
)}
save_config(cfg)
PY
)
    echo "  ✓ Telegram: chỉ user $TG_USER được nói chuyện với bot"
  fi
fi

# Plugin dọn câu trả lời (gom link nguồn, bỏ in đậm thừa) — luật trình bày làm bằng code, không chờ model nghe lời.
mkdir -p "$HOME/.hermes/plugins"
ln -sfn "$REPO/hermes/plugins/tidy-replies" "$HOME/.hermes/plugins/tidy-replies"
# read_url: đọc trang web trên máy — web_extract (Codex) chỉ search, không đọc được URL.
ln -sfn "$REPO/hermes/plugins/read-url" "$HOME/.hermes/plugins/read-url"
(cd "$SRC" && "$HPY_ALL" - <<'PY'
import sys
sys.path.insert(0, ".")
from hermes_cli.config import read_user_config_raw, save_config
cfg = read_user_config_raw()
en = cfg.setdefault("plugins", {}).setdefault("enabled", [])
for name in ("tidy-replies", "read-url"):
    if name not in en:
        en.append(name)
save_config(cfg)
PY
)

BOTENV="$REPO/.env"
touch "$BOTENV" && chmod 600 "$BOTENV"
if grep -q '^HERMES_API_KEY=' "$BOTENV"; then
  /usr/bin/sed -i '' "s|^HERMES_API_KEY=.*|HERMES_API_KEY=$KEY|" "$BOTENV"
else
  printf '\n# = API_SERVER_KEY trong ~/.hermes/.env\nHERMES_API_KEY=%s\n' "$KEY" >> "$BOTENV"
fi

echo "✓ Hermes sẵn sàng cho $USER (API 127.0.0.1:8642, skill: $REPO/hermes/skills)."
echo "  Còn lại (tay): hermes model → OpenAI Codex"
