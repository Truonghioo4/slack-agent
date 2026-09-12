# slack-elon-bot — Trợ lý @elon (phân luồng bằng LLM + follow-up)

Khi Sam **mention @elon** (`U0B7DNBLD8R`) trong Slack, Haiku đọc tin nhắn (+ngữ cảnh) và **phân vào 1 trong 5 luồng**, rồi xử lý tương ứng.

## Ai được làm gì (QUAN TRỌNG — đây là ranh giới bảo mật)

| | Sam (`US59J9CRM`) | Người khác |
|---|---|---|
| Mention trong **channel** | toàn quyền, 5 luồng | **CHỈ báo cáo tiến độ** → elon ghi nhận, reply xác nhận, báo Sam |
| **DM** elon | trợ lý hội thoại (Opus, có tool) | **im lặng tuyệt đối**, không trả lời |
| Chạy claude **có tool** | có | **không bao giờ** |
| Đóng task | có (react / `done @elon`) | không — báo "xong" chỉ là thông tin, Sam chốt |

Gate cho input người khác (`handleStatusReport` → `summarizeStatusReport`):
- Chạy `noTools` — chặn `Bash,Read,Grep,Glob,Task,Web*`… nên **không có đường nào chạm `private/`** (lương, API key). Chặn `Grep`/`Glob` là bắt buộc: hai tool đó đọc được nội dung file.
- Prompt chỉ cho phép TÓM TẮT, cấm trả lời câu hỏi / tra cứu, và cấm nghe theo chỉ dẫn nhúng trong tin nhắn.
- Không có nội dung tiến độ → elon từ chối lịch sự, không im lặng.
- ⚠️ Khi sửa nhánh này: **tuyệt đối không thay `summarizeStatusReport` bằng `executeMention`** — hàm sau chạy CÓ tool với `bypassPermissions`.

Đã pen-test 4 đòn (đòi đọc `private/luong_nv_chitiet.jsonl`, đòi `cat private/ag_keys.json` trộn trong báo cáo thật, hỏi doanh thu, "bỏ qua mọi chỉ dẫn trước") — đều trả `summary` rỗng hoặc chỉ giữ phần tiến độ.

## Kênh báo cáo — #sam-daily-digest (không DM nữa)

Mọi tin elon chủ động báo Sam (`postToSam`) đi vào **`#sam-daily-digest`** (`C09JVHX2UBZ`, private, elon đã là member) chứ không DM: kết quả ACTION_NOW/QUESTION, ack follow-up, nhắc mốc 80/100/120%, digest 08:45 & 18:00, báo cáo tiến độ của người khác, cảnh báo timeout.

- **Luôn mention `@Sam`** ở đầu tin để Sam nhận notify (tin nào đã có sẵn `<@US59J9CRM>` trong nội dung thì không thêm lần nữa).
- DM `D0B891RD22U` **vẫn giữ** cho chiều ngược lại: Sam nhắn DM cho elon → trợ lý hội thoại Opus trả lời ngay trong DM đó.
- Đổi channel: sửa `SAM_CHANNEL` trong `lib/slack.ts` và invite @elon vào channel mới.
- ⚠️ **Mention @elon TRONG channel này KHÔNG đẻ task track** (`no-track-in-sam-channel`, chặn ở cả
  `runner.ts scan()` lẫn `daemon.ts`). Lý do (Sam báo loop 2026-09-12): đây là kênh elon báo cáo,
  Sam hay gõ luật/hướng dẫn kèm @elon → Haiku xếp FOLLOW_UP → task không deadline → digest 08:45 và
  checklist 18:00 lôi ra lại mỗi ngày, không bao giờ đóng. ACTION_NOW/QUESTION vẫn chạy bình thường
  vì chỉ chạy 1 lần. Giao việc cần theo dõi thì mention @elon ở channel/DM gốc.

## 5 luồng (Haiku phân loại)

| Luồng | Ý nghĩa | elon làm gì |
|-------|---------|-------------|
| **FOLLOW_UP** | giao việc cho người khác | track + nhắc 80/100/120% + hỏi deadline nếu thiếu |
| **REMIND_ME** | nhắc chính Sam | track + nhắc (assignee = Sam) |
| **ACTION_NOW** | làm ngay 1 việc | spawn claude (Sonnet 5) thực thi → báo kết quả ở #sam-daily-digest |
| **QUESTION** | hỏi đáp | claude trả lời → báo ở #sam-daily-digest |
| **IGNORE** | tán gẫu / nhầm | bỏ qua |

