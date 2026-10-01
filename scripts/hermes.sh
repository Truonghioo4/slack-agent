#!/bin/bash
# Wrapper chạy Hermes từ runtime pm của user HIỆN TẠI (generation đang chọn trong selected.json —
# đổi khi `hermes update`). Không có đường dẫn cứng: chạy được ở user avada lẫn <tên>-work.
set -euo pipefail
SRC="$HOME/.hermes/hermes-agent"
SEL=$(ls "$HOME"/.hermes/installs/*/pm-runtime/selected.json 2>/dev/null | head -1 || true)
[ -n "$SEL" ] || { echo "Hermes chưa cài cho user $USER — chạy scripts/hermes-setup.sh" >&2; exit 127; }
RT=$(dirname "$SEL")
GEN=$(/usr/bin/python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['generation'])" "$SEL")
exec "$RT/$GEN/bin/python" "$SRC/hermes" "$@"
