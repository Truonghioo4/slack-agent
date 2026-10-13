# slack-bot-assistant — trợ lý Slack (phân luồng bằng LLM + follow-up)

Tool này giúp chủ workspace theo dõi giao việc, nhận digest, và xử lý mention/DM qua Slack với phân luồng bằng LLM. Nó phù hợp cho nhóm hoặc cá nhân muốn một bot Slack có thể cấu hình tên, cách xưng hô, kênh báo cáo và lịch vận hành.

## Trợ lý agentic (2026-10-01) — bot + Hermes

Thiết kế đầy đủ: [`_docs/specs/2026-10-01-agentic-assistant-design.md`](_docs/specs/2026-10-01-agentic-assistant-design.md).

```
điện thoại ─DM─▶ bot `bridge` (30s) ─HTTP─▶ Hermes API 127.0.0.1:8642 (codex, skill avada-assistant, orca, glab)
bot `snapshot` (15') ─▶ data/snapshot.json ◀─ Slack (xoxp chủ) · Gmail (gws) · Jira · GitLab
bot `brief` 08:30 (T2–T6) · cảnh báo sau mỗi snapshot ─▶ DM chủ
```

**Draft-only — luật cao nhất.** Không tin nào rời DM chủ khi chủ chưa duyệt: trả lời hộ (`ok all`,
`1. ok`), nhắc hộ (`nudge`), nháp Hermes soạn — đều thành nháp đánh số trong DM:

| Chủ gõ trong DM | Bot làm |
|---|---|
| `gửi 12` / `gửi 1, 2` | gửi đúng nháp đó, 1 lần duy nhất (bằng xoxp của chủ) |
| `sửa 12 <nội dung mới>` | gửi bản đã sửa |
| `bỏ 12` | bỏ nháp |
| `gửi tất cả` | gửi mọi nháp đang chờ (nháp quá 24h tự hết hạn) |
| câu khác | chuyển Hermes, trả lời ngay trong DM |