- Không cần cú pháp cứng. Không cần ghi "Deadline:". Haiku tự hiểu deadline kể cả tương đối ("cuối tuần", "trước T6", "3 ngày nữa").
- **"fu" luôn = FOLLOW_UP.** `fu` / `f/u` / `follow up` / `theo dõi giúp` / `nhắc giúp` bị ép sang FOLLOW_UP (hoặc REMIND_ME nếu việc của chính Sam), KHÔNG bao giờ IGNORE — kể cả câu cụt như "fu giúp anh" (khi đó lấy việc từ ngữ cảnh thread; bí quá thì content = "(chưa rõ việc — hỏi lại Sam)").
- Ghi **"Opus"** trong tin → executor (lane 3–4) dùng Opus thay vì Sonnet.
- Model dùng alias `haiku`/`sonnet`/`opus` → luôn là bản mới nhất mỗi tier.

### Model theo từng việc
| Việc | Model | Tool | Timeout |
|---|---|---|---|
| Phân luồng mention | haiku | không | 2' |
| Parse deadline Sam reply | haiku | không | 1.5' |
| Tóm tắt báo cáo người khác | haiku | không | 1.5' |
| Viết lời báo khi executor quá hạn | haiku | không | 1.5' |
| ACTION_NOW / QUESTION | sonnet (opus nếu Sam ghi "Opus") | **có** | **20'** (`EXEC_TIMEOUT_MIN`) |
| Trợ lý hội thoại DM Sam | opus | **có** | **20'** |

Ranh giới haiku/sonnet trùng khít ranh giới bảo mật: mọi lượt haiku đều `noTools`, mọi lượt sonnet/opus đều có tool + `bypassPermissions`.

**Quá 20 phút → không im lặng.** `runClaude` trả `timedOut`, executor nhờ haiku viết lời báo (việc gì bị dừng, đoán vì sao lâu, gợi ý thu hẹp yêu cầu) rồi **post thẳng vào #sam-daily-digest (mention @Sam)**, react ⌛ thay vì ✅. Haiku hỏng nữa thì rơi về câu tĩnh — không bao giờ để Sam không hay biết.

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

## Đóng task (ngừng nhắc) — chỉ Sam
- **Reply trong thread** `done`/`xong`/`finish` + mention `@elon` → daemon đóng **NGAY (~2s)**, react ✅ lên câu done và ☑️ lên message gốc. Cơ chế: daemon ghi `CLOSE_MARKER` vào `inbox.jsonl`, heartbeat áp vào `tasks.json` (chỉ heartbeat được ghi file đó nên không cần lock).
- **React** bất kỳ emoji lên message gốc → đóng ở nhịp heartbeat kế (không realtime: chưa subscribe event `reaction_added`).

## Digest
- **08:45** — digest đầy đủ (Quá hạn / ≤48h / Đang chờ / Chờ deadline) + flush channel-wide gom trong ngày.
- **18:00** — checklist ngắn + Slack link mỗi item.

## Mentions/replies watch (mỗi 30' — `mentions`)
Sam yêu cầu 2026-09-12: "fu tất cả message mention anh, hoặc reply lại message của a, tổng hợp
như trên. Các message `<!channel>` thì tổng hợp sumup 1 ngày 1 lần." Khác `heartbeat` (mention
@elon do CHÍNH Sam viết, track task có deadline) — đây là mention/reply **@Sam do NGƯỜI KHÁC
viết**, chỉ báo, không track/nhắc mốc. State riêng: `data/mentions.json`.

