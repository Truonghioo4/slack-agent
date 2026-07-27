# slack-elon-bot — Trợ lý @elon (phân luồng bằng LLM + follow-up)

Khi Sam **mention @elon** (`U0B7DNBLD8R`) trong Slack, Haiku đọc tin nhắn (+ngữ cảnh) và **phân vào 1 trong 5 luồng**, rồi xử lý tương ứng. Chỉ **mention của Sam** (`US59J9CRM`) mới được xử lý. Mọi phản hồi elon→Sam hiện đi qua **DM** (`D0B891RD22U`) — xem *Stage 2*.

## 5 luồng (Haiku phân loại)

| Luồng | Ý nghĩa | elon làm gì |
|-------|---------|-------------|
| **FOLLOW_UP** | giao việc cho người khác | track + nhắc 80/100/120% + hỏi deadline nếu thiếu |
| **REMIND_ME** | nhắc chính Sam | track + nhắc (assignee = Sam) |
| **ACTION_NOW** | làm ngay 1 việc | spawn claude (Sonnet 5) thực thi → DM kết quả |
| **QUESTION** | hỏi đáp | claude trả lời → DM |
| **IGNORE** | tán gẫu / nhầm | bỏ qua |

- Không cần cú pháp cứng. Không cần ghi "Deadline:". Haiku tự hiểu deadline kể cả tương đối ("cuối tuần", "trước T6", "3 ngày nữa").
- Ghi **"Opus"** trong tin → executor (lane 3–4) dùng Opus thay vì Sonnet.
- Model dùng alias `haiku`/`sonnet`/`opus` → luôn là bản mới nhất mỗi tier.

## Deadline (FOLLOW_UP/REMIND_ME)
- Có deadline (rõ hoặc suy ra) → dùng luôn.
- Thiếu → elon **mention @Sam hỏi hạn** (Stage 1: trong DM; Stage 2: trong thread gốc). Sam reply trong thread gốc → elon parse cập nhật. **Quá 6h không trả lời → mặc định +2 ngày làm việc**.

## Nhắc theo mốc (% khoảng tạo→deadline)
| Mốc | Khi nào | Hành vi |
|-----|---------|---------|
| 80% | trước deadline | nhắc lần 1 |
| 100% | đúng deadline | nhắc |
| 120% | quá deadline | nhắc + `@Sam` |

Mỗi mốc 1 lần. Bỏ lỡ nhiều mốc (tool từng chết) → khi sống lại chỉ gửi mốc mới nhất.

## Đóng task (ngừng nhắc)
- **React** bất kỳ emoji lên message gốc, **hoặc**
- **Reply trong thread** với `done`/`xong`/`finish` **và** mention `@elon`.

## Digest
- **08:45** — digest đầy đủ (Quá hạn / ≤48h / Đang chờ / Chờ deadline).
- **18:00** — checklist ngắn + Slack link mỗi item.

## Chống burst khi deploy
Store có cờ `seeded`. Lần chạy đầu (chưa seeded) → **backfill** mọi mention 7 ngày qua thành "đã xử lý" và KHÔNG hành động → bot chỉ xử lý mention MỚI. Có thể chạy tay `bun run runner.ts seed`.

## Chạy tay
```bash
bun run runner.ts scan        # dry-run: phân luồng + in, KHÔNG execute/ack/save
bun run runner.ts seed        # backfill mention hiện có (đánh dấu đã xử lý)
bun run runner.ts heartbeat   # scan + xử lý luồng + nhắc mốc + deadline (30' cron)
bun run runner.ts digest      # 08:45
bun run runner.ts checklist   # 18:00
bun test                      # unit test helper thuần
```

## Kiến trúc
```
runner.ts        # heartbeat | digest | checklist | scan | seed
lib/route.ts     # Haiku phân luồng + parse deadline reply + executor (Sonnet/Opus)
lib/llm.ts       # spawn claude CLI (alias model = latest tier)
lib/slack.ts     # search.messages, reactions.get, conversations.replies, getPermalink, users.info (user_token) + chat.postMessage (bot_token) + auto-refresh
lib/parse.ts     # deadline math + mốc 80/100/120 + extractJson (helper thuần, có test)
lib/store.ts     # data/tasks.json (gitignored)
```

## Token / scope
`private/ag_keys.json › slack_elon_bot`. user_token: `search:read`, `reactions:read`. bot_token đã có (2026-07-27): `app_mentions:read`, `channels:join`, `channels:read`, `reactions:write` (+ chat:write…) → **đủ cho Stage 2 real-time**.

## Deploy (Mac Mini home)
3 launchd job symlink từ folder này:
| Label | Lịch |
|-------|------|
| `com.avada.elon-followup` | mỗi 30 phút |
| `com.avada.elon-followup-digest` | 08:45 |
| `com.avada.elon-followup-checklist` | 18:00 |

Log: `~/Library/Logs/com.avada.elon-followup*.log`. Registry: `jobs.json` (repo root).

## Stage 2 (ĐÃ BUILD — real-time)
`daemon.ts` — Socket Mode `com.avada.elon-daemon` (KeepAlive) trên Mac Mini:
- **app_mention** ở channel → Haiku phân luồng → xử lý NGAY, reply **trong thread gốc**, react ⏳→✅/📌/❓ (auto-join channel public; private/DM-group không join được → fallback DM Sam).
- **message DM Sam** → trợ lý hội thoại Opus (thay daemon `30-projects/elon-bot` cũ đã retire).
- FOLLOW_UP/REMIND_ME → `appendInbox()`; poll `heartbeat` drain vào tasks.json rồi lo nhắc mốc + deadline.
- Poll 30' = scheduler nhắc + **lưới an toàn** cho mention ở channel daemon không nhận event (bot chưa là member). Mention lần đầu ở channel lạ do poll bắt (DM); sau khi bot join thì realtime.

Retire elon-bot cũ: `launchctl bootout` + `com.avada.elon-bot.plist.disabled`.
