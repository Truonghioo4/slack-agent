# Signal Bus — thiết kế chuyển cron → event-driven

Ngày chốt: 2026-08-13 · Chủ: Sam · Bối cảnh: [[ai-adaption-level-4]], `04-audits/agent-usage/session_ai-adoption-level.md`

## Mục tiêu

Step 3 (Supervised autonomy) yêu cầu "Claude tự kick off Claude". Hiện 9 job đều chạy theo
lịch cứng — tức máy hỏi "đến giờ chưa?" thay vì "có gì đổi không?". Signal bus đảo lại chiều đó.

**Không convert tất cả.** Digest theo bản chất là việc theo lịch; ép nó thành event là sai hình dạng.

| Job | Quyết định | Ghi chú |
|---|---|---|
| `sa-cleanup` | 🗑️ Xoá | one-shot quá target 2026-07-03 hơn 6 tuần |
| `workshop-day2-report` | 🗑️ Xoá | workshop đã xong |
| `s200-health` | 🔄 Convert | poll 08:00 → watch ngưỡng, chỉ bắn khi ĐỔI trạng thái OK↔WARN↔CRIT |
| `elon-heartbeat` | 🔄 Convert | quét mỗi 30' → scheduler theo deadline thật của từng task |
| `weekly-maintenance` | ⚡ Hybrid | trigger khi inbox vượt ngưỡng, HOẶC Thứ 6 — cái nào tới trước |
| `slack-digest`, `elon-digest`, `elon-checklist` | ✅ Giữ | digest vốn theo lịch |
| `elon-daemon` | ✅ Giữ | đã event-driven — làm nền cho bus |

## Kiến trúc — mở rộng `elon-daemon`, không dựng service mới

`daemon.ts` đã có đúng khung: event vào → `routeMention()` Haiku phân luồng → `executeMention()`
spawn Sonnet/Opus → reply. Chỉ cần tổng quát hoá tầng đầu vào.

```
tools/slack-elon-bot/
  daemon.ts              ← giữ nguyên, thêm 1 dòng khởi động bus
  lib/signals/
    bus.ts               ← normalize → Signal → rules → action
    rules.ts             ← ngưỡng, debounce, dedupe, budget
    sources/
      webhook.ts         ← HTTP :8787 — Grafana, Crisp, GitLab CI, Jira
      nexus.ts           ← poller 15' (nexus không có webhook)
      shopify-rank.ts    ← poller từ signal.avada.net / appstoretracking.avada.net
      slack.ts           ← tái dùng Socket Mode sẵn có
  config/signals.jsonc   ← Sam sửa tay: keyword nóng, ngưỡng, quiet hours (hot-reload)
  data/signals.db        ← SQLite: last-seen, dedupe key, rate limit
```

Lý do gộp: daemon đã có `runClaude()`, `botPost()`, log, pm2 + launchd watchdog 180s, và đã chạy
liên tục nhiều tuần. Dựng service thứ hai là nhân đôi chỗ hỏng.

## Schema

```ts
type Tier = "notify" | "summarize" | "act";

interface Signal {
  source: "nexus" | "slack" | "shopify-rank" | "grafana" | "crisp" | "gitlab";
  kind: string;          // "deal.stalled" | "rank.dropped" | "dm.unanswered"
  entity: string;        // deal id / app slug+keyword / channel+ts
  value: number | string;
  prev: number | string | null;
  delta: number | null;
  ts: number;
  key: string;           // sha1(source:entity:kind:bucket) — idempotency
}
```

## 4 quy tắc bắt buộc (không có thì đốt token)

1. **Ngưỡng + debounce** — mỗi signal khai báo `minDelta` và `cooldown`. Không có thì một deal bị
   sửa 20 lần trong 1 giờ sẽ gọi agent 20 lần.
2. **Phân tầng phản ứng** — `notify` (0 token) → `summarize` (Haiku) → `act` (Sonnet/Opus). Mặc
   định tầng thấp nhất; chỉ leo thang khi rule cho phép. Phần lớn signal chỉ cần một dòng Slack.
3. **Trần token/ngày cho từng source** — vượt thì degrade xuống `notify` và báo, không im lặng.
4. **Idempotency key** — `sha1(source:entity:kind:bucket)` lưu SQLite. Webhook retry là chuyện
   thường; không có key thì mỗi retry là một agent run.

## Nguồn 1 — Slack (xoxp Socket Mode, real-time)

### 1a. DM cho Sam chưa trả lời > 4h (giờ hành chính)

