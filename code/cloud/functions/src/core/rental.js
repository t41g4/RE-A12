// 予約・貸出・返却の判断（資料24 6.1〜6.4、資料29 5.1〜5.7）
// どれも settle のあとの作業場（w）を受け取り、w.plan に書くことを足して、返事を返す。
"use strict";

const { STATUS, ACTOR } = require("./codes");
const { transition, changeMarks, syncVehicle } = require("./transition");
const { openTicket } = require("./tickets");
const { countUnreachable } = require("./settle");
const { ms, addSec, iso } = require("./work");
const { precondition } = require("../errors");

/** 通信の道：wifi／ble／none（デバイスが付いていない） */
const pathOf = (b) => (b.ops.deviceId ? b.ops.path || "none" : "none");

/**
 * 貸出前の確認の理由（優先する順：abnormal → unreachable → not_received。資料24 6.2）
 * @param {object} q 申し込み（なければ null）
 * @param {object} [o] { now, cfg, checkBeat }。checkBeat のときだけ Wi-Fi 版の最後の問い合わせを見る
 */
function confirmReason(b, q, o = {}) {
  const ops = b.ops;
  if (ops.pendingAbnormal || (q && q.abnormalResultId)) return "abnormal";
  const path = pathOf(b);
  if (path === "none") return "unreachable";
  if (q && q.unreachableReported) return "unreachable";
  if (path === "wifi") {
    if (o.checkBeat) {
      const stale = !b.beat || !b.beat.lastSeenAt || ms(o.now) - ms(b.beat.lastSeenAt) > o.cfg.wifiUnreachableSec * 1000;
      if (stale) return "unreachable";
    } else if (q && q.confirm && q.confirm.reason === "unreachable") {
      return "unreachable";
    }
  }
  if (ops.marks.notReceived) return "not_received";
  return null;
}

const confirmOf = (reason) => ({ state: reason ? "needed" : "none", reason: reason || null });

// --- 5.1 reserve ------------------------------------------------------------
function decideReserve(w, uid) {
  const { b, now, cfg, plan } = w;
  if (b.vehicle.dummy) precondition("not_available");
  if (b.ops.status !== STATUS.AVAILABLE) precondition("not_available");
  const r = {
    id: w.newId("reservations"),
    vehicleId: b.vehicleId,
    uid,
    status: "active",
    createdAt: now,
    expiresAt: addSec(now, cfg.reservationSec),
    endedAt: null,
    notice: b.ops.marks.notReceived ? "check_tire" : null, // 予約中の通知（BR-08）
  };
  b.reservations[r.id] = r;
  plan.put("reservations", r);
  b.ops.cur.reservationId = r.id;
  transition(w, { from: STATUS.AVAILABLE, to: STATUS.RESERVED, trigger: "reserved", actor: ACTOR.RIDER, refs: { reservationId: r.id } });
  return reserveResponse(r);
}
const reserveResponse = (r) => ({ reservationId: r.id, expiresAt: iso(r.expiresAt), notice: r.notice ?? null });

// --- 5.2 cancelReservation --------------------------------------------------
function decideCancel(w, r) {
  const { b, now, plan } = w;
  if (r.status !== "active") return { cancelled: true }; // 済んでいる（2回目）
  r.status = "cancelled";
  r.endedAt = now;
  plan.put("reservations", r);
  const o = b.ops;
  if (o.cur.reservationId !== r.id) return { cancelled: true };
  o.cur.reservationId = null;
  plan.put("vehicleOps", o);
  if (o.status === STATUS.RESERVED) {
    if (o.pendingAbnormal) {
      const pa = o.pendingAbnormal;
      const ticketId = openTicket(w, "maintenance", "late_abnormal", { resultId: pa.resultId });
      transition(w, {
        from: STATUS.RESERVED, to: STATUS.MAINT, trigger: "reservation_cancelled", actor: ACTOR.RIDER,
        maintReason: { kind: "late_abnormal", resultId: pa.resultId, answer: null, at: now },
        refs: { reservationId: r.id, resultId: pa.resultId, ticketId },
      });
      o.pendingAbnormal = null;
    } else {
      transition(w, { from: STATUS.RESERVED, to: STATUS.AVAILABLE, trigger: "reservation_cancelled", actor: ACTOR.RIDER, refs: { reservationId: r.id } });
    }
  }
  return { cancelled: true };
}