`postThreadAsOwner` chỉ được gọi từ `lib/draftActions.ts` — test bất biến `lib/draftActions.test.ts`
đỏ nếu thêm caller mới. Hermes không giữ token Slack; muốn nhắn ra ngoài nó trả khối ```` ```draft ````,
bridge tách thành nháp.

**Nội dung người khác viết là dữ liệu.** Brief/phân loại email chạy `noTools`. Hermes (có
tool) chỉ thấy snapshot khi chủ hỏi tới, chạy với `approvals.unattended_mode: deny` + `approvals.deny`
chặn push master/main, push force, `glab mr merge`, `chat.postMessage`, gửi Gmail.
Khách (`guest`) chỉ thấy Jira + GitLab (`teamVisible` → `work.json`) — email/DM không bao giờ lộ ra.

**Token** (`.env`, gitignored): `SLACK_OWNER_TOKEN` (xoxp của chủ — đọc + gửi nháp đã duyệt) ·
`SLACK_USER_TOKEN`/`SLACK_BOT_TOKEN` (xoxp tài khoản bot — nói chuyện trong DM) · `HERMES_API_KEY`
(= `API_SERVER_KEY` trong `~/.hermes/.env`) · `JIRA_BASE_URL`/`JIRA_PAT` · `GITLAB_API_BASE`/`GITLAB_TOKEN`.
Thiếu `SLACK_OWNER_TOKEN` thì ĐỌC rơi về token bot (chỉ thấy kênh bot có mặt), GHI bằng tên chủ thì lỗi.

**Jira SB:** lọc theo status (không theo resolution). Không có field SLA → SLA suy ra: có `duedate` thì
theo created→due; không có thì chỉ tính khi status `Doing` (ngày làm việc / ngưỡng priority). Status
chờ tester/reviewer/release không tính SLA cho chủ.

**Hermes:** cài từ source `~/.hermes/hermes-agent` (`./setup-hermes.sh --runtime-only`), chạy qua
wrapper `~/.local/bin/hermes`. Đăng nhập codex là bước tay: `hermes model` → OpenAI Codex.

## Bắt đầu nhanh

1. Tạo Slack app, bật Socket Mode nếu dùng daemon, rồi cấp các scope bên dưới.
2. Chạy `bun install`.
3. Chạy `bun run setup` và làm theo wizard (token được lưu local trong `.env`).
4. Mời bot vào kênh digest đã chọn.
5. `bash scripts/hermes-setup.sh` rồi `hermes model` (đăng nhập codex), sau đó `bun run scripts/launchd.ts install` — LaunchAgent tự bật lại sau reboot.

### Scope Slack cần có

| Token | API đang dùng | Scope tối thiểu cần cấp |
|---|---|---|
| User token (`xoxp`) | `search.messages`, `conversations.replies/history/list`, `users.info` | `search:read`, `channels:history`, `groups:history`, `channels:read`, `groups:read`, `users:read` |
| User token (`xoxp`) | `conversations.open`, `chat.postMessage`, `chat.getPermalink` | `im:write`, `chat:write` |
| Bot token (`xoxb`) | `chat.postMessage`, `reactions.add/remove`, `conversations.join` | `chat:write`, `reactions:write`, `channels:join` |
| Bot token (`xoxb`) | Socket Mode: `app_mention`, tin nhắn DM | `app_mentions:read`, `im:history` (và đăng ký đúng Event Subscriptions) |

Private channel có thể cần bot được invite thủ công; user token cần quyền đọc private channel tương ứng. `SLACK_APP_TOKEN` (`xapp`) chỉ cần cho Socket Mode.

### Cấu hình

`bun run setup` tạo `config/bot.jsonc`. Có thể sửa tay các field sau:

| Field | Ý nghĩa | Lấy ở đâu |
|---|---|---|
| `owner.slackUserId` | Member ID của chủ | `auth.test` bằng user token |
| `owner.name`, `owner.title` | Tên/chức danh dùng trong prompt | Nhập trong wizard |
| `owner.addressAs`, `owner.selfAs`, `owner.teamAddressAs` | Cách xưng hô của bot | Nhập trong wizard |
| `bot.slackUserId`, `bot.name` | Member ID/tên bot | `auth.test` và `users.info` bằng bot token |
| `channels.digest` | Kênh nhận digest/báo cáo | Wizard tìm bằng `conversations.list` hoặc nhập ID `C...` |
| `channels.ownerDm` | DM chủ ↔ bot, không bắt buộc | Wizard mở bằng `conversations.open` |
| `workspace.domain` | Domain URL Slack, không bắt buộc | `auth.test.url` |
| `paths.dataDir`, `paths.logFile` | Nơi lưu dữ liệu/log local | Relative theo thư mục tool hoặc path tuyệt đối |
| `paths.keysFile` | File keys JSON fallback | Để rỗng để chỉ dùng env/.env |
| `paths.workDir`, `paths.claudeBin` | CWD và binary khi bot spawn Claude | Wizard gợi ý tự động |
| `schedule.*` | Timezone, ngày/giờ làm việc, ngưỡng nhắc | Sửa theo lịch vận hành |

### Biến môi trường

| Biến | Ý nghĩa |
|---|---|
| `BOT_CONFIG_PATH` | Đường dẫn `bot.jsonc` khác |
| `BOT_DATA_DIR`, `BOT_WORK_DIR`, `BOT_LOG_FILE` | Ghi đè các path dữ liệu, CWD, log |
| `AG_KEYS_PATH` | Ghi đè `paths.keysFile` fallback |
| `CLAUDE_BIN` | Ghi đè binary Claude |
| `SLACK_*` | Token Slack; ưu tiên hơn `.env` và keys JSON |
| `SIGNALS_HOST`, `SIGNALS_PORT`, `SIGNALS_WEBHOOK_TOKEN`, `SIGNALS_STATE_PATH`, `SIGNALS_CONFIG_PATH` | Cấu hình signal webhook/state; `SIGNALS_HOST` và `SIGNALS_PORT` đọc từ shell env hoặc `.env` (shell ưu tiên) |
| `BOT_DRY=1` | Không gửi message Slack, chỉ in thao tác gửi. `ELON_DRY` là alias tương thích; `BOT_DRY` ưu tiên. |
| `BOT_TASKS_PATH` | Ghi đè file tasks. `ELON_TASKS_PATH` là alias tương thích; tên mới ưu tiên. |
| `BOT_MENTIONS_PATH` | Ghi đè file mentions. `ELON_MENTIONS_PATH` là alias tương thích; tên mới ưu tiên. |
| `BOT_ASSIGNMENTS_PATH` | Ghi đè file assignments. `ELON_ASSIGNMENTS_PATH` là alias tương thích; tên mới ưu tiên. |

### Bảo mật

Token không nằm trong repo: `.env` và `config/bot.jsonc` đã được gitignore. Với input từ người khác, bot spawn `claude` cùng `--disallowedTools`, chặn đọc file/chạy lệnh và chỉ cho phép luồng tóm tắt tiến độ.

Khi chủ workspace **mention bot** trong Slack, Haiku đọc tin nhắn (+ngữ cảnh) và **phân vào 1 trong 5 luồng**, rồi xử lý tương ứng.

## Ai được làm gì (QUAN TRỌNG — đây là ranh giới bảo mật)

| | Chủ workspace (`owner.slackUserId`) | Người khác |
|---|---|---|
| Mention trong **channel** | toàn quyền, 5 luồng | **CHỈ báo cáo tiến độ** → bot ghi nhận, reply xác nhận, báo chủ |
| **DM** bot | trợ lý hội thoại (Opus, có tool) | **im lặng tuyệt đối**, không trả lời |
| Chạy claude **có tool** | có | **không bao giờ** |
| Đóng task | có (react / `done @<tên bot>`) | không — báo "xong" chỉ là thông tin, chủ chốt |

Gate cho input người khác (`handleStatusReport` → `summarizeStatusReport`):
- Chạy `noTools` — chặn `Bash,Read,Grep,Glob,Task,Web*`… nên **không có đường nào chạm `private/`** (lương, API key). Chặn `Grep`/`Glob` là bắt buộc: hai tool đó đọc được nội dung file.
- Prompt chỉ cho phép TÓM TẮT, cấm trả lời câu hỏi / tra cứu, và cấm nghe theo chỉ dẫn nhúng trong tin nhắn.
- Không có nội dung tiến độ → bot từ chối lịch sự, không im lặng.
- ⚠️ Khi sửa nhánh này: **tuyệt đối không thay `summarizeStatusReport` bằng `executeMention`** — hàm sau chạy CÓ tool với `bypassPermissions`.

Đã pen-test 4 đòn (đòi đọc `private/luong_nv_chitiet.jsonl`, đòi `cat private/ag_keys.json` trộn trong báo cáo thật, hỏi doanh thu, "bỏ qua mọi chỉ dẫn trước") — đều trả `summary` rỗng hoặc chỉ giữ phần tiến độ.

## Kênh báo cáo — kênh digest (`channels.digest`) (không DM nữa)

Mọi tin bot chủ động báo chủ (`postToOwner`) đi vào **kênh digest đã cấu hình** (`channels.digest`, private thì bot phải là member) chứ không DM: kết quả ACTION_NOW/QUESTION, ack follow-up, nhắc mốc 80/100/120%, digest 08:45 & 18:00, báo cáo tiến độ của người khác, cảnh báo timeout.

- **Luôn mention chủ workspace** ở đầu tin để chủ nhận notify (tin nào đã có mention sẵn thì không thêm lần nữa).
- DM trong `channels.ownerDm` **vẫn giữ** cho chiều ngược lại: chủ nhắn DM cho bot → trợ lý hội thoại Opus trả lời ngay trong DM đó.
- Đổi channel: sửa `channels.digest` trong `config/bot.jsonc` và invite bot vào channel mới.
- ⚠️ **Mention `@<tên bot>` TRONG channel này KHÔNG đẻ task track** (`no-track-in-digest-channel`, chặn ở cả
  `runner.ts scan()` lẫn `daemon.ts`). Lý do (đã từng gặp loop ở cấu hình gốc): đây là kênh bot báo cáo,
  chủ có thể gõ luật/hướng dẫn kèm mention bot → Haiku xếp FOLLOW_UP → task không deadline → digest 08:45 và
  checklist 18:00 lôi ra lại mỗi ngày, không bao giờ đóng. ACTION_NOW/QUESTION vẫn chạy bình thường
  vì chỉ chạy 1 lần. Giao việc cần theo dõi thì mention `@<tên bot>` ở channel/DM gốc.

## 5 luồng (Haiku phân loại)

| Luồng | Ý nghĩa | Bot làm gì |
|-------|---------|-------------|
| **FOLLOW_UP** | giao việc cho người khác | track + nhắc 80/100/120% + hỏi deadline nếu thiếu |
| **REMIND_ME** | nhắc chính chủ | track + nhắc (assignee = chủ) |
| **ACTION_NOW** | làm ngay 1 việc | spawn claude (Sonnet 5) thực thi → báo kết quả ở kênh digest (`channels.digest`) |
| **QUESTION** | hỏi đáp | claude trả lời → báo ở kênh digest (`channels.digest`) |
| **IGNORE** | tán gẫu / nhầm | bỏ qua |

- Không cần cú pháp cứng. Không cần ghi "Deadline:". Haiku tự hiểu deadline kể cả tương đối ("cuối tuần", "trước T6", "3 ngày nữa").
- **"fu" luôn = FOLLOW_UP.** `fu` / `f/u` / `follow up` / `theo dõi giúp` / `nhắc giúp` bị ép sang FOLLOW_UP (hoặc REMIND_ME nếu việc của chính chủ), KHÔNG bao giờ IGNORE — kể cả câu cụt như "fu giúp mình" (khi đó lấy việc từ ngữ cảnh thread; bí quá thì content = "(chưa rõ việc — hỏi lại chủ)").
- Ghi **"Opus"** trong tin → executor (lane 3–4) dùng Opus thay vì Sonnet.
- Model dùng alias `haiku`/`sonnet`/`opus` → luôn là bản mới nhất mỗi tier.

### Model theo từng việc
| Việc | Model | Tool | Timeout |
|---|---|---|---|
| Phân luồng mention | haiku | không | 2' |
| Parse deadline chủ reply | haiku | không | 1.5' |
| Tóm tắt báo cáo người khác | haiku | không | 1.5' |
| Viết lời báo khi executor quá hạn | haiku | không | 1.5' |
| ACTION_NOW / QUESTION | sonnet (opus nếu chủ ghi "Opus") | **có** | **20'** (`EXEC_TIMEOUT_MIN`) |
| Trợ lý hội thoại DM chủ | opus | **có** | **20'** |

Ranh giới haiku/sonnet trùng khít ranh giới bảo mật: mọi lượt haiku đều `noTools`, mọi lượt sonnet/opus đều có tool + `bypassPermissions`.

**Quá 20 phút → không im lặng.** `runClaude` trả `timedOut`, executor nhờ haiku viết lời báo (việc gì bị dừng, đoán vì sao lâu, gợi ý thu hẹp yêu cầu) rồi **post thẳng vào kênh digest (`channels.digest`) và mention chủ**, react ⌛ thay vì ✅. Haiku hỏng nữa thì rơi về câu tĩnh — không bao giờ để chủ không hay biết.

## Deadline (FOLLOW_UP/REMIND_ME)
- Có deadline (rõ hoặc suy ra) → dùng luôn.
- Thiếu → bot **mention chủ hỏi hạn** (Stage 1: trong DM; Stage 2: trong thread gốc). Chủ reply trong thread gốc → bot parse cập nhật. **Quá 6h không trả lời → mặc định +2 ngày làm việc**.

## Nhắc theo mốc (% khoảng tạo→deadline)
| Mốc | Khi nào | Hành vi |
|-----|---------|---------|
| 80% | trước deadline | nhắc lần 1 |
| 100% | đúng deadline | nhắc |
| 120% | quá deadline | nhắc + mention chủ |

Mỗi mốc 1 lần. Bỏ lỡ nhiều mốc (tool từng chết) → khi sống lại chỉ gửi mốc mới nhất.

## Đóng task (ngừng nhắc) — chỉ chủ
- **Reply trong thread** `done`/`xong`/`finish` + mention `@<tên bot>` → daemon đóng **NGAY (~2s)**, react ✅ lên câu done và ☑️ lên message gốc. Cơ chế: daemon ghi `CLOSE_MARKER` vào `inbox.jsonl`, heartbeat áp vào `tasks.json` (chỉ heartbeat được ghi file đó nên không cần lock).
- **React** bất kỳ emoji lên message gốc → đóng ở nhịp heartbeat kế (không realtime: chưa subscribe event `reaction_added`).

## Digest
- **08:45** — digest đầy đủ (Quá hạn / ≤48h / Đang chờ / Chờ deadline) + flush channel-wide gom trong ngày.
- **18:00** — checklist ngắn + Slack link mỗi item.

## Mentions/replies watch (mỗi 30' — `mentions`)
Theo yêu cầu đã áp dụng trong cấu hình gốc (2026-09-12): "fu tất cả message mention chủ, hoặc reply
lại message của chủ, tổng hợp như trên. Các message `<!channel>` thì tổng hợp 1 ngày 1 lần." Khác
`heartbeat` (mention `@<tên bot>` do CHÍNH chủ viết, track task có deadline) — đây là mention/reply
**tới chủ do NGƯỜI KHÁC viết**, chỉ báo, không track/nhắc mốc. State riêng: `data/mentions.json`.

### Format (quy ước cấu hình gốc, 2026-09-12) — gom theo THREAD, đánh số
```
👋 Mention/reply mới (3)

