// 利用者（デモアプリ）の関数（資料29 5.1〜5.9、資料24 6章、資料20 7章）
// どの関数も：役割（index.js）→ 入力 → トランザクション（読む → 期限を当てる → 判断 → 書く）→ 返事
"use strict";

const { validate } = require("../core/validate");
const R = require("../core/rental");
const { decideStartAnswer, decideAnswer } = require("../core/report");
const { cmdValue } = require("../crypto");
const { ms, iso } = require("../core/work");
const { settle } = require("../core/settle");
const { readDoc, queryDocs, readBundle } = require("../io/firestore");
const { runTx, settledWork, readOwn, finish } = require("./common");
const { RejectError, preParse, idFor, acceptDecide, recordReject } = require("./accept");
const { badInput, precondition, notFound } = require("../errors");

/** 同じ人のほかの有効な予約・利用中の利用1回を探す（1人1台。ADR-070） */
async function activeOf(tx, deps, uid, now) {
  const db = deps.db;
  const res = (await queryDocs(tx, db.collection("reservations").where("uid", "==", uid).where("status", "==", "active")))
    .filter((r) => ms(r.expiresAt) > ms(now));
  const uses = await queryDocs(tx, db.collection("uses").where("uid", "==", uid).where("phase", "==", "active"));
  return { res, uses };
}

/** BLE の指示の値を作る部品（失効したデバイスには作らない。資料29 7.3） */
const bleCmd = (deps, device, t, nonce) => (id) => {
  if (!device || device.revoked || !nonce) return null;
  return cmdValue(deps.master(), device.id, device.keyVersion, t, id, nonce);
};

// 5.1 ------------------------------------------------------------------------
async function reserve(deps, who, data) {
  const input = validate.reserve(data);
  return runTx(deps, async (tx, k) => {
    const act = await activeOf(tx, deps, who.uid, k.now);
    const same = act.res.find((r) => r.vehicleId === input.vehicleId);
    if (same) return R.reserveResponse(same); // 2回目
    if (act.res.length || act.uses.length) precondition("already_active");
    const w = await settledWork(tx, deps, k, input.vehicleId, {});
    return finish(tx, deps, w, R.decideReserve(w, who.uid));
  });
}

// 5.2 ------------------------------------------------------------------------
async function cancelReservation(deps, who, data) {
  const input = validate.cancelReservation(data);
  return runTx(deps, async (tx, k) => {
    const r = await readOwn(tx, deps, "reservations", input.reservationId, who.uid, "reservation_not_found");
    const w = await settledWork(tx, deps, k, r.vehicleId, { reservationIds: [r.id] });
    return finish(tx, deps, w, R.decideCancel(w, w.b.reservations[r.id]));
  });
}

// 5.3 ------------------------------------------------------------------------
async function requestRental(deps, who, data) {
  const input = validate.requestRental(data);
  return runTx(deps, async (tx, k) => {
    const db = deps.db;
    const open = (await queryDocs(tx, db.collection("rentalRequests")
      .where("uid", "==", who.uid).where("vehicleId", "==", input.vehicleId).where("status", "==", "open")))
      .filter((q) => ms(q.expiresAt) > ms(k.now));
    if (open.length) return R.requestResponse(open[0]); // 2回目
    const act = await activeOf(tx, deps, who.uid, k.now);
    if (act.res.some((r) => r.vehicleId !== input.vehicleId) || act.uses.length) precondition("already_active");
    const w = await settledWork(tx, deps, k, input.vehicleId, {
      beat: true, reservationIds: input.reservationId ? [input.reservationId] : [],
    });
    return finish(tx, deps, w, R.decideRequest(w, who.uid, input));
  });
}