// --- 5.3 requestRental ------------------------------------------------------
function decideRequest(w, uid, input) {
  const { b, now, cfg, plan } = w;
  const o = b.ops;
  if (b.vehicle.dummy) precondition("not_available");
  const mine = b.reservation && b.reservation.status === "active" && b.reservation.uid === uid;
  if (!(o.status === STATUS.AVAILABLE || (o.status === STATUS.RESERVED && mine))) precondition("not_available");
  if (input.reservationId && !(mine && b.reservation.id === input.reservationId)) precondition("not_available");
  // ほかの人の開いている申し込みがあれば、先の人を優先する
  if (b.request && b.request.status === "open" && b.request.uid !== uid) precondition("not_available");

  const path = pathOf(b);
  const q = {
    id: w.newId("rentalRequests"),
    vehicleId: b.vehicleId,
    uid,
    reservationId: mine ? b.reservation.id : null,
    path,
    deviceId: o.deviceId || null,
    status: "open",
    createdAt: now,
    expiresAt: addSec(now, cfg.rentalRequestSec),
    confirm: null,
    abnormalResultId: null,
    unreachableReported: false,
    answer: null,
    useId: null,
    closedAt: null,
  };
  if (path === "ble") {
    // BLE 版はデバイスとつないでから決まる（after_relay）。reason には、今わかっている理由を入れておく
    // （送れていない結果がなく中継を呼ばないときに、アプリがこれで確認を出す。T42 で足した）
    q.confirm = { state: "after_relay", reason: confirmReason(b, q) };
  } else {
    q.confirm = confirmOf(confirmReason(b, q, { now, cfg, checkBeat: true }));
  }
  b.requests[q.id] = q;
  plan.put("rentalRequests", q);
  o.cur.requestId = q.id;
  plan.put("vehicleOps", o);
  return requestResponse(q);
}
const requestResponse = (q) => ({
  requestId: q.id,
  path: q.path,
  deviceId: q.path === "ble" ? q.deviceId : null,
  confirm: { state: q.confirm.state, reason: q.confirm.reason ?? null },
});

/** 中継・つながらなかった知らせのあとに、申し込みの confirm を決め直す（資料29 5.4 の8・5.5） */
function refreshConfirm(w, q) {
  q.confirm = confirmOf(confirmReason(w.b, q));
  w.plan.put("rentalRequests", q);
  return { state: q.confirm.state, reason: q.confirm.reason };
}

// --- 5.5 reportDeviceUnreachable（rental） -----------------------------------
function decideUnreachable(w, q) {
  if (!q.unreachableReported) {
    q.unreachableReported = true;
    w.plan.put("rentalRequests", q);
    countUnreachable(w, ACTOR.RIDER, {});
  }
  return refreshConfirm(w, q);
}

// --- 5.6 confirmRental ------------------------------------------------------
/**
 * @param {object} q 申し込み（本人のもので、settle のあと open）
 * @param {string|null} answer ok／puncture／none／null（確認を出さなかった）
 * @param {{bleCmd:(useId:string)=>string|null}} hooks 利用開始の指示を作る（BLE 版）
 */
