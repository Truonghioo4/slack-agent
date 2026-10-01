// Cửa ra DUY NHẤT cho tin gửi bằng tên chủ. Mọi chỗ muốn nhắn ra ngoài DM chủ gọi `proposeDraft`
// (chỉ trình nháp), và chỉ `applyApproval` — chạy khi chính chủ gõ lệnh duyệt — mới gọi
// `postThreadAsOwner`. Test bất biến (draftActions.test.ts) chặn caller mới của postThreadAsOwner.

import { postThreadAsOwner, postToOwner, getPermalink } from "./slack.ts";
import { addDraft, expire, find, load, pending, renderDraft, save, type Approval, type Draft, type DraftTarget } from "./drafts.ts";

/** Lưu nháp + trình cho chủ trong DM. Không gửi gì ra ngoài. */
export async function proposeDrafts(
  list: { target: DraftTarget; text: string }[],
  origin: string,
  header?: string
): Promise<Draft[]> {
  if (!list.length) return [];
  const s = load();
  expire(s);
  const made = list.map((x) => addDraft(s, x.target, x.text, origin));
  save(s); // lưu trước khi post: post hỏng thì nháp vẫn còn, chủ vẫn duyệt được bằng số
  const body = made.map(renderDraft).join("\n\n");
  const footer = made.length > 1 ? `\n\n_duyệt hết một lần: \`gửi tất cả\`_` : "";
  await postToOwner(`${header ? `${header}\n\n` : ""}${body}${footer}`);
  return made;
}

async function sendOne(d: Draft): Promise<string> {
  if (d.status !== "pending") return `• #${d.n}: ${d.status === "sending" ? "chưa chắc đã gửi lần trước — kiểm tra link trước khi gửi lại" : `đã ${d.status}, bỏ qua`}`;
  d.status = "sending";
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
      else if (d.status !== "pending") lines.push(`• #${n}: đã ${d.status}, không bỏ được`);
      else {
        d.status = "dropped";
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
    } else lines.push(`• #${cmd.n}: đã ${d.status}, không sửa được`);
  }
  if (cmd.kind === "send_all" && !targets.length) lines.push("• không còn nháp nào chờ duyệt");
  for (const d of targets) lines.push(await sendOne(d));
  await postToOwner(`📤 *Kết quả gửi*\n${lines.join("\n")}`);
}