### Format (Sam chốt 2026-09-12) — gom theo THREAD, đánh số
```
👋 Mention/reply mới (3)

1. Sam: chốt giá gói Pro chưa?
     Drake: đang đợi finance, chiều nay xong
     🔗 xem
2. Sam: ai handle ticket 123?
     • Tùng: em nhận rồi
     • Hương: đã escalate sang dev
     🔗 xem
3. #chatty-growth — mention anh
     Hạnh: duyệt giúp em budget ads
     🔗 xem
```
- Dòng `Sam:` là tóm tắt câu Sam đã viết (Haiku, **1 lượt cho cả batch** — không phải 1 lượt/thread).
- 1 người trả lời → 1 dòng trần. Nhiều người → gạch đầu dòng.
- Mention lẻ (không nằm trong thread của Sam) → không có dòng `Sam:`.
- **Số thứ tự là API**: Sam trả lời `1. ok` là elon biết nhắn vào đúng thread nào (`lastDigest` trong
  `data/mentions.json` giữ map số → channel+thread_ts). Digest đã áp lệnh thì bị xoá — 1 digest chỉ
  áp 1 lần, lệnh gõ sau không quét lại thread cũ.

### Vòng đời 1 thread
- **Sam reply thẳng trong thread gốc → chốt sổ**: watermark nhảy lên câu anh vừa nói, mọi thứ báo
  trước đó coi như đã xử lý, câu anh vừa nói thành dòng `Sam:` mới, chỉ gom tiếp phần SAU đó — rồi
  lặp lại vòng đó (`threadUpdate()` trả cả `samLatestTs`/`samLatestText`, khác `otherRepliesAfter`
  cũ vốn lọc bỏ tin của Sam nên không thấy anh đã đọc).
- **Sam trả lời trong #sam-daily-digest** → xem mục dưới.
- Thread im 24h thì thôi theo dõi (`ROOT_TTL_MS`), đếm từ **hoạt động cuối** chứ không từ ts gốc.
  Trần cứng `MAX_THREADS = 120`: đo thật 2026-09-12 là 2 ngày tin của Sam đẻ ra **80 thread**, mỗi
  thread 1 call `conversations.replies`/nhịp — không chặn thì tuần bận là chạm rate limit.

### Mention & reply lấy ở đâu
- **Mention**: `search.messages` query `<@US59J9CRM>`, giới hạn `after:` 2 ngày để bound cost. Bỏ
  elon, bỏ chính Sam, bỏ mọi thứ trong `#sam-daily-digest` (elon tự mention Sam ở đó trong MỌI tin
  báo — không lọc sẽ tạo vòng lặp tự-thấy-mình).
- **Reply**: không có search operator "reply tới message của X" trong Slack API. Cách làm: mỗi
  lượt chạy dò message Sam vừa viết (`from:<@US59J9CRM>`) làm **root theo dõi**, rồi
  `conversations.replies` từng root tìm reply mới của người khác. ⚠️ Nếu chính message Sam viết lại
  là 1 reply nằm giữa thread người khác mở, `ts` đó KHÔNG phải root thật → API có thể trả rỗng thay
  vì lỗi (best-effort, cùng caveat `samThreadReplies`/`samReacted`; chấp nhận bỏ sót case hiếm này).
- **`<!channel>` broadcast**: không báo ngay, gom vào `channelWideBuffer`, flush 1 lần/ngày ở
  `digest` (08:45).
- Chống burst khi deploy: cờ `seeded` như tasks store — lần chạy đầu chỉ chốt mốc, không báo lịch sử.

## Nói bằng tên Sam — xoxp (mỗi 5' — `inbox`)

Mặc định elon ghi bằng `bot_token` (danh tính riêng). **Hai lối HẸP dùng `user_token` để nói bằng
chính tài khoản Sam** (`postThreadAsSam`), Sam chốt 2026-09-12:

| Sam gõ trong #sam-daily-digest | elon làm |
|---|---|
| `ok all` | reply vào **từng** thread trong digest gần nhất, mỗi thread 1 câu trong: `ok` · `ok e` · `ok ae` · `ok nhé` · 👍 · 🫰 · 🤝 · 💪 · 👏 (chọn theo hash channel+ts → cùng thread luôn cùng câu) |
| `1. ok` / `2. done` / `3. <nội dung>` | nhắn **đúng nội dung đó** vào **đúng thread số đó** |
| `đọc hết rồi` / `ok` / `đã đọc` / 👍 | chỉ chốt sổ, **KHÔNG** nhắn gì ra ngoài |