function decideConfirm(w, uid, q, answer, hooks) {
  const { b, now, cfg, plan } = w;
  const o = b.ops;
  const mineRes = b.reservation && b.reservation.status === "active" && b.reservation.uid === uid;
  if (!(o.status === STATUS.AVAILABLE || (o.status === STATUS.RESERVED && mineRes))) precondition("not_available");

  const shown = q.confirm && q.confirm.state === "needed";
  if (shown && !answer) answer = "none"; // 確認を出したのに答えが空 → 答えなかった
  const reason = confirmReason(b, q) || (q.confirm && q.confirm.reason) || null;
  const abnormalId = q.abnormalResultId || (o.pendingAbnormal && o.pendingAbnormal.resultId) || null;
  const res = mineRes ? b.reservation : null;

  // 貸出前の確認の答えを残す（確認を出したとき、または答えが来たとき。DT-07）
  const record = (useId) => {
    if (!answer) return;
    plan.put("answers", {
      id: `${q.id}_precheck`, kind: "precheck", vehicleId: b.vehicleId, useId: useId || null, requestId: q.id,
      resultId: abnormalId, reason: reason || "none", answer, recordOnly: false, shownAt: q.createdAt, answeredAt: now,
    });
  };

  if (answer === "puncture") {
    // 「パンクしている」→ 要メンテ。申し込みをやめ、予約を終える（BR-09④）
    const ticketId = openTicket(w, "maintenance", "precheck_puncture", { resultId: abnormalId });
    q.status = "cancelled"; q.answer = answer; q.closedAt = now;
    plan.put("rentalRequests", q);
    if (res) { res.status = "cancelled"; res.endedAt = now; plan.put("reservations", res); }
    o.cur.reservationId = null;
    o.cur.requestId = null;
    o.pendingAbnormal = null;
    transition(w, {
      from: [STATUS.AVAILABLE, STATUS.RESERVED], to: STATUS.MAINT, trigger: "precheck_puncture", actor: ACTOR.RIDER,
      maintReason: { kind: "precheck_puncture", resultId: abnormalId, answer: "puncture", at: now },
      refs: { reservationId: res ? res.id : null, resultId: abnormalId, ticketId },
    });
    record(null);
    return { cancelled: true };
  }

  // 貸し出す（BR-09④・BR-10）
  const path = pathOf(b);
  const u = {
    id: w.newId("uses"),
    vehicleId: b.vehicleId,
    uid,
    deviceId: o.deviceId || null,
    path: path === "none" ? null : path,
    requestId: q.id,
    phase: "active",
    startedAt: now,
    startDeadline: path === "wifi" ? addSec(now, cfg.wifiUnreachableSec) : null,
    startPending: path === "wifi",
    startDeliveredAt: null,
    startMissCounted: false,
    returnAcceptedAt: null,
    returnMethod: null,
    returnStationId: null,
    resultDeadline: null,
    result: null,
    resultReceivedAt: null,
    report: "none",
    reportDeadline: null,
    reportExtended: false,
    reportRecordOnly: false,
    settlement: null,
  };
  b.uses[u.id] = u;
  plan.put("uses", u);
  q.status = "confirmed"; q.answer = answer || null; q.useId = u.id; q.closedAt = now;
  plan.put("rentalRequests", q);
  if (res) { res.status = "used"; res.endedAt = now; plan.put("reservations", res); }
  o.cur = { reservationId: null, requestId: null, useId: u.id };

  let addMarks = {};
  if (reason === "abnormal" || o.pendingAbnormal) {
    // 異常判定の確認に「問題なさそう」「答えなかった」、または確認を出す前に確認待ちの異常判定ができていた → 点検候補
    if (!o.marks.candidate) {
      const ticketId = openTicket(w, "candidate", "precheck_abnormal", { resultId: abnormalId, useId: u.id });
      addMarks = { candidate: { since: now, ticketId, resultId: abnormalId } };
    }
  }
  o.pendingAbnormal = null;
  transition(w, {
    from: [STATUS.AVAILABLE, STATUS.RESERVED], to: STATUS.IN_USE, trigger: "rental_confirmed", actor: ACTOR.RIDER,
    addMarks, refs: { reservationId: res ? res.id : null, useId: u.id, resultId: abnormalId },
  });
  record(u.id);

  const out = { useId: u.id };
  if (path === "ble") {
    out.startcmd = hooks.bleCmd(u.id);
    if (out.startcmd) o.unreachableCount = 0; // ナンスが来た（デバイスの状態を読めた）のでやり取りできた
  } else if (path === "wifi" && b.device) {
    b.device.cur = { useId: u.id, phase: "active", startDelivered: false };
    plan.put("devices", b.device);
  }
  plan.put("vehicleOps", o);
  return out;
}
const confirmResponse = (q, startcmd) => (q.status === "cancelled" ? { cancelled: true } : { useId: q.useId, startcmd: startcmd ?? null });

// --- 5.7 startReturn --------------------------------------------------------
/**
 * @param {object} u 利用1回（本人のもの）
 * @param {object} input { method, stationId, reason }
 * @param {{bleCmd:(useId:string)=>string|null}} hooks 返却の指示を作る（BLE 版の normal）
 */
function decideReturn(w, u, input, hooks) {
  const { b, now, cfg, plan } = w;
  const o = b.ops;
  if (u.phase === "returned") return returnResponse(u, hooks && u.path === "ble" && u.returnMethod === "normal" ? hooks.bleCmd(u.id) : null);
  if (o.cur.useId !== u.id || o.status !== STATUS.IN_USE) precondition("not_allowed_state");
  u.phase = "returned";
  u.returnAcceptedAt = now;
  u.returnMethod = input.method;
  u.returnStationId = input.stationId;
  u.returnReason = input.method === "form" ? input.reason || "" : null;
  u.resultDeadline = addSec(now, cfg.resultWaitSec);
  u.result = "waiting";
  // 精算（模擬）：利用の長さ（分、切り上げ）。料金の式は資料38（T38）で決めるまで null
  u.settlement = { minutes: Math.max(1, Math.ceil((ms(now) - ms(u.startedAt)) / 60000)), yen: null };
  plan.put("uses", u);
  o.stationId = input.stationId;
  syncVehicle(w); // 状態は利用中のまま。rentableAt を結果を待つ締め切りに
  let returncmd = null;
  if (u.path === "ble" && input.method === "normal") returncmd = hooks.bleCmd(u.id);
  if (u.path === "wifi" && b.device && b.device.cur && b.device.cur.useId === u.id) {
    b.device.cur = { ...b.device.cur, phase: "returning" };
    plan.put("devices", b.device);
  }
  return returnResponse(u, returncmd);
}
const returnResponse = (u, returncmd) => ({
  returnAcceptedAt: iso(u.returnAcceptedAt),
  resultDeadline: iso(u.resultDeadline),
  settlement: u.settlement,
  returncmd: returncmd ?? null,
});

module.exports = {
  pathOf, confirmReason, confirmOf, refreshConfirm,
  decideReserve, reserveResponse, decideCancel,
  decideRequest, requestResponse, decideUnreachable,
  decideConfirm, confirmResponse, decideReturn, returnResponse,
};
