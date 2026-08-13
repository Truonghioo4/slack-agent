# Signal triggers — AARRR theo app / BU (nguồn: nexus.avada.net)

> Trạng thái: **thiết kế, chưa implement**. Token `nexus_avada_net_sales_data.token` đang trả 401 (`Invalid or missing Integration API key` ở `/sale/*`, `Unauthorized: missing bearer token` ở các path khác) → mọi giả định về shape dữ liệu đều nằm ở mục [Cần verify khi có token mới](#cần-verify-khi-có-token-mới).
>
> Phạm vi: **chỉ AARRR theo app, gom theo BU**. Phần sale pipeline (deal stall, pipeline value, Lost, Won lớn) Sam đã chốt riêng, không lặp lại ở đây.

---

## 1. Bối cảnh & nguyên tắc

Đang chuyển từ cron lịch cứng sang event-driven: agent chỉ được đánh thức khi **dữ liệu đổi đủ nhiều để đáng đổi hành vi**. Signal bus nằm trong service Slack sẵn có (`tools/slack-elon-bot/`), thêm 1 job poll `*/15 * * * *` vào `ecosystem.config.cjs` theo đúng pattern `job()` hiện tại (nexus không có webhook).

4 quy tắc chống đốt token, áp cho **mọi** trigger dưới đây:

1. **Ngưỡng + debounce** — mỗi rule khai báo `minDelta` (biến động tối thiểu, gồm cả sàn tuyệt đối) và `cooldown`.
2. **Phân tầng phản ứng** — `notify` (0 token, 1 dòng Slack) → `summarize` (Haiku) → `act` (Sonnet/Opus). Mặc định tầng thấp nhất; leo thang chỉ khi rule cho phép và điều kiện leo thang thoả.
3. **Trần token/ngày cho từng nguồn** — vượt thì tự hạ về `notify` và **báo ra**, không im lặng.
4. **Idempotency key** — `sha1(source:entity:kind:bucket)`, retry poll không bắn hai lần.

### Vì sao không dùng ngưỡng tĩnh

Install/activation/revenue của app Shopify có **mùa vụ tuần rất mạnh** (T7–CN tụt 25–40% so với T3–T5 là bình thường) cộng mùa vụ năm (BFCM, tháng 1). Một rule kiểu "giảm 10% là báo" sẽ bắn gần như mỗi thứ Bảy — sau 2 tuần Sam mute channel, và signal thật chết chung với nhiễu.

Chọn **robust z-score có khớp thứ trong tuần**:

```
baseline = median(cùng-thứ, 4 tuần gần nhất)   # vd thứ Hai so với 4 thứ Hai trước
MAD      = median(|x_i − baseline|)
z        = (x_today − baseline) / (1.4826 × MAD)
bắn khi  z ≤ −3   (hoặc ≥ +3 cho spike)
```

Vì sao **median/MAD** chứ không mean/σ: một ngày BFCM hay một ngày sập tracking sẽ kéo mean và thổi σ, làm rule tê liệt đúng lúc cần nhất. Median/MAD miễn nhiễm với ~50% outlier.

Vì sao **khớp thứ trong tuần**: khử nguyên mùa vụ tuần mà không cần mô hình. Đổi lại cần lịch sử ≥ 5 tuần cho mỗi app.

### App to vs app nhỏ — không chung một con số

z-score **vô nghĩa với đếm nhỏ**. App 8 install/ngày thì MAD thường = 1–2, chỉ cần rơi xuống 4 là z ≤ −3 → bắn mỗi tuần vài lần mà chẳng có gì xảy ra. Nên phân tier theo doanh thu YTD 2026 (nguồn: `40-team/master_plan_2026_*_pnl.json`) và **đổi cả phương pháp phát hiện, không chỉ đổi ngưỡng**:

| Tier | Ngưỡng doanh thu YTD | App | Phương pháp |
|---|---|---|---|
| **A** | ≥ $500k | `avada-seo-suite` $2.51M (Falcon) · `joy` product-led $2.05M (Starlink) · `chatty` $597k (Tesla) | robust z **hàng ngày** + event-level |
| **B** | $100k–500k | `pdf-invoice` $373k · `cookie-bar` $195k · `order-limits` $191k · `accessibility` $188k · `joy-subscription` $102k (Solar) · `aov-free-gift` $270k (X-Team) | robust z **hàng ngày**, sàn tuyệt đối cao hơn |
| **C** | $20k–100k | `ap-speed-optimizer` $99k · `seo-on-blog` ~$48k/năm (Falcon) · `cross-install` $75k · `survey` $43k · `shopvid` $35k · `air-reviews` $33k (Solar) · `aov-post-purchase` $64k · `aov-cart-drawer` $48k · `aov-bundle` $27k (X-Team) | **chỉ WoW** trên tổng 7 ngày, không có trigger ngày |
| **D** | < $20k hoặc chưa monetize | `appointment-booking` · `online-course` · `age-verification` · `fraud-filter` (Solar) · `aeo-llms-txt` · `avada-blog` · `avada-ai-content` · `vibe-section` · `blocko` (Falcon) + các app Solar chưa tách dòng doanh thu (Request a Quote, Order Editing, Return & Exchange, Shipping Labels, Order Tracking, Estimate Delivery Date, COD Form, Backup & Restore, Form, Translate, Order Management, Affiliate Marketing) | **không trigger** — chỉ digest tuần |

Ghi chú tier:
- PnL Falcon gộp `seo_suite` = $2.51M (nhiều khả năng gồm cả seo-on-blog + AEO). Khi nexus tách được theo app thì chấm lại tier — `seo-on-blog` đặt tạm C theo README Falcon (~$4k/tháng).
- `cross-install` là **dòng doanh thu**, không phải app; dùng làm metric Referral chứ không gán trigger acquisition.
- Các app Solar Tier D là gán **tạm** vì PnL không tách dòng; nexus trả số thật thì chấm lại.

### Người nhận

| BU | Kênh chính | Người | Nguồn |
|---|---|---|---|
| Falcon | `#signal-falcon` + DM Sam | Sam là PM Falcon; `linhnq` (U072306RQ7L) shadow PM | memory `falcon-pm-shadow-pm` |
| Solar | `#signal-solar` | PM SonNV/Mike `sonnv@avadagroup.com` · TL `hoangnd@avada.io` | `40-team/02-solar/README.md` |
| Starlink | `#signal-starlink` | Không có PM → CTO `anhnt@avada.io` (U011EFCAPQ8) | memory `starlink-reports-to-cto` |
| Tesla (Chatty) | `#signal-tesla` | **PM chưa xác định** → tạm CTO + Sam | cần verify |
| X-Team (AOV) | `#signal-xteam` | **PM chưa xác định** → tạm Sam | cần verify |

Quy ước: **Tier A** thì DM Sam song song với channel BU; Tier B/C chỉ vào channel BU. Sam không nhận signal của app Tier C trừ khi nó leo lên `act`.

---

## 2. Catalog trigger

16 trigger: 14 AARRR + 2 meta. `Δmin` = minDelta (cả tương đối lẫn sàn tuyệt đối — **phải thoả cả hai**).

### Acquisition

| # | Signal `kind` | Metric | Baseline / ngưỡng | Δmin | Cooldown | Tầng | Nhận | Làm gì tiếp |
|---|---|---|---|---|---|---|---|---|
| A1 | `acq.install_drop` | Net install/ngày (install − uninstall), Tier A+B | robust z ≤ −3 (median 4 tuần cùng thứ) | ≥ 20% **và** ≥ 15 install | 48h / app | `notify` → `summarize` nếu 2 ngày liên tiếp | Channel BU (+DM Sam nếu Tier A) | PM mở Shopify Partner listing: ranking từ khoá, ads spend, review mới ≤2★. Nếu là Tier A + 2 ngày liên tiếp thì Haiku ghép sẵn release note 7 ngày để loại trừ regression. |
| A2 | `acq.install_spike` | Net install/ngày, Tier A+B | robust z ≥ +3 | ≥ 50% **và** ≥ 30 install | 72h / app | `notify` (không bao giờ leo) | Channel BU | Xác nhận nguồn: promo, ads, hay **install rác/bot**. Spike vui thì kệ; spike không giải thích được là dấu hiệu fraud install ăn vào chi phí server. |
| A3 | `acq.wow_decline` | Tổng net install 7 ngày, **chỉ Tier C** | 7 ngày vs 7 ngày liền trước | ≥ 30% **và** ≥ 10 install | 7 ngày / app | `notify` | Channel BU | PM đưa vào agenda tuần. Không ai bị đánh thức giữa tuần vì app Tier C. |

### Activation

| # | Signal `kind` | Metric | Baseline / ngưỡng | Δmin | Cooldown | Tầng | Nhận | Làm gì tiếp |
|---|---|---|---|---|---|---|---|---|
| V1 | `act.activation_rate_drop` | % install mới đạt first-value trong 7 ngày (cohort trượt), Tier A+B | cohort 7 ngày vs median 4 cohort trước | **≥ 8 điểm phần trăm tuyệt đối** (không dùng % tương đối) **và** cohort ≥ 50 install | 7 ngày / app | `summarize` (Haiku) | PM + TL BU | Haiku ghép drop với danh sách release 14 ngày + thay đổi onboarding. Activation tụt gần như luôn là regression onboarding hoặc vỡ tracking, không phải thị trường. |
| V2 | `act.activation_zero` | Activation trong 24h = 0 khi baseline > 0, **chỉ Tier A** | absolute: count = 0, baseline median ≥ 5 | không áp dụng | 24h / app | `act` (Sonnet) | TL BU + DM Sam | Sonnet kiểm tra chéo: nexus có dữ liệu nhưng bằng 0, hay nexus không trả dữ liệu? Phân biệt "onboarding chết" với "pipeline analytics chết" — hai việc khác hẳn nhau và cả hai đều gấp. |

Vì sao V1 dùng **điểm phần trăm tuyệt đối**: activation rate là tỉ lệ. App có rate 8% mà tụt 25% tương đối chỉ mất 2 điểm — không đáng đánh thức ai. App rate 60% tụt 25% tương đối là mất 15 điểm — cháy nhà. Ngưỡng tương đối trên một tỉ lệ luôn sai ở một đầu.

### Revenue

| # | Signal `kind` | Metric | Baseline / ngưỡng | Δmin | Cooldown | Tầng | Nhận | Làm gì tiếp |
|---|---|---|---|---|---|---|---|---|
| R1 | `rev.mrr_drop` | Net revenue trượt 7 ngày, Tier A+B | vs median 4 cửa sổ 7 ngày trước | ≥ 10% **và** ≥ $2.000/tuần | 7 ngày / app | `summarize` | PM BU (+DM Sam nếu Tier A) | Haiku phân rã: mất do churn, do downgrade, hay do ít khách mới? Ba nguyên nhân ba hành động khác nhau. |
| R2 | `rev.paid_conversion_drop` | Tỉ lệ free→paid, cửa sổ 7 ngày, Tier A+B | vs median 4 cửa sổ trước | ≥ 25% tương đối **và** baseline ≥ 20 conversion/tuần | 7 ngày / app | `summarize` | PM BU | Kiểm tra paywall/pricing page và trial expiry job. Baseline < 20 conv/tuần thì **bỏ qua** — dưới ngưỡng đó tỉ lệ chỉ là nhiễu. |
| R3 | `rev.payment_failure_spike` | Tỉ lệ charge fail / dunning, Tier A+B | z ≥ +3 **hoặc** tuyệt đối > 8% | ≥ 10 charge fail/ngày | 24h / app | `notify` → `act` (Sonnet) nếu duy trì 2 ngày | PM BU + DM Sam | Tiền rò rỉ lặng lẽ, không ai phàn nàn. Nếu duy trì thì Sonnet dựng danh sách shop fail + giá trị để CS đi thu. |
| R4 | `rev.bu_plan_pace` | Doanh thu tháng đang chạy **theo BU** vs master plan | so `40-team/master_plan_2026_<bu>_pnl.json` tại mốc ngày 10 / 20 / cuối tháng, chuẩn hoá theo số ngày | lệch ≥ 10% so với pace kế hoạch | 10 ngày / BU | `summarize` | DM Sam + PM BU | Đây là signal duy nhất ở cấp BU chứ không cấp app. Sam cần biết BU nào trượt plan **trước** cuối tháng, lúc còn xoay được. |

### Retention

| # | Signal `kind` | Metric | Baseline / ngưỡng | Δmin | Cooldown | Tầng | Nhận | Làm gì tiếp |
|---|---|---|---|---|---|---|---|---|
| T1 | `ret.churn_spike` | Paid churn trượt 7 ngày, Tier A+B | ≥ 1,5× median 8 tuần | ≥ 10 shop huỷ tuyệt đối | 14 ngày / app | `summarize` | PM BU + CS | Haiku gom lý do huỷ (nếu nexus có) + đối chiếu release. |
| T2 | `ret.uninstall_spike` | Uninstall/ngày, Tier A+B | robust z ≥ +3 (cùng thứ, 4 tuần) | ≥ 30% **và** ≥ 20 uninstall | 72h / app | `summarize` | PM + TL BU | Cửa sổ phát hiện regression sau deploy nhanh nhất trong cả bộ — uninstall phản ứng trong 24–48h, revenue phải chờ hết chu kỳ billing. Haiku ghép ngay release note 72h. |
| T3 | `ret.whale_churn` | 1 shop trả phí thuộc top 1% ARPU (hoặc ARR ≥ $1.200) huỷ | event-level, không cần baseline | không áp dụng | 0 (idempotent theo shop_id) | `notify` → `act` nếu app Tier A | DM Sam + PM + CS | CS liên hệ trong 24h. Một khách lớn im lặng rời đi không bao giờ chạm ngưỡng phần trăm nào — phải bắt ở cấp entity. |

### Referral

| # | Signal `kind` | Metric | Baseline / ngưỡng | Δmin | Cooldown | Tầng | Nhận | Làm gì tiếp |
|---|---|---|---|---|---|---|---|---|
| F1 | `ref.cross_install_drop` | `cross-install` (cross-promo giữa app Avada), tổng 7 ngày | vs median 4 cửa sổ 7 ngày | ≥ 25% **và** ≥ 20 install | 7 ngày | `notify` | PM Solar | $75k YTD đi qua kênh này và nó hỏng lặng lẽ (widget không render, link chết). Không ai phát hiện bằng mắt. |
| F2 | `ref.rating_drop` | Rating trung bình app | tụt ≥ 0,10★ trong 7 ngày **hoặc** ≥ 3 review ≤2★ trong 24h, Tier A+B | như trên | 72h / app | `notify` → `summarize` nếu Tier A | PM + CS BU | Rating là tài sản acquisition của app Shopify: tụt 0,1★ ăn vào install nhiều tháng sau. CS trả lời review trong 24h. |

### Meta (sức khoẻ chính hệ thống signal)

| # | Signal `kind` | Điều kiện | Cooldown | Tầng | Nhận | Làm gì tiếp |
|---|---|---|---|---|---|---|
| M1 | `meta.feed_stale` | Nexus lỗi/không có dữ liệu mới qua 2 chu kỳ poll (30 phút), **hoặc** tổng metric hôm qua = 0 trên toàn bộ app | 6h | `notify` | DM Sam | **Bắt buộc phải có.** Nguồn chết thì 14 trigger kia im lặng, và im lặng bị đọc nhầm là "mọi thứ ổn". Đây là chống false calm. |
| M2 | `meta.budget_exhausted` | Token/ngày của nguồn chạm 100% trần | 1 lần/ngày | `notify` | DM Sam | Báo rõ đã hạ tầng, signal nào bị hạ, còn bao lâu tới lúc reset. |

### Trần token / ngày

| Nguồn | Trần | Ước tính chi phí mỗi tầng |
|---|---|---|
| `nexus-aarrr` | **250k token/ngày** (reset 00:00 Asia/Ho_Chi_Minh) | `notify` = 0 · `summarize` (Haiku) ≈ 5k · `act` (Sonnet) ≈ 60k · `act` (Opus) ≈ 150k |

Bậc thang xuống thang:

- **< 70%** — chạy bình thường.
- **70–100%** — chặn `act`, hạ về `summarize`; ngoại lệ duy nhất là `severity: "critical"` (V2, T3 trên Tier A).
- **≥ 100%** — mọi thứ hạ về `notify`, bắn M2 một lần.

250k/ngày ≈ trần thực tế 2 lần `act` Sonnet + 10 lần `summarize`. Nếu ngày nào cũng chạm trần thì ngưỡng đang quá lỏng — sửa ngưỡng, đừng nâng trần.

---

## 3. Cố ý KHÔNG làm trigger

Cắt bớt cũng là thiết kế. Những mục dưới đây **chỉ vào digest tuần**, không được đánh thức ai:

| Không làm trigger | Lý do |
|---|---|
| **Toàn bộ app Tier D** (mọi metric) | Đếm quá nhỏ để mọi phần trăm có nghĩa. `fraud-filter` $4.865/năm ≈ $13/ngày — không có biến động nào ở app này đáng một dòng Slack giữa tuần. |
| DAU / MAU / session per app | Biên độ ngày lớn, và không dẫn tới hành động nào trong 24h. |
| ARPU nhích lên xuống | Gần như luôn là dịch chuyển cơ cấu gói, không phải sự kiện. Đọc theo tháng. |
| Impression / traffic trang listing Shopify | Shopify không cấp gần-realtime, mà trong ngày cũng chẳng làm gì được. |
| Từng review 3–4★ lẻ | CS đã có luồng riêng. Chỉ ≤2★ theo cụm (F2) mới là signal. |
| Ranking từ khoá App Store hàng ngày | Nhiễu cực cao, nghiệp vụ tuần chứ không phải nghiệp vụ ngày. |
| Cohort retention D30 / D90 | Theo định nghĩa là chỉ số trễ 30–90 ngày. Thuộc monthly review, không thể "trigger". |
| **Tin tốt: revenue/install tăng vượt trội** | Ngoại lệ duy nhất là A2 (spike install) và chỉ vì spike có thể là fraud. Tin tốt khác không cần đánh thức ai — kỳ vọng "được báo mọi thứ" chính là thứ giết signal channel. |
| Affiliate / Impact.com | Đã có skill riêng (`affiliate-performance-reporter`). Không nhân đôi nguồn. |
| Sale pipeline (deal stall, Won/Lost, pipeline value) | Sam đã chốt thiết kế riêng. |

---

## 4. Cần verify khi có token mới

Chặn cứng (không implement được nếu chưa trả lời):

1. **Scope.** Hiện chỉ có `sale:deals:read`, `sale:pipeline:read`, `sale:reports:read` — toàn bộ họ `sale:*`. Cần xác nhận báo cáo AARRR theo app có nằm trong `sale:reports:read` không, hay cần scope mới (`report:*` / `app:metrics:read`). **Nếu không có, toàn bộ tài liệu này chưa chạy được.**
2. **Granularity.** Có dữ liệu **theo ngày** không, hay chỉ theo tháng? Nếu chỉ theo tháng thì bỏ hết trigger ngày (A1, A2, V2, R3, T2) và giữ lại nhánh tuần/tháng.
3. **Độ sâu lịch sử.** Cần ≥ 5 tuần cho robust z (A1, A2, T2) và ≥ 8 tuần cho T1. Chưa đủ thì chạy chế độ "học baseline" (chỉ ghi log, không bắn) tới khi đủ.

Cần biết trước khi code:

4. **Endpoint & shape.** Path thật của report AARRR, tham số phân trang, rate limit, có `ETag`/`updated_at` để poll rẻ không. (Tài liệu `30-projects/avada-analytics/_docs/avada-analytics-integration-api-guide.md` — repo **chưa clone** về máy này, đã xác nhận bằng `ls`.)
5. **Định danh app.** Nexus dùng khoá gì (`app_id`, slug)? Có khớp khoá trong PnL (`pdf_invoice`, `cookies`, `aov_free_gift`…) không, hay phải dựng bảng map thủ công?
6. **Trường BU.** Nexus có trả BU/team không hay phải map ở phía bot?
7. **Timezone bucket ngày.** UTC hay Asia/Ho_Chi_Minh — quyết định trực tiếp giá trị `bucket` trong idempotency key. Chọn sai thì trigger bắn hai lần quanh nửa đêm.
8. **Metric có thật hay không.** `payment_failure`/dunning (R3), `activation`/first-value (V1, V2), rating & review (F2), ARPU cấp shop (T3) — mấy cái này rất có thể **không có** trong nexus. Cái nào thiếu thì hoặc bỏ, hoặc chỉ ra nguồn khác (Shopify Partner API, BigQuery `avada-crm`).
9. **`cross-install`** là metric truy vấn được (F1) hay chỉ là dòng kế toán trong PnL?

Cần lấy khi triển khai:

10. Slack **channel ID** cho `#signal-<bu>` (5 channel, chưa tồn tại — cần tạo).
11. Slack **UID + email** của PM Tesla (Chatty) và PM X-Team (AOV) — repo không ghi.
12. Chốt định nghĩa **first-value** cho từng app Tier A+B. Không có định nghĩa thống nhất thì V1/V2 không đo được gì.

---

## 5. Schema TypeScript đề xuất — `lib/signals/`

Theo đúng quy ước sẵn có của repo: state ghi ra `data/` (gitignored) như `lib/store.ts`, không có lock vì chỉ một job ghi.

```
lib/signals/
  types.ts      # schema dưới đây
  rules.ts      # 16 SignalRule (bảng mục 2)
  baseline.ts   # robustZ / wow / ratio + cửa sổ lịch sử
  budget.ts     # trần token/ngày + xuống thang
  nexus.ts      # client poll (X-API-Key)
  emit.ts       # dedupe → chọn tầng → route Slack
data/
  signals-state.json    # baseline cache + cooldown cuối + token đã dùng
  signals-emitted.jsonl # log append-only, dedupe theo idem key
```

```ts
// lib/signals/types.ts

export type Bu = "falcon" | "solar" | "starlink" | "tesla" | "xteam";
export type AppTier = "A" | "B" | "C" | "D";
export type ReactionTier = "notify" | "summarize" | "act";
export type Severity = "info" | "warn" | "critical";
export type Cadence = "daily" | "weekly" | "event";

/** Cách dựng baseline. Mỗi kind là một cách trả lời "bao nhiêu mới là bất thường". */
export type Baseline =
  /** median/MAD trên các ngày CÙNG THỨ trong `weeks` tuần gần nhất. Khử mùa vụ tuần. */
  | { kind: "robust_z"; weeks: number; z: number; direction: "down" | "up" }
  /** Tổng `window` ngày so với `window` ngày liền trước. Dùng cho app Tier C. */
  | { kind: "wow"; windowDays: number; dropPct: number }
  /** Giá trị hiện tại so median của `n` cửa sổ trước, theo hệ số nhân. */
  | { kind: "ratio_vs_median"; windows: number; windowDays: number; ratio: number }
  /** Chênh lệch điểm phần trăm tuyệt đối — cho metric vốn đã là tỉ lệ (activation rate). */
  | { kind: "pp_delta"; windows: number; windowDays: number; pointDrop: number }
  /** Ngưỡng cứng, không cần lịch sử. */
  | { kind: "absolute"; op: "gt" | "lt" | "eq"; value: number }
  /** So pace tháng đang chạy với master_plan_2026_<bu>_pnl.json. */
  | { kind: "plan_pace"; planFile: string; deviationPct: number }
  /** Signal cấp entity (whale churn) — không có baseline, chỉ có điều kiện. */
  | { kind: "none" };

/** Cả hai điều kiện phải thoả — chặn "giảm 40%" trên nền 5 install. */
export interface MinDelta {
  relativePct?: number;   // biến động tương đối tối thiểu
  absolute?: number;      // sàn tuyệt đối (install, USD, shop…)
  minBaseline?: number;   // baseline nhỏ hơn mức này thì bỏ qua hẳn
}

export interface Recipient {
  channel?: string;       // Slack channel ID (#signal-<bu>)
  dmSam?: boolean;
  userIds?: string[];     // PM / TL / CS
}

/** Định nghĩa một trigger (tĩnh, sống trong rules.ts). */
export interface SignalRule {
  kind: string;                     // "acq.install_drop"
  source: "nexus-aarrr";
  stage: "acquisition" | "activation" | "revenue" | "retention" | "referral" | "meta";
  metric: string;                   // khoá metric phía nexus
  cadence: Cadence;
  appliesTo: AppTier[];             // tier nào được bật rule này
  baseline: Baseline;
  minDelta: MinDelta;
  cooldownMs: number;               // im lặng sau khi bắn, tính theo entity
  tier: ReactionTier;               // tầng mặc định — LUÔN là tầng thấp nhất chấp nhận được
  escalateTo?: ReactionTier;
  /** Điều kiện DUY NHẤT cho phép leo thang. Không có thì không bao giờ leo. */
  escalateWhen?:
    | { kind: "consecutive"; occurrences: number }   // n chu kỳ liên tiếp
    | { kind: "app_tier"; tiers: AppTier[] };        // chỉ leo cho app lớn
  severity: Severity;               // "critical" được miễn trừ khi ngân sách 70–100%
  recipients: (bu: Bu, appTier: AppTier) => Recipient;
  /** 1 dòng Slack cho tầng notify. Tầng summarize/act dùng làm câu mở đầu prompt. */
  render: (s: Signal) => string;
  /** Người nhận LÀM GÌ tiếp — luôn xuất hiện trong tin nhắn, kể cả tầng notify. */
  nextAction: string;
}

/** Một lần bắn cụ thể (động, ghi vào signals-emitted.jsonl). */
export interface Signal {
  idem: string;                     // sha1(source:entity:kind:bucket)
  kind: string;
  source: "nexus-aarrr";
  entity: string;                   // "app:pdf-invoice" | "bu:solar" | "shop:12345"
  bu: Bu;
  appTier: AppTier;
  bucket: string;                   // "2026-08-13" (daily) | "2026-W33" (weekly) | shop_id (event)
  observedAt: number;               // epoch ms
  value: number;
  baselineValue: number | null;
  deltaPct: number | null;
  z: number | null;
  severity: Severity;
  tier: ReactionTier;               // tầng THỰC TẾ sau khi qua ngân sách
  degraded: boolean;                // true nếu bị ngân sách hạ tầng
  tokensSpent: number;              // 0 với notify
  dispatchedTo: Recipient;
  raw?: Record<string, unknown>;    // payload nexus gốc, để debug
}

/** bucket = ngày ISO (daily) | ISO week (weekly) | id entity (event).
 *  Timezone bucket PHẢI chốt trước — xem "cần verify" mục 7. */
export function idemKey(
  source: string, entity: string, kind: string, bucket: string
): string {
  return createHash("sha1")
    .update(`${source}:${entity}:${kind}:${bucket}`)
    .digest("hex");
}

export interface SourceBudget {
  source: "nexus-aarrr";
  dailyTokenCap: number;            // 250_000
  spentToday: number;
  resetsAt: number;                 // 00:00 Asia/Ho_Chi_Minh
  /** < 0.7 bình thường · 0.7–1.0 chặn act (trừ critical) · ≥ 1.0 hạ hết về notify */
  capFor(requested: ReactionTier, severity: Severity): ReactionTier;
}

export interface SignalState {
  version: 1;
  lastPollAt: number;
  lastEmitAt: Record<string, number>;      // `${entity}:${kind}` → epoch ms (cooldown)
  consecutive: Record<string, number>;     // `${entity}:${kind}` → số chu kỳ liên tiếp (leo thang)
  baselines: Record<string, number[]>;     // `${entity}:${metric}` → lịch sử đã cắt cửa sổ
  budget: Pick<SourceBudget, "spentToday" | "resetsAt">;
}
```

**Luồng poll** (job mới `runner.ts signals`, cron `*/15 * * * *`, thêm vào `ecosystem.config.cjs` bằng helper `job()` sẵn có):

```
fetch nexus  →  nguồn chết? → M1 feed_stale
             →  với mỗi (app, metric): tính baseline → so minDelta
             →  qua ngưỡng? → dựng idemKey → đã có trong signals-emitted.jsonl? → bỏ
             →  còn trong cooldown? → bỏ (nhưng vẫn tăng `consecutive`)
             →  chọn tầng: rule.tier, leo thang nếu escalateWhen thoả
             →  budget.capFor(tier, severity) → có thể hạ tầng, đánh dấu degraded
             →  gửi Slack (notify = render 1 dòng · summarize = runClaude haiku · act = sonnet)
             →  append signals-emitted.jsonl + cập nhật state
```

Mọi tin nhắn, kể cả tầng `notify`, **luôn kèm `nextAction`**. Một dòng số liệu không có việc đi kèm sẽ bị lướt qua và channel chết trong hai tuần.
