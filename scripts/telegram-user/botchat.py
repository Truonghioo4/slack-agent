"""Client TEST — gửi 1 tin cho bot của chủ và in câu trả lời. KHOÁ CỨNG một đích: chỉ @celo_44_bot.
    uv run botchat.py "câu hỏi" [--wait 180]
Không có tham số đổi đích; không đọc, không gửi chat nào khác."""
import argparse, asyncio, time
from telethon import TelegramClient
from telethon.sessions import StringSession
from common import creds, secret

BOT = "celo_44_bot"  # đích DUY NHẤT — đổi bot thì sửa hằng này trong code, không qua tham số

async def main(text: str, wait: int) -> None:
    session = secret("telegram.user_session")
    if not session:
        raise SystemExit("Chưa đăng nhập: chạy login.py trong Terminal trước")
    api_id, api_hash = creds()
    async with TelegramClient(StringSession(session), api_id, api_hash) as client:
        bot = await client.get_entity(BOT)
        if not getattr(bot, "bot", False):
            raise SystemExit(f"@{BOT} không phải bot — dừng")
        sent = await client.send_message(bot, text)
        print(f">>> {text}", flush=True)
        seen, last_new, t0 = set(), time.time(), time.time()
        while time.time() - t0 < wait:
            await asyncio.sleep(3)
            got = False
            async for m in client.iter_messages(bot, min_id=sent.id, limit=20, reverse=True):
                if m.out or m.id in seen:
                    continue
                seen.add(m.id); got = True; last_new = time.time()
                print(f"<<< [{m.date:%H:%M:%S}] {m.message}", flush=True)
            # có trả lời rồi và 20s không có thêm tin → coi như xong lượt
            if seen and not got and time.time() - last_new > 20:
                break
        if not seen:
            print(f"(không có trả lời sau {wait}s)")

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("text")
    ap.add_argument("--wait", type=int, default=180)
    a = ap.parse_args()
    asyncio.run(main(a.text, a.wait))
