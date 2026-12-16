// Cửa ra DUY NHẤT cho tin gửi bằng tên chủ. Mọi chỗ muốn nhắn ra ngoài DM chủ gọi `proposeDraft`
// (chỉ trình nháp), và chỉ `applyApproval` — chạy khi chính chủ gõ lệnh duyệt — mới gọi
// `postThreadAsOwner`. Test bất biến (draftActions.test.ts) chặn caller mới của postThreadAsOwner.

import { postThreadAsOwner, postToOwner, getPermalink } from "./slack.ts";
import { runClaude } from "./llm.ts";
import { BRAIN_DIR, promotePrompt, promoteResult, removeEntry } from "./hermesMemory.ts";
import { addDraft, expire, find, load, pending, renderDraft, save, type Approval, type Draft, type DraftTarget } from "./drafts.ts";

/** Lưu nháp + trình cho chủ trong DM. Không gửi gì ra ngoài. */
export async function proposeDrafts(
  list: { target: DraftTarget; text: string; kind?: Draft["kind"] }[],
  origin: string,
  header?: string
): Promise<Draft[]> {
  if (!list.length) return [];
  const s = load();
  expire(s);
  const made = list.map((x) => addDraft(s, x.target, x.text, origin, Date.now(), x.kind ?? "slack"));
  save(s); // lưu trước khi post: post hỏng thì nháp vẫn còn, chủ vẫn duyệt được bằng số
  const body = made.map(renderDraft).join("\n\n");
  const footer = made.length > 1 ? `\n\n_duyệt hết một lần: \`gửi tất cả\`_` : "";
  await postToOwner(`${header ? `${header}\n\n` : ""}${body}${footer}`);
  return made;
}

const STATUS_VN: Record<Draft["status"], string> = {
  pending: "đang chờ",
  sending: "đang gửi",
  sent: "đã gửi rồi",
  dropped: "đã bỏ rồi",
  expired: "đã hết hạn (quá 24h)",
};

async function sendOne(d: Draft): Promise<string> {
  if (d.status !== "pending")
    return `• #${d.n}: ${d.status === "sending" ? "chưa chắc đã gửi lần trước — kiểm tra link trước khi gửi lại" : `${STATUS_VN[d.status]}, không gửi nữa`}`;
  d.status = "sending";
  if (d.kind === "brain-memory") return promote(d);
  const s = load();
  const cur = find(s, d.n);
  if (cur) {
    cur.status = "sending"; // ghi xuống đĩa TRƯỚC khi gọi API: chết giữa chừng thì không gửi lặp
    save(s);
  }
  const r = await postThreadAsOwner(d.target.channel, d.target.threadTs ?? "", d.text);
  const s2 = load();
  const after = find(s2, d.n);
  if (after) {
    after.status = r.ok ? "sent" : "pending";
    after.sentAt = r.ok ? Date.now() : undefined;
    after.error = r.ok ? undefined : r.error;
    save(s2);
  }
  if (!r.ok) return `• #${d.n}: lỗi \`${r.error}\` — nháp vẫn giữ, gõ lại \`gửi ${d.n}\` để thử lại`;
  const link = r.ts && r.ts !== "dry.0" ? await getPermalink(d.target.channel, r.ts).catch(() => "") : "";
  return `• #${d.n} → ${d.target.label}${link ? ` <${link}|🔗>` : ""}`;
}

/** Nháp trí nhớ đã duyệt → Claude Code (cwd = brain, có tool) ghi theo skill memory, rồi xoá mục khỏi
 *  hộp thư Hermes. Nội dung là thứ chủ vừa đọc và gật trong DM, không phải chữ người ngoài. */
async function promote(d: Draft): Promise<string> {
  const mark = (status: Draft["status"], error?: string) => {
    const s = load();
    const cur = find(s, d.n);
    if (cur) {
      cur.status = status;
      cur.error = error;
      if (status === "sent") cur.sentAt = Date.now();
      save(s);
    }
  };
  mark("sending");
  const r = await runClaude(promotePrompt(d.text, d.n), "sonnet", { cwd: BRAIN_DIR, timeoutMs: 10 * 60_000 });
  const res = r.exitCode === 0 ? promoteResult(r.stdout) : { ok: false, line: `LỖI: claude exit ${r.exitCode}${r.timedOut ? " (timeout)" : ""}` };
  if (!res.ok) {
    mark("pending", res.line);
    return `• #${d.n}: ${res.line} — nháp vẫn giữ, gõ lại \`gửi ${d.n}\` để thử lại`;
  }
  mark("sent");
  removeEntry(d.text);
  return `• #${d.n} 🧠 ${res.line}`;
}

/** Áp lệnh duyệt CHỦ vừa gõ. Trả lời chủ trong DM kết quả từng nháp. */
export async function applyApproval(cmd: Approval): Promise<void> {
  const s = load();
  if (expire(s)) save(s);
  const lines: string[] = [];
  const missing = (n: number) => lines.push(`• #${n}: không có nháp này`);

  if (cmd.kind === "drop") {
    for (const n of cmd.ns) {
      const d = find(s, n);
      if (!d) missing(n);
      else if (d.status !== "pending") lines.push(`• #${n}: ${STATUS_VN[d.status]}, không bỏ được`);
      else {
        d.status = "dropped";
        if (d.kind === "brain-memory") removeEntry(d.text); // chủ bảo quên → xoá khỏi hộp thư Hermes luôn
        lines.push(`• #${n}: đã bỏ`);
      }
    }
    save(s);
    await postToOwner(`🗑️ ${lines.join("\n")}`);
    return;
  }

  let targets: Draft[] = [];
  if (cmd.kind === "send_all") targets = pending(s);
  else if (cmd.kind === "send") targets = cmd.ns.map((n) => find(s, n) ?? (missing(n), null)).filter((d): d is Draft => !!d);
  else {
    const d = find(s, cmd.n);
    if (!d) missing(cmd.n);
    else if (d.status === "pending") {
      d.text = cmd.text;
      save(s);
      targets = [d];
    } else lines.push(`• #${cmd.n}: ${STATUS_VN[d.status]}, không sửa được`);
  }
  if (cmd.kind === "send_all" && !targets.length) lines.push("• không còn nháp nào chờ duyệt");
  for (const d of targets) lines.push(await sendOne(d));
  await postToOwner(`📤 *Kết quả gửi*\n${lines.join("\n")}`);
}