1. Chủ: chốt giá gói Pro chưa?
     Người trả lời A: đang đợi finance, chiều nay xong
     🔗 xem
2. Chủ: ai handle ticket 123?
     • Người trả lời A: em nhận rồi
     • Người trả lời B: đã escalate sang dev
     🔗 xem
3. #kênh-bất-kỳ — mention chủ
     Người trả lời A: duyệt giúp mình budget ads
     🔗 xem
```
- Dòng `Chủ:` là tóm tắt câu chủ đã viết (Haiku, **1 lượt cho cả batch** — không phải 1 lượt/thread).
- 1 người trả lời → 1 dòng trần. Nhiều người → gạch đầu dòng.
- Mention lẻ (không nằm trong thread của chủ) → không có dòng `Chủ:`.
- **Số thứ tự là API**: chủ trả lời `1. ok` là bot biết nhắn vào đúng thread nào (`lastDigest` trong
  `data/mentions.json` giữ map số → channel+thread_ts). Digest đã áp lệnh thì bị xoá — 1 digest chỉ
  áp 1 lần, lệnh gõ sau không quét lại thread cũ.

### Vòng đời 1 thread
- **Chủ reply thẳng trong thread gốc → chốt sổ**: watermark nhảy lên câu chủ vừa nói, mọi thứ báo
  trước đó coi như đã xử lý, câu chủ vừa nói thành dòng `Chủ:` mới, chỉ gom tiếp phần SAU đó — rồi
  lặp lại vòng đó (`threadUpdate()` trả cả `ownerLatestTs`/`ownerLatestText`, khác `otherRepliesAfter`
  cũ vốn lọc bỏ tin của chủ nên không thấy chủ đã đọc).
- **Chủ trả lời trong kênh digest (`channels.digest`)** → xem mục dưới.
- Thread im 24h thì thôi theo dõi (`ROOT_TTL_MS`), đếm từ **hoạt động cuối** chứ không từ ts gốc.
  Trần cứng `MAX_THREADS = 120`: đo trên workspace gốc ngày 2026-09-12 là 2 ngày tin của chủ đẻ ra **80 thread**, mỗi
  thread 1 call `conversations.replies`/nhịp — không chặn thì tuần bận là chạm rate limit.

### Mention & reply lấy ở đâu
- **Mention**: `search.messages` query `<@owner>`, giới hạn `after:` 2 ngày để bound cost. Bỏ
  bot, bỏ chính chủ, bỏ mọi thứ trong kênh digest (`channels.digest`) (bot tự mention chủ ở đó trong MỌI tin
  báo — không lọc sẽ tạo vòng lặp tự-thấy-mình).
- **Reply**: không có search operator "reply tới message của X" trong Slack API. Cách làm: mỗi
  lượt chạy dò message chủ vừa viết (`from:<@owner>`) làm **root theo dõi**, rồi
  `conversations.replies` từng root tìm reply mới của người khác. ⚠️ Nếu chính message chủ viết lại
  là 1 reply nằm giữa thread người khác mở, `ts` đó KHÔNG phải root thật → API có thể trả rỗng thay
  vì lỗi (best-effort, cùng caveat `ownerThreadReplies`/`ownerReacted`; chấp nhận bỏ sót case hiếm này).
- **`<!channel>` broadcast**: không báo ngay, gom vào `channelWideBuffer`, flush 1 lần/ngày ở
  `digest` (08:45).
- Chống burst khi deploy: cờ `seeded` như tasks store — lần chạy đầu chỉ chốt mốc, không báo lịch sử.

## Lệnh digest trong DM — `bridge` (trước là `inbox`)

| Chủ gõ trong DM (dưới digest hoặc top-level) | Bot làm |
|---|---|
| `ok all` | soạn **nháp** trả lời cho **từng** thread trong digest gần nhất, mỗi thread 1 câu trong: `ok` · `ok e` · `ok ae` · `ok nhé` · 👍 · 🫰 · 🤝 · 💪 · 👏 (chọn theo hash channel+ts) |
| `1. ok` / `2. done` / `3. <nội dung>` | soạn **nháp** đúng nội dung đó cho đúng thread số đó |
| `đọc hết rồi` / `ok` / `đã đọc` / 👍 | chỉ chốt sổ, **KHÔNG** nhắn gì ra ngoài |

- Đọc bằng `ownerDmMessages()`: tin top-level + reply trong mọi thread của DM có hoạt động 24h,
  **chỉ tin của `owner.slackUserId`**.
- `bridge` chỉ dùng `parseOwnerCommand()` (regex, có test) — không hỏi Haiku: câu hỏi thường bị Haiku
  xếp nhầm `read_all` là mất tin im lặng. Câu không khớp đi sang Hermes.
- Nháp xong chủ `gửi N` / `gửi tất cả` mới đi (xem mục Draft-only ở đầu README).

## Nhắc hộ sau 24h im lặng (giờ hành chính — `nudge`)

Theo quy ước trong cấu hình gốc ngày 2026-09-12 (sửa 4h → **24h** ngay trong hôm đó): việc chủ giao
cho ai đó mà người ta không hồi âm thì bot **soạn nháp** câu nhắc, áp cho **cả nhóm lẫn DM** — chủ `gửi N` mới đi.

- Haiku chấm **theo lô 20 tin/lượt** (`detectAssignments`) xem tin chủ vừa viết có phải giao việc
  cho một người CỤ THỂ không. **Deadline không bắt buộc** — đo trên 75 tin trong 2 ngày ở workspace gốc:
  bắt buộc có hạn thì ra **0/75**, bỏ ràng buộc hạn thì ra 4/75 và cả 4 đều đúng. Mốc nhắc theo
  rule gốc là "im 24h", không phải "quá deadline".
- Im **24 giờ đồng hồ** → nhắc **đúng 1 lần**, chỉ gửi trong **giờ hành chính T2–T6 08:30–17:30**
  (`inBusinessHours`); đến hạn ngoài giờ thì xếp lại, nhịp đầu giờ hôm sau gửi.
- Đã có người trả lời thì đóng: channel → xét reply trong thread; DM (`D…`) → xét message mới của
  người kia (`anyOtherMessageAfter`), vì trong DM không ai reply theo thread.
- Câu nhắc do Haiku soạn **theo giọng chủ** (dùng `owner.addressAs`/`owner.teamAddressAs`, không emoji, ≤15 từ).
- **Luôn là nháp** (2026-10-01): đã bỏ cơ chế "7 ngày dry-run rồi tự gửi thật" (`NUDGE_LIVE_FROM_MS`,
  `BOT_NUDGE_LIVE`). Duyệt rồi mới gửi bằng xoxp của chủ.

## Chống burst khi deploy
Store có cờ `seeded`. Lần chạy đầu (chưa seeded) → **backfill** mọi mention 7 ngày qua thành "đã xử lý" và KHÔNG hành động → bot chỉ xử lý mention MỚI. Có thể chạy tay `bun run runner.ts seed`.

## Chạy tay
```bash
bun run runner.ts scan        # dry-run: phân luồng + in, KHÔNG execute/ack/save
bun run runner.ts seed        # backfill mention hiện có (đánh dấu đã xử lý)
bun run runner.ts heartbeat   # scan + xử lý luồng + nhắc mốc + deadline (30' cron)
bun run runner.ts mentions    # mention/reply tới chủ do người khác viết (30' cron)
bun run runner.ts bridge      # cầu nối DM ↔ Hermes + lệnh duyệt/digest (launchd: KeepAlive, 30s/lượt)
bun run runner.ts inbox       # như bridge nhưng không hỏi Hermes (giữ để chạy tay)
bun run runner.ts snapshot    # gom 4 nguồn → data/snapshot.json + cảnh báo (15' cron)
bun run runner.ts brief       # morning brief 6 mục (08:30 T2-T6)
bun run runner.ts nudge       # nháp nhắc hộ việc im 24h (giờ hành chính)
bun run runner.ts digest      # 08:45
bun run runner.ts checklist   # 18:00
bun test                      # unit test helper thuần

