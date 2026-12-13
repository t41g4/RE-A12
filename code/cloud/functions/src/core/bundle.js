// 車両のまとまり（bundle）の形（資料29 4.3）
// io/bundle.js が Firestore から読んで作る。テストではここの makeBundle で直接作る。
"use strict";

/**
 * @param {object} p
 * @param {string} p.vehicleId
 * @param {object} p.vehicle       vehicles の文書（id 付き）
 * @param {object} p.ops           vehicleOps の文書（id 付き）
 * @param {object[]} [p.reservations] 読んだ予約（今の予約と、入力で指された予約）
 * @param {object[]} [p.requests]     読んだ申し込み
 * @param {object[]} [p.uses]         読んだ利用1回（今の利用1回と、結果・入力で指された利用1回）
 * @param {object|null} [p.device]    付いているデバイス
 * @param {object|null} [p.beat]      deviceBeats
 * @param {object[]} [p.tickets]      開いている（open・working）チケット
 */
function makeBundle(p) {
  const byId = (list) => Object.fromEntries((list || []).filter(Boolean).map((d) => [d.id, d]));
  const b = {
    vehicleId: p.vehicleId,
    vehicle: p.vehicle,
    ops: p.ops,
    reservations: byId(p.reservations),
    requests: byId(p.requests),
    uses: byId(p.uses),
    device: p.device || null,
    beat: p.beat || null,
    tickets: [...(p.tickets || [])],
  };
  b.ops.cur = b.ops.cur || { reservationId: null, requestId: null, useId: null };
  b.ops.marks = b.ops.marks || {};
  // 今の予約・申し込み・利用1回は、vehicleOps.cur の番号から引く（cur を書き換えればついてくる）
  Object.defineProperty(b, "reservation", { get() { return b.reservations[b.ops.cur.reservationId] || null; } });
  Object.defineProperty(b, "request", { get() { return b.requests[b.ops.cur.requestId] || null; } });
  Object.defineProperty(b, "use", { get() { return b.uses[b.ops.cur.useId] || null; } });
  return b;
}

module.exports = { makeBundle };