⚠️ **Slack deep link KHÔNG prefill được ô soạn tin.** Đã kiểm tra `docs.slack.dev/interactivity/deep-linking`:
chỉ có `slack://channel?team=&id=` và permalink qua `chat.getPermalink`, không có tham số nào đổ
sẵn text vào composer. Nên ý "click vào nhắc → tới thread → Enter" không làm được đúng nghĩa đen.

**Cách thay thế, ít thao tác hơn ý ban đầu** — thẻ nhắc kèm nút bấm:

```
📬 Linh (DM) — chờ 4h12m
"Anh duyệt giúp em budget Q3 nhé"
Draft: "Ok em, anh xem trong hôm nay rồi rep lại nhé."
[Gửi ngay]  [Sửa rồi gửi]  [Bỏ qua]  [Nhắc lại 2h]
```

- **Gửi ngay** → `chat.postMessage` bằng **xoxp của Sam** (`as_user: true`) vào đúng thread gốc → 1 click, không gõ lại.
- **Sửa rồi gửi** → `views.open` modal có `plain_text_input.initial_value` = draft (modal **prefill được**,
  khác composer) → Sam sửa → submit → gửi as Sam.
- Draft **không bao giờ post vào DM gốc** trước khi Sam duyệt — nếu post thẳng thì người kia đọc được bản nháp.
- Socket Mode đang mở sẵn nên nhận được `block_actions` / `view_submission`, không cần Request URL public.

### 1b. Keyword nóng — Sam tự refine

File `config/signals.jsonc`, hot-reload không cần restart:

```jsonc
{
  "hotKeywords": {
    "critical": ["prod down", "sập", "mất dữ liệu", "khách huỷ", "refund hàng loạt"],
    "high":     ["blocker", "kẹt", "chậm deadline", "app bị reject"],
    "watch":    ["đối thủ", "review 1 sao", "churn"]
  },
  "quietHours": { "from": "22:00", "to": "07:00", "tz": "Asia/Ho_Chi_Minh" },
  "cooldownMin": { "critical": 0, "high": 30, "watch": 240 }
}
```

Khớp keyword → Haiku xác minh có thật là sự cố không (tránh bắt nhầm khi ai đó chỉ *nhắc đến* từ đó)
→ `critical` bỏ qua quiet hours, `watch` gom vào digest.

### 1c. Mention Sam trong channel

- Triage ngay: tự trả lời được thì trả lời trong thread.
- **Sau mỗi 4h** gom lại đăng `#sam-daily-digest` (`C09JVHX2UBZ`), 2 mục:
  - ✅ **Đã trả lời** — 1 dòng/mục + permalink
  - ⏳ **Chưa trả lời được** — kèm draft + bộ nút y hệt mục 1a

## Nguồn 2 — nexus.avada.net

- Base `https://nexus.avada.net/api/v1`, header **`X-API-Key`** (không phải `Authorization: Bearer`).
- ⚠️ Token trong `ag_keys › nexus_avada_net_sales_data.token` đang trả `401` → mint lại tại
  https://nexus.avada.net/settings/api-keys với 3 scope `sale:deals:read|pipeline:read|reports:read`.
- Không thấy webhook → poll 15 phút.
- **Sale pipeline**: deal đứng yên > 7 ngày · pipeline value tụt > 15% WoW · deal Lost · deal Won lớn.
- **AARRR theo app, gom theo BU**: xem `signal-triggers-nexus.md` (thiết kế riêng).

## Nguồn 3 — Shopify App Store ranking

Sam sẽ dựng tại **signal.avada.net / appstoretracking.avada.net**. Bus chỉ poll kết quả.
Trigger: đổi ≥ 3 bậc trên keyword đang track · rơi khỏi trang 1 (rank > 10) · đối thủ vượt mặt.

## Định tuyến — chốt 2026-08-13

**Một channel duy nhất: `#sam-signal` (`C0BQRF8EPLY`, private, elon bot đã là member).**
Không tạo 5 channel `#signal-<bu>` — với ~20 signal/tuần thì 5 channel sẽ có channel chết.
Signal ghi rõ BU trong nội dung; Tier A thì mention thêm PM tương ứng.

| BU | PM nhận mention | Slack UID |
|---|---|---|
| Falcon | Sam (PM) + linhnq (shadow PM) | `US59J9CRM` + `U072306RQ7L` |
| Solar | SonNV/Mike · TL hoangnd | `sonnv@avadagroup.com` · `hoangnd@avada.io` |
| Starlink | CTO anhnt (không có PM riêng) | `U011EFCAPQ8` |
| Tesla (Chatty) | Quách Thanh Tùng — `tungqt@avada.io` | `U01NJA7R38C` |
| X-Team (AOV) | Hà Quang Huy — `huyhq@avada.io` | `U073LBLKHTN` |