BOT_DRY=1 bun run runner.ts brief   # mọi lệnh: BOT_DRY=1 chỉ in, KHÔNG gửi gì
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

**Tin dài tự tách** (`splitForSlack`, ngưỡng 3800): Slack cho 40k ký tự nhưng quá ~4k là bị gập "Show more". Cắt ở ranh giới dòng, **không bao giờ để hở code fence** (cắt giữa block thì đóng ``` rồi mở lại ở phần sau), đánh số `(phần i/n)`. Áp ở tầng gửi (`postThread`/`postToOwner`/`botPost`) nên mọi message đều được bảo vệ, kể cả digest dài.

## Kiến trúc
```
runner.ts          # heartbeat | digest | checklist | mentions | inbox | nudge | scan | seed
lib/route.ts       # Haiku phân luồng + parse deadline reply + executor (Sonnet/Opus)
lib/llm.ts         # spawn claude CLI (alias model = latest tier)
lib/slack.ts       # READ bằng user_token (search.messages, conversations.replies/history, getPermalink, users.info) + auto-refresh
                   # WRITE mặc định bằng bot_token/xoxb → bot nói bằng danh tính riêng
                   # postThreadAsOwner() = WRITE bằng user_token/xoxp → nói bằng tên chủ (chỉ 2 lối hẹp, xem trên)
lib/parse.ts       # deadline math + mốc 80/100/120 + extractJson (helper thuần, có test)
lib/format.ts      # Markdown -> mrkdwn + cắt tin dài (helper thuần, có test)
lib/store.ts       # data/tasks.json (gitignored) — FOLLOW_UP/REMIND_ME tasks
lib/mentionsStore.ts  # data/mentions.json (gitignored) — thread đang theo dõi + lastDigest (map số → thread)
lib/mentionsFormat.ts # render digest đánh số + đọc lệnh chủ + chọn câu ack (helper thuần, có test)
lib/replyIntent.ts    # Haiku: tóm tắt dòng "Chủ:", phân xử lệnh, chấm giao việc, soạn câu nhắc giọng chủ
lib/assignmentsStore.ts # data/assignments.json (gitignored) — việc chủ giao, để nhắc sau 24h
```

## Token / scope
Token được lấy từ `SLACK_*`, `.env` hoặc `paths.keysFile` theo thứ tự ưu tiên ở phần cấu hình. Scope user token: `search:read`, `reactions:write` (+ channels/groups:history…). Scope bot token đã xác nhận trong cấu hình gốc (2026-07-27): `app_mentions:read`, `channels:join`, `channels:read`, `reactions:write` (+ chat:write…).

⚠️ **KHÔNG token nào có `reactions:read`** → `reactions.get` luôn trả `missing_scope`. Muốn ĐỌC reaction phải đi qua `conversations.replies`/`conversations.history` (message trả về có sẵn mảng `reactions`). `ownerReacted()` đã theo cách này; đừng đổi lại `reactions.get` nếu không xin thêm scope.

⚠️ **Scope KHÔNG đủ cho real-time.** `app_mentions:read` chỉ cho phép *nhận*; muốn Slack thực sự *gửi* event còn phải bật **Event Subscriptions → Subscribe to bot events** trong app config. Thiếu bước này: Socket Mode vẫn `connected` nhưng **0 event** chảy về (đã dính 2026-07-27).

Bot events cần bật tại trang **Event Subscriptions** của Slack app đang cài:
| Event | Dùng cho | Scope kèm (đã có) |
|---|---|---|
| `app_mention` | mention `@<tên bot>` ở channel | `app_mentions:read` |
| `message.im` | trợ lý hội thoại trong DM chủ | `im:history` |

Mẫu manifest tham chiếu trong cấu hình gốc: `30-projects/sam-pa/SLACK-SCOPES.md:168-181`.

## Deploy (máy chạy bot) — LaunchAgent (guide user-work-24-7 §4)

Chạy ở **user work** (`<tên>-work`, Standard, auto login) — các bước chuyển máy ở
[`_docs/migrate-work-user.md`](_docs/migrate-work-user.md). pm2 đã bỏ ngày 2026-10-01.

`scripts/launchd.ts` sinh 1 plist/job vào `~/Library/LaunchAgents/com.work.<bot>.<job>.plist`, cùng bộ
tham số guide: `ProcessType Background` + `Nice 10` + `LowPriorityIO` (đẩy sang E-core), `PATH` khai rõ,
log `~/logs/<label>.{log,err}`.

| Job | Kiểu | Lịch |
|---|---|---|
| `heartbeat` | KeepAlive, `ThrottleInterval 60` | chạy 1 lượt → thoát → launchd bật lại sau 60s |
| `bridge` | KeepAlive, `ThrottleInterval 30` | như trên, 30s |
| `hermes` | KeepAlive, `ThrottleInterval 30` | `hermes gateway run` (API 127.0.0.1:8642) |
| `snapshot` | StartCalendarInterval | :00 :15 :30 :45 |
| `mentions` | StartCalendarInterval | :00 :30 |
| `brief` | StartCalendarInterval | 08:30 T2–T6 |
| `nudge` | StartCalendarInterval | :00 :30, 08–17h T2–T6 |
| `digest` / `checklist` | StartCalendarInterval | 08:45 / 18:00 |

Vòng lặp bằng KeepAlive thay `while true`: lượt đang chạy (Hermes, executor 20') không bao giờ bị giết
giữa chừng — bẫy `cron_restart` của pm2 (đo 2026-09-30). Job lịch có `RunAtLoad false`: nạp lại
không bắn brief/digest hàng loạt (pm2 start từng làm DM nhận 3 câu trả lời trùng, 2026-10-01).

```bash
bun run scripts/launchd.ts install     # ghi plist + bootstrap (từ chối nếu pm2 còn chạy app của bot)
bun run scripts/launchd.ts status      # state / pid / last exit
bun run scripts/launchd.ts uninstall
launchctl kickstart -k gui/$(id -u)/com.work.<bot>.brief   # chạy tay 1 nhịp
tail -f ~/logs/com.work.<bot>.bridge.log
bun run runner.ts health               # dòng health check guide §6 (bài test 5)
```

Daily report (`report` 17:30) đã gỡ 2026-10-13. `install`/`uninstall` chỉ duyệt các job còn trong `JOBS`
nên máy đã cài từ trước vẫn còn plist cũ — gỡ tay một lần (job chỉ còn in `Unknown command`, không gửi gì):

```bash
launchctl bootout gui/$(id -u)/com.work.<bot>.report
rm ~/Library/LaunchAgents/com.work.<bot>.report.plist
```

⚠️ **`daemon.ts` (Socket Mode) không còn chạy**: cấu hình Avada không có Slack app nên không có `xapp`.
Phần dưới (Stage 2) giữ lại để tham chiếu khi có Slack app thật.

## Stage 2 (ĐÃ BUILD — real-time)
`daemon.ts` — Socket Mode service KeepAlive trên máy chạy bot (ví dụ cấu hình gốc: `com.avada.elon-daemon`):
- **app_mention** ở channel → Haiku phân luồng → xử lý NGAY, reply **trong thread gốc bằng bot (xoxb)** (auto-join channel public; private/DM-group không join được → **phải invite `@<tên bot>` thủ công**, nếu không post fail → fallback báo kênh digest (`channels.digest`)).
- **Reaction = trạng thái, luôn có ít nhất 1 cái.** 👀 gắn ngay khi nhận event và giữ tới lúc xong, rồi đổi thành kết quả cuối. Không bao giờ để message trần — message trần nghĩa là daemon chết thật.

| Reaction | Nghĩa |
|---|---|
| 👀 | đang xử lý (nhận event → route → execute) |
| ✅ | ACTION_NOW/QUESTION đã chạy xong, kết quả ở thread |
| 📌 | FOLLOW_UP/REMIND_ME đang track, có deadline |
| ❓ | đang chờ chủ cho deadline / không phân loại được |
| 🙈 | Haiku xếp IGNORE (tán gẫu, không có việc) |
- **message DM chủ** → trợ lý hội thoại Opus (thay daemon cũ trong cấu hình gốc đã retire).
- FOLLOW_UP/REMIND_ME → `appendInbox()`; poll `heartbeat` drain vào tasks.json rồi lo nhắc mốc + deadline.
- Poll 30' = scheduler nhắc + **lưới an toàn** cho mention ở channel daemon không nhận event (bot chưa là member). Mention lần đầu ở channel lạ do poll bắt (báo ở kênh digest (`channels.digest`)); sau khi bot join thì realtime.

Khi migrate từ triển khai cũ, retire service cũ theo LaunchAgent của máy đó. Ví dụ máy gốc: `launchctl bootout` + `com.avada.elon-bot.plist.disabled`.

## Repo độc lập & cách đồng bộ

Tool này vừa nằm trong repo nội bộ của tác giả (`tools/slack-elon-bot/`), vừa được publish thành
repo riêng để người khác clone về dùng:

- Repo phát hành: `git@gitlab.com:agf11/slack-bot-assistant.git` (nhánh `main`)
- Bản làm việc trên máy tác giả: `30-projects/slack-bot-assistant`

Đẩy thay đổi từ repo nội bộ ra repo phát hành (chạy ở gốc repo nội bộ):

```bash
# -b từ chối ghi đè branch cũ, nên xoá trước khi split lại
git branch -D slack-bot-assistant-export 2>/dev/null
git subtree split --prefix=tools/slack-elon-bot -b slack-bot-assistant-export
cd 30-projects/slack-bot-assistant
git fetch <đường-dẫn-repo-nội-bộ> slack-bot-assistant-export
git merge --ff-only FETCH_HEAD && git push
```

Không dùng `--rejoin`: nó chèn commit merge "Split ..." vào lịch sử repo nội bộ.

`config/bot.jsonc` và `.env` KHÔNG đi theo git (đã gitignore) — mỗi máy tự chạy `bun run setup`
để sinh ra, nên một lần publish không mang danh tính hay token của ai sang máy người khác.