// 5.4 ------------------------------------------------------------------------
async function relayResults(deps, who, data) {
  const input = validate.relayResults(data);
  const { p, useId: resultUse } = preParse(input.item);
  try {
    return await runTx(deps, async (tx, k) => {
      const db = deps.db;
      const own = input.scene === "rental"
        ? await readOwn(tx, deps, "rentalRequests", input.requestId, who.uid, "request_not_found")
        : await readOwn(tx, deps, "uses", input.useId, who.uid, "use_not_found");
      // デバイスが付いていない車両でも読めるよう、readBundle を直接使う（デバイスがなければ受け取らない）
      const b = await readBundle(tx, db, own.vehicleId, {
        device: true,
        requestIds: input.requestId ? [input.requestId] : [],
        useIds: [input.useId, resultUse].filter(Boolean),
      });
      if (!b) notFound("vehicle_not_found");
      const device = b.device;
      const id = device ? idFor(p, device.id, input.item) : null;
      const existing = id ? await readDoc(tx, db, "results", id) : null;

      const w = k.work(b);
      settle(w);
      const q = input.scene === "rental" ? b.requests[input.requestId] : null;
      if (q && q.status !== "open") precondition("request_closed");

      const out = acceptDecide(w, deps.master(), {
        item: input.item, p, id, device, existing, use: resultUse ? b.uses[resultUse] || null : null,
        via: "ble", scene: input.scene, mixed: false,
      }, deps.log);

      // やり取りできたので、続けてやり取りできなかった回数を0に（FR-C16②）。最後にやり取りした時刻（60秒ごと）
      const o = b.ops;
      o.unreachableCount = 0;
      if (!o.lastContactAt || ms(k.now) - ms(o.lastContactAt) >= k.cfg.contactWriteSec * 1000) o.lastContactAt = k.now;
      w.plan.put("vehicleOps", o);

      const resp = { acked: [out.id], ackcmd: cmdValue(deps.master(), device.id, device.keyVersion, "ack", out.id, input.nonce) };
      if (q) resp.confirm = R.refreshConfirm(w, q);
      return finish(tx, deps, w, resp);
    });
  } catch (e) {
    if (e instanceof RejectError) {
      await recordReject(deps, e, { via: "ble", uid: who.uid });
      precondition("bad_signature");
    }
    throw e;
  }
}

// 5.5 ------------------------------------------------------------------------
async function reportDeviceUnreachable(deps, who, data) {
  const input = validate.reportDeviceUnreachable(data);
  return runTx(deps, async (tx, k) => {
    if (input.scene === "return") {
      await readOwn(tx, deps, "uses", input.useId, who.uid, "use_not_found");
      deps.log("返却のときにデバイスとつながらなかった", { useId: input.useId }); // 数えない（FR-C16 は貸出のときだけ）
      return { confirm: null };
    }
    const q0 = await readOwn(tx, deps, "rentalRequests", input.requestId, who.uid, "request_not_found");
    const w = await settledWork(tx, deps, k, q0.vehicleId, { requestIds: [q0.id] });
    const q = w.b.requests[q0.id];
    if (q.status !== "open") precondition("request_closed");
    return finish(tx, deps, w, { confirm: R.decideUnreachable(w, q) });
  });
}

// 5.6 ------------------------------------------------------------------------
async function confirmRental(deps, who, data) {
  const input = validate.confirmRental(data);
  return runTx(deps, async (tx, k) => {
    const q0 = await readOwn(tx, deps, "rentalRequests", input.requestId, who.uid, "request_not_found");
    const w = await settledWork(tx, deps, k, q0.vehicleId, { device: true, requestIds: [q0.id], useIds: q0.useId ? [q0.useId] : [] });
    const q = w.b.requests[q0.id];
    const path = R.pathOf(w.b);
    // BLE 版はナンスが要る。ただし、つながらなかった知らせを受けた申し込みはナンスを読めないので、なしで貸す（利用開始の指示なし）
    if (path === "ble" && !input.nonce && !q.unreachableReported && q.status === "open") badInput("nonce");
    const hooks = { bleCmd: bleCmd(deps, w.b.device, "start", input.nonce) };
    if (q.status === "confirmed") {
      // 2回目：同じ利用1回の番号。BLE 版の利用開始の指示は今回のナンスで作り直す
      const u = w.b.uses[q.useId];
      return finish(tx, deps, w, { useId: q.useId, startcmd: u && u.path === "ble" ? hooks.bleCmd(q.useId) : null });
    }
    if (q.status !== "open") precondition("request_closed");
    const out = R.decideConfirm(w, who.uid, q, input.answer, hooks);
    if (!out.cancelled && path === "ble" && !out.startcmd) deps.log("失効したデバイスの車両を貸し出した（利用開始の指示なし）", { vehicleId: w.b.vehicleId });
    return finish(tx, deps, w, out.cancelled ? { cancelled: true } : { useId: out.useId, startcmd: out.startcmd ?? null });
  });
}