Post bằng **bot_token** (đây là notification system nên phải nhận diện rõ là Elon Bot, không phải Sam).
`#sam-daily-digest` (`C09JVHX2UBZ`) giữ nguyên vai trò cũ: digest follow-up @elon, không trộn signal vào.

## Dead-man switch (bắt buộc)

Phát hiện 2026-08-13: Mac Mini **offline 7 tiếng**, kéo theo `s200-health`, `slack-digest`,
`elon-daemon`, `elon-heartbeat`, `elon-digest`, `elon-checklist` chết im — **không cảnh báo nào bắn
ra, vì chính thứ để cảnh báo cũng nằm trên máy đó**.

Signal bus PHẢI có heartbeat ghi ra nơi khác (VM trên S200 hoặc Cloudflare Worker); quá 15 phút
không thấy nhịp thì báo Sam qua kênh độc lập. Không có cái này thì event-driven còn tệ hơn cron:
cron chạy trượt thì thiếu file output để nhận ra, còn bus chết thì im lặng tuyệt đối.

## Lộ trình

| Phase | Nội dung | Trạng thái |
|---|---|---|
| 0 | Xoá 2 job chết, verify host | ✅ xong (còn 2 plist trên Mini, chờ máy online) |
| 1 | `bus` + `rules` + store + webhook receiver + dead-man switch + Grafana | ✅ **code xong, 73 test xanh** — chưa deploy |
| 2 | Convert `s200-health` + `elon-heartbeat`; nút Gửi/Sửa cho DM quá hạn | chưa |
| 3 | Poller nexus (sale + AARRR) + Crisp webhook | chờ token nexus |
| 4 | Poller Shopify ranking (sau khi signal.avada.net có API) + hybrid `weekly-maintenance` | chờ Sam dựng tracker |

### Phase 1 — đã có gì

```
lib/signals/types.ts      Signal, Rule, Emission, Outcome
lib/signals/config.ts     signals.jsonc + hot-reload theo mtime, quiet hours theo tz
lib/signals/store.ts      state JSON atomic + emitted/deferred JSONL + prune
lib/signals/rules.ts      evaluate() 8 bước + revertEmission()
lib/signals/format.ts     Block Kit, cắt theo giới hạn 3000 ký tự của Slack
lib/signals/bus.ts        emit() — điểm vào duy nhất
lib/signals/catalog.ts    4 rule khởi đầu (grafana firing/resolved, meta budget/deadman)
lib/signals/sources/grafana.ts   parse webhook Grafana Unified Alerting
lib/signals/server.ts     HTTP 127.0.0.1:8787, token auth, giới hạn body 2 lớp
lib/signals/heartbeat.ts  nhịp cho dead-man switch
scripts/signal-deadman.ts checker chạy Ở MÁY KHÁC
daemon.ts                 +14 dòng khởi động bus (fail-open, không kéo sập Socket Mode)
```

### Còn phải làm để chạy thật (deployment)

1. **Mac Mini online lại** — toàn bộ bus ký sinh vào `elon-daemon` ở đó.
2. **Sinh `SIGNALS_WEBHOOK_TOKEN`** → lưu `ag_keys.json`, thêm vào block `env` của `ecosystem.config.cjs`.
   Chưa có token thì server vẫn lên nhưng **từ chối mọi webhook** (fail-closed, cố ý).
3. ⚠️ **Grafana không gọi tới `127.0.0.1:8787` được.** Grafana chạy trên `grafana.avada.net`, bus
   nằm trên loopback của Mac Mini ở nhà. Cần chọn một trong hai:
   - **cloudflared tunnel** cho riêng path `/webhook/*` (Sam đã có cloudflared ở nhiều nơi), hoặc
   - **tách bus sang VM trên S200** và cho nó nói chuyện với daemon qua Slack thay vì in-process.
   Đây là quyết định kiến trúc, chưa chốt.
4. **Dead-man switch chạy ở đâu** — `scripts/signal-deadman.ts` phải chạy trên S200 (không phải Mac
   Mini), nên cũng vướng đúng bài toán reachability ở mục 3.
5. **Contact point trong Grafana** → trỏ về URL đã chọn, header `X-Signal-Token`.