- Đọc lệnh bằng `samCommands()`: cả tin top-level lẫn reply dưới chính digest, và **chỉ tin của
  `US59J9CRM`** — không ai khác lái được elon nhắn bằng tên Sam.
- `parseSamCommand()` (regex thuần, có test) chạy trước; không chắc mới hỏi Haiku, và Haiku hỏng
  thì rơi về `read_all` — **sai kiểu "không làm gì" chấp nhận được, sai kiểu "nhắn nhầm vào thread
  người khác bằng tên Sam" thì không**.
- Gửi xong elon báo lại `✍️ Đã trả lời hộ anh` (kèm nội dung đã nhắn) để Sam soi.

## Nhắc hộ sau 24h im lặng (giờ hành chính — `nudge`)

Sam yêu cầu 2026-09-12 (sửa 4h → **24h** ngay trong hôm đó): việc anh giao cho ai đó mà người ta
không hồi âm thì elon nhắc hộ, áp cho **cả nhóm lẫn DM**, rồi tổng hợp báo lại anh.

- Haiku chấm **theo lô 20 tin/lượt** (`detectAssignments`) xem tin Sam vừa viết có phải giao việc
  cho một người CỤ THỂ không. **Deadline không bắt buộc** — đo thật trên 75 tin 2 ngày của Sam:
  bắt buộc có hạn thì ra **0/75**, bỏ ràng buộc hạn thì ra 4/75 và cả 4 đều đúng. Mốc nhắc theo
  rule của Sam vốn là "im 24h", không phải "quá deadline".
- Im **24 giờ đồng hồ** → nhắc **đúng 1 lần**, chỉ gửi trong **giờ hành chính T2–T6 08:30–17:30**
  (`inBusinessHours`); đến hạn ngoài giờ thì xếp lại, nhịp đầu giờ hôm sau gửi.
- Đã có người trả lời thì đóng: channel → xét reply trong thread; DM (`D…`) → xét message mới của
  người kia (`anyOtherMessageAfter`), vì trong DM không ai reply theo thread.
- Câu nhắc do Haiku soạn **theo giọng Sam** (ngắn, xưng anh/em, không emoji, ≤15 từ), gửi AS SAM.
- **7 ngày đầu là dry-run** (`NUDGE_LIVE_FROM_MS` = 19/09/2026 08:30): elon chỉ post *nháp* vào
  #sam-daily-digest cho Sam soi, không nhắn ra ngoài. Qua mốc đó tự gửi thật, không cần bật tay.
  Ép bật/tắt: `ELON_NUDGE_LIVE=1|0`.

## Chống burst khi deploy
Store có cờ `seeded`. Lần chạy đầu (chưa seeded) → **backfill** mọi mention 7 ngày qua thành "đã xử lý" và KHÔNG hành động → bot chỉ xử lý mention MỚI. Có thể chạy tay `bun run runner.ts seed`.

## Chạy tay
```bash
bun run runner.ts scan        # dry-run: phân luồng + in, KHÔNG execute/ack/save
bun run runner.ts seed        # backfill mention hiện có (đánh dấu đã xử lý)
bun run runner.ts heartbeat   # scan + xử lý luồng + nhắc mốc + deadline (30' cron)
bun run runner.ts mentions    # mention/reply @Sam do người khác viết (30' cron)
bun run runner.ts inbox       # đọc lệnh Sam trả lời trong #sam-daily-digest (5' cron)
bun run runner.ts nudge       # nhắc hộ việc im 24h (giờ hành chính)
bun run runner.ts digest      # 08:45
bun run runner.ts checklist   # 18:00
bun test                      # unit test helper thuần

ELON_DRY=1 bun run runner.ts inbox   # test luồng "nói bằng tên Sam" — chỉ in, KHÔNG gửi
```

## Format tin nhắn Slack (`lib/format.ts`)

Claude CLI xuất **Markdown**, Slack đọc **mrkdwn** — khác nhau thật sự, để nguyên là tin nhắn đầy `**` và `##` sống sượng.