// 5.7 ------------------------------------------------------------------------
async function startReturn(deps, who, data) {
  const input = validate.startReturn(data);
  return runTx(deps, async (tx, k) => {
    const u0 = await readOwn(tx, deps, "uses", input.useId, who.uid, "use_not_found");
    const station = await readDoc(tx, deps.db, "stations", input.stationId);
    const w = await settledWork(tx, deps, k, u0.vehicleId, { device: true, useIds: [u0.id] });
    if (!station) badInput("stationId");
    const u = w.b.uses[u0.id];
    // BLE 版の normal でナンスがない（デバイスにつながらなかった）ときは、返却の指示を作らずに受け付ける（資料20 4.4）
    const hooks = { bleCmd: bleCmd(deps, w.b.device, "return", input.nonce) };
    return finish(tx, deps, w, R.decideReturn(w, u, input, hooks));
  });
}

// 5.7a -----------------------------------------------------------------------
/**
 * 返却のあと、結果を待つ締め切りを過ぎたらアプリが呼ぶ。期限を当てて、結果と申告の様子を返す（ADR-054）。
 * 見回り（1分ごと）を待たずに「届かなかった」と申告を決めるため
 */
async function checkReturn(deps, who, data) {
  const input = validate.checkReturn(data);
  return runTx(deps, async (tx, k) => {
    const u0 = await readOwn(tx, deps, "uses", input.useId, who.uid, "use_not_found");
    const w = await settledWork(tx, deps, k, u0.vehicleId, { useIds: [u0.id] });
    const u = w.b.uses[u0.id];
    return finish(tx, deps, w, {
      result: u.result ?? null,
      report: u.report || "none",
      reportDeadline: u.report === "open" ? iso(u.reportDeadline) : null,
    });
  });
}

// 5.8 ------------------------------------------------------------------------
async function startReportAnswer(deps, who, data) {
  const input = validate.startReportAnswer(data);
  return runTx(deps, async (tx, k) => {
    const u0 = await readOwn(tx, deps, "uses", input.useId, who.uid, "use_not_found");
    const w = await settledWork(tx, deps, k, u0.vehicleId, { useIds: [u0.id] });
    return finish(tx, deps, w, decideStartAnswer(w, w.b.uses[u0.id]));
  });
}

// 5.9 ------------------------------------------------------------------------
async function answerReport(deps, who, data) {
  const input = validate.answerReport(data);
  return runTx(deps, async (tx, k) => {
    const u0 = await readOwn(tx, deps, "uses", input.useId, who.uid, "use_not_found");
    const a = await readDoc(tx, deps.db, "answers", `${u0.id}_report`);
    const w = await settledWork(tx, deps, k, u0.vehicleId, { useIds: [u0.id] });
    return finish(tx, deps, w, decideAnswer(w, w.b.uses[u0.id], a, input.answer));
  });
}

module.exports = {
  reserve, cancelReservation, requestRental, relayResults, reportDeviceUnreachable,
  confirmRental, startReturn, checkReturn, startReportAnswer, answerReport,
};
