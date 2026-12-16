// 状態の移り変わりと印の付け外し（資料29 4.5、資料24 4.3・10章）
// vehicles（利用者用）・vehicleOps（整備の担当用）・events（履歴）は、ここだけで一緒に書く。
"use strict";

const { STATUS, MARKS, ALLOWED_TRANSITIONS } = require("./codes");
const { closeTickets, openOf } = require("./tickets");
const { precondition } = require("../errors");

const allowed = (from, to) => from === to || ALLOWED_TRANSITIONS.some(([f, t]) => f === from && t === to);

/** markList を marks から作り直す（並びは資料25 4.2） */
function markListOf(marks) {
  return Object.keys(MARKS).filter((k) => marks && marks[k]).map((k) => MARKS[k]);
}

/**
 * 利用者用の文書（vehicles）を vehicleOps に合わせる（資料29 4.5 の表）
 * rentable：貸出できる状態のときだけ true（ダミー車両はいつも false）
 * rentableAt：予約中は予約の期限、返却のあと結果を待つ間は結果を待つ締め切り
 */
function syncVehicle(w) {
  const { b, now, plan } = w;
  const o = b.ops;
  let rentableAt = null;
  if (o.status === STATUS.RESERVED && b.reservation && b.reservation.status === "active") {
    rentableAt = b.reservation.expiresAt;
  } else if (o.status === STATUS.IN_USE && b.use && b.use.phase === "returned" && b.use.result === "waiting") {
    rentableAt = b.use.resultDeadline;
  }
  b.vehicle.rentable = o.status === STATUS.AVAILABLE && !b.vehicle.dummy;
  b.vehicle.rentableAt = rentableAt;
  b.vehicle.stationId = o.stationId;
  b.vehicle.updatedAt = now;
  o.updatedAt = now;
  plan.put("vehicles", b.vehicle);
  plan.put("vehicleOps", b.ops);
}

/**
 * 状態を移し、印を付け外しし、履歴を1件書く
 * @param {object} w 作業場
 * @param {object} t
 * @param {string|string[]} t.from  今の状態がこれでなければ not_allowed_state で止める
 * @param {string} t.to
 * @param {string} t.trigger        きっかけ（資料25 4.14）
 * @param {object} t.actor          誰が（資料25 3.12）
 * @param {object} [t.addMarks]     { candidate: {...}, ... }。すでにある印はそのまま
 * @param {string[]} [t.removeMarks] [ "candidate", ... ]
 * @param {object} [t.maintReason]  要メンテにするときの理由（資料25 4.4）
 * @param {object} [t.refs]         関係する番号
 * @returns {{changed:boolean, added:string[], removed:string[]}}
 */
function transition(w, t) {
  const { b, now, plan } = w;
  const o = b.ops;
  const froms = Array.isArray(t.from) ? t.from : [t.from];
  if (!froms.includes(o.status)) precondition("not_allowed_state");
  if (!allowed(o.status, t.to)) precondition("not_allowed_state");

  const from = o.status;
  o.marks = o.marks || {};
  const added = [];
  const removed = [];

  // 点検候補の車両が要メンテになるときは、どのきっかけでも、点検候補の印を外してチケットを閉じ、
  // 点検候補になった時刻を要メンテ車両のチケットに引き継ぐ（資料24 4.6、ADR-049 の16）。
  // 呼ぶ側は、要メンテ車両のチケットを先に開いておく。
  if (t.to === STATUS.MAINT && from !== STATUS.MAINT && o.marks.candidate) {
    const since = o.marks.candidate.since ?? null;
    closeTickets(w, ["candidate"], "moved_to_maintenance", null);
    delete o.marks.candidate;
    removed.push(MARKS.candidate);
    const mt = openOf(w, "maintenance");
    if (mt && !mt.suspectedSince) {
      mt.suspectedSince = since;
      plan.put("tickets", mt);
    }
  }
  for (const [k, v] of Object.entries(t.addMarks || {})) {
    if (!MARKS[k]) throw new Error(`知らない印 ${k}`);
    if (!o.marks[k]) { o.marks[k] = v; added.push(MARKS[k]); }
  }
  for (const k of t.removeMarks || []) {
    if (!MARKS[k]) throw new Error(`知らない印 ${k}`);
    if (o.marks[k]) { delete o.marks[k]; removed.push(MARKS[k]); }
  }
  o.markList = markListOf(o.marks);

  if (t.to !== from) {
    o.status = t.to;
    o.statusSince = now;
  }
  if (t.to === STATUS.MAINT) {
    if (t.maintReason) o.maintReason = t.maintReason;
  } else {
    o.maintReason = null;
  }

  // t.always：状態も印も変わらなくても履歴を書く（申告「異常を感じた」で確認待ちにしたときなど）
  const changed = t.to !== from || added.length > 0 || removed.length > 0 || !!t.always;
  syncVehicle(w);
  if (changed) {
    const r = t.refs || {};
    plan.put("events", {
      id: w.newId("events"),
      vehicleId: b.vehicleId,
      at: now,
      from,
      to: t.to,
      marksAdded: added,
      marksRemoved: removed,
      trigger: t.trigger,
      actor: { ...t.actor },
      refs: {
        reservationId: r.reservationId ?? null,
        useId: r.useId ?? null,
        resultId: r.resultId ?? null,
        ticketId: r.ticketId ?? null,
        inspectionId: r.inspectionId ?? null,
      },
    });
  }
  return { changed, added, removed };
}

/** 状態はそのままで印だけを付け外しする（どの状態でもよい。資料24 10章の終わり） */
function changeMarks(w, t) {
  return transition(w, { ...t, from: w.b.ops.status, to: w.b.ops.status });
}

module.exports = { transition, changeMarks, syncVehicle, markListOf, allowed };