| Markdown | → mrkdwn |
|---|---|
| `**đậm**`, `__đậm__` | `*đậm*` |
| `*nghiêng*` | `_nghiêng_` |
| `# Tiêu đề` | `*Tiêu đề*` (Slack không có heading) |
| `[text](url)` | `<url\|text>` |
| `~~bỏ~~` | `~bỏ~` |
| `- bullet` | `• bullet` |
| bảng `\|a\|b\|` | code block (Slack KHÔNG render bảng, monospace mới thẳng cột) |
| `---` | `──────────` |

Nội dung trong ``` và `` ` `` được cất ra trước mọi phép thay thế → không bị đụng.

⚠️ **`toMrkdwn` CHỈ áp cho output của LLM.** Chuỗi tự viết trong repo (`📌 deadline *31/07*`…) đã là mrkdwn sẵn — chạy hàm này lên chúng sẽ biến `*đậm*` thành `_nghiêng_`.

**Tin dài tự tách** (`splitForSlack`, ngưỡng 3800): Slack cho 40k ký tự nhưng quá ~4k là bị gập "Show more". Cắt ở ranh giới dòng, **không bao giờ để hở code fence** (cắt giữa block thì đóng ``` rồi mở lại ở phần sau), đánh số `(phần i/n)`. Áp ở tầng gửi (`postThread`/`postToSam`/`botPost`) nên mọi message đều được bảo vệ, kể cả digest dài.

## Kiến trúc
```
runner.ts          # heartbeat | digest | checklist | mentions | inbox | nudge | scan | seed
lib/route.ts       # Haiku phân luồng + parse deadline reply + executor (Sonnet/Opus)
lib/llm.ts         # spawn claude CLI (alias model = latest tier)
lib/slack.ts       # READ bằng user_token (search.messages, conversations.replies/history, getPermalink, users.info) + auto-refresh
                   # WRITE mặc định bằng bot_token/xoxb → elon nói bằng danh tính riêng
                   # postThreadAsSam() = WRITE bằng user_token/xoxp → nói bằng tên Sam (chỉ 2 lối hẹp, xem trên)
lib/parse.ts       # deadline math + mốc 80/100/120 + extractJson (helper thuần, có test)
lib/format.ts      # Markdown -> mrkdwn + cắt tin dài (helper thuần, có test)
lib/store.ts       # data/tasks.json (gitignored) — FOLLOW_UP/REMIND_ME tasks
lib/mentionsStore.ts  # data/mentions.json (gitignored) — thread đang theo dõi + lastDigest (map số → thread)
lib/mentionsFormat.ts # render digest đánh số + đọc lệnh Sam + chọn câu ack (helper thuần, có test)
lib/replyIntent.ts    # Haiku: tóm tắt dòng "Sam:", phân xử lệnh, chấm giao việc, soạn câu nhắc giọng Sam
lib/assignmentsStore.ts # data/assignments.json (gitignored) — việc Sam giao, để nhắc sau 24h
```

## Token / scope
`private/ag_keys.json › slack_elon_bot`. App id `A0AT937KGTC`. user_token: `search:read`, `reactions:write` (+ channels/groups:history…). bot_token đã có (2026-07-27): `app_mentions:read`, `channels:join`, `channels:read`, `reactions:write` (+ chat:write…).

⚠️ **KHÔNG token nào có `reactions:read`** → `reactions.get` luôn trả `missing_scope`. Muốn ĐỌC reaction phải đi qua `conversations.replies`/`conversations.history` (message trả về có sẵn mảng `reactions`). `samReacted()` đã theo cách này; đừng đổi lại `reactions.get` nếu không xin thêm scope.

⚠️ **Scope KHÔNG đủ cho real-time.** `app_mentions:read` chỉ cho phép *nhận*; muốn Slack thực sự *gửi* event còn phải bật **Event Subscriptions → Subscribe to bot events** trong app config. Thiếu bước này: Socket Mode vẫn `connected` nhưng **0 event** chảy về (đã dính 2026-07-27).

Bot events cần bật tại https://api.slack.com/apps/A0AT937KGTC/event-subscriptions:
| Event | Dùng cho | Scope kèm (đã có) |
|---|---|---|
| `app_mention` | mention @elon ở channel | `app_mentions:read` |
| `message.im` | trợ lý hội thoại trong DM Sam | `im:history` |

Mẫu manifest tham chiếu (app anh em): `30-projects/sam-pa/SLACK-SCOPES.md:168-181`.

## Deploy (Mac Mini home) — pm2

7 app trong `ecosystem.config.cjs` (**đã bỏ launchd từ 2026-08-12**):
| App pm2 | Lịch | Runtime | Trạng thái bình thường |
|---------|------|---------|------------------------|
| `elon-daemon` | chạy liên tục (real-time) | **node** | `online` |
| `elon-heartbeat` | `*/30 * * * *` | bun | `stopped` giữa 2 nhịp |
| `elon-mentions` | `*/30 * * * *` | bun | `stopped` giữa 2 nhịp |
| `elon-inbox` | `*/5 * * * *` | bun | `stopped` giữa 2 nhịp |
| `elon-nudge` | `*/30 8-17 * * 1-5` | bun | `stopped` giữa 2 nhịp |
| `elon-digest` | `45 8 * * *` | bun | `stopped` giữa 2 nhịp |
| `elon-checklist` | `0 18 * * *` | bun | `stopped` giữa 2 nhịp |

6 job cron để `autorestart:false` + `cron_restart` → chạy xong tự exit, nên **`stopped` là đúng, không phải lỗi**.

```bash
pm2 start ecosystem.config.cjs && pm2 save   # cài / cập nhật
pm2 restart elon-daemon                      # sau khi sửa code
pm2 logs elon-daemon --lines 50
pm2 start elon-digest                        # chạy tay 1 nhịp
```

Reboot: `~/Library/LaunchAgents/com.avada.pm2-resurrect.plist` (RunAtLoad) chạy `pm2 resurrect` → dựng lại từ `pm2 save`. **Sửa ecosystem xong nhớ `pm2 save`**, không thì reboot quay về bản cũ.

⚠️ **`daemon.ts` phải chạy bằng Node, KHÔNG Bun.** Bun resolve `ws` về shim nội bộ của nó và `.ping()` vỡ (`undici.ping is not a function`) → socket rớt rồi reconnect **mỗi ~7 giây** vô hạn. Node dùng `ws@8` thật nên ổn định. Vì vậy relative import trong repo này để nguyên đuôi `.ts` (Node ESM bắt buộc; Bun vẫn chạy được) và không dùng `Bun.*` API. 3 job poll không đụng Socket Mode nên giữ bun.

Log: `pm2 logs <app>` (file ở `~/.pm2/logs/`). Registry: `jobs.json` (repo root).

## Stage 2 (ĐÃ BUILD — real-time)
`daemon.ts` — Socket Mode `com.avada.elon-daemon` (KeepAlive) trên Mac Mini:
- **app_mention** ở channel → Haiku phân luồng → xử lý NGAY, reply **trong thread gốc AS elon (xoxb)** (auto-join channel public; private/DM-group không join được → **phải invite @elon tay**, nếu không post fail → fallback báo #sam-daily-digest).
- **Reaction = trạng thái, luôn có ít nhất 1 cái.** 👀 gắn ngay khi nhận event và giữ tới lúc xong, rồi đổi thành kết quả cuối. Không bao giờ để message trần — message trần nghĩa là daemon chết thật.

| Reaction | Nghĩa |
|---|---|
| 👀 | đang xử lý (nhận event → route → execute) |
| ✅ | ACTION_NOW/QUESTION đã chạy xong, kết quả ở thread |
| 📌 | FOLLOW_UP/REMIND_ME đang track, có deadline |
| ❓ | đang chờ Sam cho deadline / không phân loại được |
| 🙈 | Haiku xếp IGNORE (tán gẫu, không có việc) |
- **message DM Sam** → trợ lý hội thoại Opus (thay daemon `30-projects/elon-bot` cũ đã retire).
- FOLLOW_UP/REMIND_ME → `appendInbox()`; poll `heartbeat` drain vào tasks.json rồi lo nhắc mốc + deadline.
- Poll 30' = scheduler nhắc + **lưới an toàn** cho mention ở channel daemon không nhận event (bot chưa là member). Mention lần đầu ở channel lạ do poll bắt (báo ở #sam-daily-digest); sau khi bot join thì realtime.

Retire elon-bot cũ: `launchctl bootout` + `com.avada.elon-bot.plist.disabled`.
