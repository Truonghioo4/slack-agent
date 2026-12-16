"""Phiên Telegram User API của chủ — đọc từ vault, KHÔNG BAO GIỜ in ra."""
import json, os, subprocess

def secret(key: str) -> str:
    r = subprocess.run(["get-secret", key], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else ""

def vault_path() -> str:
    # get-secret là symlink tới <brain>/vault/get-secret — secrets.json nằm cạnh nó
    return os.path.join(os.path.dirname(os.path.realpath(subprocess.check_output(["which", "get-secret"], text=True).strip())), "secrets.json")

def save_session(session: str) -> None:
    p = vault_path()
    with open(p) as f:
        data = json.load(f)
    data.setdefault("telegram", {})["user_session"] = session
    tmp = p + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    os.chmod(tmp, 0o600)
    os.replace(tmp, p)

def creds() -> tuple[int, str]:
    api_id, api_hash = secret("telegram.api_id"), secret("telegram.api_hash")
    if not api_id or not api_hash:
        raise SystemExit("Thiếu telegram.api_id / telegram.api_hash trong vault (lấy ở my.telegram.org → API development tools)")
    return int(api_id), api_hash
