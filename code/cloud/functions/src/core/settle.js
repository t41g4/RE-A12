// 期限を当てる（資料29 4.4、資料24 4.2。ADR-046 の2）
// 状態を見て判断する関数は、最初にこれを呼び、過ぎた期限をすべて当ててから判断する。
// 見回り（sweepDeadlines）も同じものを使う。
"use strict";

const { STATUS, ACTOR } = require("./codes");
const { transition, changeMarks } = require("./transition");
const { openTicket, setTicketReason, openOf } = require("./tickets");
const { passed } = require("./work");

/**
 * 続けてやり取りできなかった回数を1つ増やし、上限で「デバイスの不調」の印とチケットを付ける（FR-C16、BR-20）
 */
function countUnreachable(w, actor = ACTOR.SYSTEM, refs = {}) {
  const o = w.b.ops;
  o.unreachableCount = (o.unreachableCount || 0) + 1;
  w.plan.put("vehicleOps", o);
  if (o.unreachableCount >= w.cfg.unreachableLimit && !o.marks.deviceFault) {
    const ticketId = openTicket(w, "device", "unreachable", { useId: refs.useId ?? null });
    changeMarks(w, {
      trigger: "device_fault",
      actor,
      addMarks: { deviceFault: { since: w.now, ticketId, reason: "unreachable" } },
      refs: { ...refs, ticketId },
    });
  }
}

/**
 * 予約・申し込みが終わったとき、確認待ちの異常判定が残っていれば要メンテにする（資料24 5.6）
 * 理由は cause で分ける：late → late_abnormal、report（中度判定のあとの申告「異常を感じた」）→ moderate_felt（ADR-049）
 */
function maintFromPending(w, trigger, refs, actor = ACTOR.SYSTEM) {
  const o = w.b.ops;
  const pa = o.pendingAbnormal;
  const kind = pa.cause === "report" ? "moderate_felt" : "late_abnormal";
  const ticketId = openTicket(w, "maintenance", kind, { resultId: pa.resultId });
  transition(w, {
    from: o.status,
    to: STATUS.MAINT,
    trigger,
    actor,
    maintReason: { kind, resultId: pa.resultId, answer: pa.cause === "report" ? "felt" : null, at: w.now },
    refs: { ...refs, resultId: pa.resultId, ticketId },
  });
  o.pendingAbnormal = null;
}

/**
 * 過ぎた期限をすべて当てる。順は ①→⑤ の固定（資料29 4.4）
 * @param {object} w 作業場（w.b を書き換え、w.plan に書くことを足す）
 */
function settle(w) {
  const { b, now, plan } = w;
  const o = b.ops;

  // ① 予約の期限
  for (const r of Object.values(b.reservations)) {
    if (r.status !== "active" || !passed(r.expiresAt, now)) continue;
    r.status = "expired";
    r.endedAt = r.expiresAt;
    plan.put("reservations", r);
    if (o.cur.reservationId !== r.id) continue;
    o.cur.reservationId = null;
    plan.put("vehicleOps", o);
    if (o.status !== STATUS.RESERVED) continue;
    if (o.pendingAbnormal) {
      maintFromPending(w, "reservation_expired", { reservationId: r.id });
    } else {
      transition(w, { from: STATUS.RESERVED, to: STATUS.AVAILABLE, trigger: "reservation_expired", actor: ACTOR.SYSTEM, refs: { reservationId: r.id } });
    }
  }

  for (const u of Object.values(b.uses)) {
    const isCur = o.cur.useId === u.id;
    // ② 結果を待つ時間
    if (u.result === "waiting" && passed(u.resultDeadline, now)) {
      u.result = "not_received";
      plan.put("uses", u);
      if (isCur && o.status === STATUS.IN_USE) {
        transition(w, {
          from: STATUS.IN_USE,
          to: STATUS.AVAILABLE,
          trigger: "result_wait_expired",
          actor: ACTOR.SYSTEM,
          // since は締め切りの時刻（資料29 4.4「過ぎた時刻は締め切りの時刻で書く」）。外すときの比べに使う
          addMarks: { notReceived: { since: u.resultDeadline, useId: u.id } },
          refs: { useId: u.id },
        });
      }
    }
    // ③ 申告の締め切り
    if (u.report === "open" && passed(u.reportDeadline, now)) {
      u.report = "no_answer";
      plan.put("uses", u);
      plan.merge("answers", `${u.id}_report`, { answer: "no_answer", answeredAt: u.reportDeadline });
      // 中度判定の車両は点検候補のまま（BR-03⑤。ADR-049）。チケットの理由だけ直す
      if (o.marks.candidate) setTicketReason(w, "candidate", "moderate_no_answer");
    }
    // ④ Wi-Fi 版の利用開始
    if (u.startPending && passed(u.startDeadline, now)) {
      u.startPending = false;
      u.startMissCounted = true;
      plan.put("uses", u);
      countUnreachable(w, ACTOR.SYSTEM, { useId: u.id });
    }
  }

  // ⑤ 申し込みの期限
  for (const q of Object.values(b.requests)) {
    if (q.status !== "open" || !passed(q.expiresAt, now)) continue;
    q.status = "expired";
    q.closedAt = q.expiresAt;
    plan.put("rentalRequests", q);
    if (o.cur.requestId !== q.id) continue;
    o.cur.requestId = null;
    plan.put("vehicleOps", o);
    // 【T42 で足した】予約なしの申し込みの中で確認待ちの異常判定ができ、そのまま申し込みが切れたときは、
    // 予約が切れたときと同じく要メンテにする（だれも借りない車両に異常判定を残さないため）
    if (o.pendingAbnormal && o.status === STATUS.AVAILABLE && !b.reservation) {
      maintFromPending(w, "request_expired", {});
    }
  }
  return w;
}

module.exports = { settle, countUnreachable, maintFromPending, openOf };
