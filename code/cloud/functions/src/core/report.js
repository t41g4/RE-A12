// 返却時の申告（資料24 6.5、資料29 5.8・5.9）
"use strict";

const { STATUS, ACTOR } = require("./codes");
const { transition } = require("./transition");
const { openTicket, setTicketReason } = require("./tickets");
const { addSec, iso } = require("./work");
const { precondition } = require("../errors");

/** 申告を受け付けているか（settle のあと）。締め切りを過ぎていれば deadline_passed */
function requireOpen(u) {
  if (u.report === "open") return;
  if (u.report === "no_answer") precondition("deadline_passed");
  precondition("no_report");
}

// --- 5.8 startReportAnswer --------------------------------------------------
function decideStartAnswer(w, u) {
  requireOpen(u);
  if (!u.reportExtended) {
    u.reportDeadline = addSec(u.reportDeadline, w.cfg.reportExtendSec); // 今の締め切り＋2分（1回だけ）
    u.reportExtended = true;
    w.plan.put("uses", u);
  }
  return { reportDeadline: iso(u.reportDeadline) };
}

// --- 5.9 answerReport -------------------------------------------------------
/**
 * 申告を出すのは、中度判定のとき（車両は返却した時点で点検候補。資料24 5.4・6.5、ADR-049）と、
 * 結果が2回続けて届かなかったとき（「前回の結果が届いていない」印が付いている。ADR-054）
 * @param {object} u  利用1回
 * @param {object} a  answers の `<利用1回>_report`（読んだもの）
 * @param {"felt"|"not_felt"} answer
 */
function decideAnswer(w, u, a, answer) {
  const { b, now, plan } = w;
  const o = b.ops;
  if (u.report === "answered") return { accepted: true }; // 2回目：最初の答えのまま
  requireOpen(u);
  u.report = "answered";
  plan.put("uses", u);
  if (a) {
    a.answer = answer;
    a.answeredAt = now;
    plan.put("answers", a);
  } else {
    plan.merge("answers", `${u.id}_report`, { answer, answeredAt: now });
  }
  const resultId = a ? a.resultId : null;
  const reason = u.reportReason || (a && a.reason) || "moderate";
  if (reason === "not_received") return answerNotReceived(w, u, answer);

  // 点検候補の印がない：整備の担当が先に点検・解除した（資料24 6.5）→ 記録だけ
  if (!o.marks.candidate) return { accepted: true };

  if (answer === "not_felt") {
    setTicketReason(w, "candidate", "moderate_not_felt"); // 点検候補のまま（BR-03⑤）
    return { accepted: true };
  }

  // felt：答えたときの車両の状態で分ける（BR-03③、資料14 3.3 X15）
  const requestOpen = !!(b.request && b.request.status === "open");
  const refs = { useId: u.id, resultId };
  if (o.status === STATUS.AVAILABLE && !requestOpen) {
    // 貸出できる → 要メンテ。点検候補は transition が閉じて時刻を引き継ぐ（資料24 4.6）
    const ticketId = openTicket(w, "maintenance", "moderate_felt", refs);
    transition(w, {
      from: STATUS.AVAILABLE, to: STATUS.MAINT, trigger: "report_felt", actor: ACTOR.RIDER,
      maintReason: { kind: "moderate_felt", resultId, answer: "felt", at: now },
      refs: { ...refs, ticketId },
    });
  } else if (o.status === STATUS.RESERVED || o.status === STATUS.AVAILABLE) {
    // 予約中・貸出の申し込み中 → 確認待ちの異常判定（次の申し込みで貸出前の確認 abnormal）
    if (!o.pendingAbnormal) o.pendingAbnormal = { resultId, since: now, cause: "report" };
    plan.put("vehicleOps", o);
    transition(w, { from: o.status, to: o.status, trigger: "report_felt", actor: ACTOR.RIDER, always: true, refs });
  }
  // 利用中・要メンテ・点検中：記録だけ
  return { accepted: true };
}

/**
 * 結果が続けて届かなかったときの申告の答え（ADR-054）
 * 「なかった」・答えない → 印を残すだけ（次の人に貸出前の確認）。「あった」→ 中度判定の「あった」と同じく、答えたときの状態で分ける
 */
function answerNotReceived(w, u, answer) {
  const { b, now, plan } = w;
  const o = b.ops;
  // 印がない：あとから結果が届いた、または整備の担当が外した → 記録だけ
  if (!o.marks.notReceived || answer === "not_felt") return { accepted: true };

  const requestOpen = !!(b.request && b.request.status === "open");
  const refs = { useId: u.id, resultId: null };
  if (o.status === STATUS.AVAILABLE && !requestOpen) {
    const ticketId = openTicket(w, "maintenance", "not_received_felt", refs);
    transition(w, {
      from: STATUS.AVAILABLE, to: STATUS.MAINT, trigger: "report_felt", actor: ACTOR.RIDER,
      maintReason: { kind: "not_received_felt", resultId: null, answer: "felt", at: now },
      refs: { ...refs, ticketId },
    });
  } else if (o.status === STATUS.RESERVED || o.status === STATUS.AVAILABLE) {
    if (!o.pendingAbnormal) o.pendingAbnormal = { resultId: null, since: now, cause: "not_received_report" };
    plan.put("vehicleOps", o);
    transition(w, { from: o.status, to: o.status, trigger: "report_felt", actor: ACTOR.RIDER, always: true, refs });
  }
  // 利用中・要メンテ・点検中：記録だけ
  return { accepted: true };
}

module.exports = { decideStartAnswer, decideAnswer, requireOpen };
