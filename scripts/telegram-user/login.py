"""Đăng nhập Telegram bằng tài khoản CHỦ — chạy TAY trong Terminal riêng (OTP/2FA không lọt vào log agent).
    cd ~/Workspaces/slack-bot-assistant/scripts/telegram-user && uv run login.py
Lưu StringSession vào vault telegram.user_session (600). Phiên = toàn quyền tài khoản: lộ thì vào
Telegram > Settings > Devices > Terminate session này."""
from telethon.sync import TelegramClient
from telethon.sessions import StringSession
from common import creds, save_session

api_id, api_hash = creds()
with TelegramClient(StringSession(), api_id, api_hash, device_model="truongnd-assistant (mac mini)") as client:
    client.start()  # hỏi số điện thoại, mã OTP, mật khẩu 2FA ngay trong Terminal
    me = client.get_me()
    save_session(client.session.save())
    print(f"✓ Đã đăng nhập {me.first_name} (@{me.username}) — phiên cất trong vault telegram.user_session")
