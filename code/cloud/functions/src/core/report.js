// 返却時の申告（資料24 6.5、資料29 5.8・5.9）
"use strict";

const { STATUS, ACTOR } = require("./codes");
const { transition } = require("./transition");
const { openTicket, setTicketReason, closeTickets } = require("./tickets");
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
  const isThisAbnormal = o.status === STATUS.MAINT && o.maintReason && o.maintReason.kind === "abnormal"
    && (!resultId || o.maintReason.resultId === resultId);
  if (u.reportRecordOnly || !isThisAbnormal) {
    // 記録だけ（点検候補がまた異常判定：BR-04。整備の担当が先に動いた：資料24 6.5）
    if (isThisAbnormal) { o.maintReason = { ...o.maintReason, answer }; plan.put("vehicleOps", o); }
    return { accepted: true };
  }
  if (answer === "felt") {
    setTicketReason(w, "maintenance", "abnormal_felt");
    o.maintReason = { ...o.maintReason, answer };
    plan.put("vehicleOps", o);
    return { accepted: true };
  }
  // not_felt：要メンテ → 貸出できる。点検候補の印とチケット（中）。要メンテ車両のチケットは閉じる（BR-03②）
  const ticketId = openTicket(w, "candidate", "abnormal_not_felt", { resultId, useId: u.id });
  closeTickets(w, ["maintenance"], "moved_to_candidate", null);
  transition(w, {
    from: STATUS.MAINT, to: STATUS.AVAILABLE, trigger: "report_not_felt", actor: ACTOR.RIDER,
    addMarks: { candidate: { since: now, ticketId, resultId } },
    refs: { useId: u.id, resultId, ticketId },
  });
  return { accepted: true };
}

module.exports = { decideStartAnswer, decideAnswer, requireOpen };
