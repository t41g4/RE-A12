// 画面で使い回す部品（状態・印・優先度のバッジなど。資料26 5.2）
// 返すのは html`` の SafeHtml。色だけで見分けさせず、必ず文字を出す
import { html, label, tone, undetectableText, fmtTime } from "./format.js";

export function statusPill(status) {
  return html`<span class="pill fill t-${tone("status", status)}">${label("status", status)}</span>`;
}

/** 印のバッジ。取り付け異常・デバイスの不調は「⚠ 検知できない状態（理由）」にまとめる（資料26 4.2） */
export function markPills(v, { empty = html`<span class="muted">—</span>` } = {}) {
  const m = v?.marks || {};
  const out = [];
  if (m.candidate) out.push(html`<span class="pill t-medium">${label("mark", "candidate")}</span>`);
  if (m.notReceived) out.push(html`<span class="pill t-sub">${label("mark", "not_received")}</span>`);
  const u = undetectableText(v);
  if (u) out.push(html`<span class="pill fill t-purple">⚠ 検知できない状態（${u}）</span>`);
  return out.length ? out : empty;
}

export function priorityPill(p) {
  return html`<span class="pill t-${tone("priority", p)}">${label("priority", p)}</span>`;
}

export function judgePill(j) {
  return html`<span class="pill t-${tone("judge", j)}">${label("judge", j)}</span>`;
}

/** 開いている保守チケットの1行（詳細の左の欄） */
export function ticketLine(t) {
  return html`<li>${priorityPill(t.priority)} ${label("ticketKind", t.kind)}
    <span class="muted">${fmtTime(t.createdAt)}・${label("ticketState", t.state)}・${label("reasonCode", t.reasonCode)}</span></li>`;
}

/** 「車両が見つかりません」などで一覧へ戻す表示 */
export function notFound(message, href = "tickets.html", linkText = "対応待ち一覧へ") {
  return html`<div class="empty"><p>${message}</p><p><a href="${href}">${linkText}</a></p></div>`;
}
