// 通しのテスト：管理Web の操作（E7）、同時の操作（E8）、2回呼ばれたとき（E9）、役割（E2）、そのほかの境目
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { makeWorld, checkConsistent } = require("../helpers/world");
const { requireRole } = require("../../src/auth");

/** 返却して中度判定を受け取り、点検候補にする（ADR-049） */
async function toCandidate(W) {
  const { fn, call, NONCE } = W;
  const q = await call(fn.requestRental, W.rider, { vehicleId: "V-0001" });
  const c = await call(fn.confirmRental, W.rider, { requestId: q.requestId, nonce: NONCE });
  await call(fn.startReturn, W.rider, { useId: c.useId, method: "normal", stationId: "ST-01", nonce: NONCE });
  await call(fn.relayResults, W.rider, { scene: "return", useId: c.useId, results: [W.makeResult("DEV-0001", c.useId, "M")], nonce: NONCE });
  return c.useId;
}

async function toMaint(W) {
  const { fn, call, NONCE } = W;
  const q = await call(fn.requestRental, W.rider, { vehicleId: "V-0001" });
  const c = await call(fn.confirmRental, W.rider, { requestId: q.requestId, nonce: NONCE });
  await call(fn.startReturn, W.rider, { useId: c.useId, method: "normal", stationId: "ST-01", nonce: NONCE });
  await call(fn.relayResults, W.rider, { scene: "return", useId: c.useId, results: [W.makeResult("DEV-0001", c.useId, "A")], nonce: NONCE });
  return c.useId;
}

test("E7：点検中にする → 解除 → すぐ貸出できる。点検結果・履歴・誰が残る", async () => {
  const W = makeWorld();
  const { fn, call } = W;
  await toMaint(W);
  const s = await call(fn.startInspection, W.staff, { vehicleId: "V-0001" });
  assert.deepEqual(s, { status: "inspecting" });
  assert.equal(W.openTickets("V-0001")[0].state, "working");
  assert.deepEqual(await call(fn.startInspection, W.staff, { vehicleId: "V-0001" }), { status: "inspecting" }, "2回目は何もしない");

  await assert.rejects(call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", stationId: "ST-01", memo: "" }), { reason: "mount_not_checked", field: "mountChecked" });
  const r = await call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", mountChecked: true, stationId: "ST-01", memo: "  前輪を交換  " });
  assert.deepEqual(r, { status: "available" });
  const o = W.ops("V-0001");
  assert.equal(o.status, "available");
  assert.equal(W.veh("V-0001").rentable, true);
  assert.equal(o.lastInspection.byName, "整備A");
  assert.ok(o.lastResolvedAt);
  const ins = W.db.all("inspections")[0];
  assert.deepEqual([ins.kind, ins.result, ins.falseAlarm, ins.stationId, ins.memo, ins.by.uid, ins.by.name], ["resolve", "puncture", false, "ST-01", "前輪を交換", "staff-1", "整備A"]);
  assert.equal(ins.ticketIds.length, 1);
  const tk = W.tickets("V-0001")[0];
  assert.deepEqual([tk.state, tk.closeReason, tk.closedBy.name, tk.refs.inspectionId], ["closed", "resolved", "整備A", ins.id]);
  const ev = W.events("V-0001").find((e) => e.trigger === "resolved");
  assert.deepEqual([ev.from, ev.to, ev.actor.kind, ev.actor.name], ["inspecting", "available", "staff", "整備A"]);
  // 利用者の操作は uid を残さない（N-E5）
  assert.ok(W.events("V-0001").filter((e) => e.actor.kind === "rider").every((e) => e.actor.uid === null));
  // 2回目の解除は not_allowed_state（2人目の入力を黙って捨てない）
  await assert.rejects(call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", mountChecked: true, stationId: "ST-01", memo: "" }), { reason: "not_allowed_state" });
  checkConsistent(W);
});

test("解除で戻したステーション（ADR-056）：車両の stationId が変わり、点検結果に残る。表示用・ないステーションは station_not_found", async () => {
  const W = makeWorld();
  const { fn, call } = W;
  await toMaint(W); // ST-01 に返却した
  await call(fn.startInspection, W.staff, { vehicleId: "V-0001" }); // 拠点へ運んだ
  assert.equal(W.ops("V-0001").stationId, "ST-01");

  // 入力の形：なし・形が違う → bad_input
  await assert.rejects(call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", mountChecked: true, memo: "" }), { reason: "bad_input", field: "stationId" });
  await assert.rejects(call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", mountChecked: true, stationId: "駅前", memo: "" }), { reason: "bad_input", field: "stationId" });
  // ない・表示用 → not-found（station_not_found）。何も書かない
  await assert.rejects(call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", mountChecked: true, stationId: "ST-99", memo: "" }), { code: "not-found", reason: "station_not_found" });
  await assert.rejects(call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", mountChecked: true, stationId: "ST-03", memo: "" }), { code: "not-found", reason: "station_not_found" });
  assert.equal(W.ops("V-0001").status, "inspecting");
  assert.equal(W.db.all("inspections").length, 0);

  // 別のステーションへ戻して解除
  await call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", mountChecked: true, stationId: "ST-02", memo: "" });
  assert.equal(W.ops("V-0001").stationId, "ST-02");
  assert.equal(W.veh("V-0001").stationId, "ST-02", "利用者用の文書（マップ）にも写す");
  assert.equal(W.veh("V-0001").rentable, true);
  assert.equal(W.db.all("inspections")[0].stationId, "ST-02");
  checkConsistent(W);

  // 状態が合わないときは、ステーションより先に not_allowed_state（資料29 5.11 の順）
  await assert.rejects(call(fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "puncture", mountChecked: true, stationId: "ST-99", memo: "" }), { reason: "not_allowed_state" });
});

test("誤検知の記録：点検結果「誤検知」で falseAlarm が付く。解除より前の利用の結果は記録だけ", async () => {
  const W = makeWorld();
  const useId = await toMaint(W);
  await W.call(W.fn.resolveInspection, W.staff, { vehicleId: "V-0001", result: "false_alarm", mountChecked: true, stationId: "ST-01", memo: "" });
  assert.equal(W.db.all("inspections")[0].falseAlarm, true);
  // 同じ利用1回の別の結果（通し番号が違う）が今ごろ届いても、直した車両をまた止めない（K-074）
  W.advance(60);
  await W.call(W.fn.relayResults, W.rider, { scene: "return", useId, results: [W.makeResult("DEV-0001", useId, "A")], nonce: W.NONCE });
  assert.equal(W.ops("V-0001").status, "available");
  const late = W.db.all("results").find((x) => x.seq === 101);
  assert.deepEqual([late.timing, late.handling], ["before_resolve", "record_only"]);
});

test("点検候補の点検結果・デバイスの整備（取り付け直し・交換）", async () => {
  const W = makeWorld();
  const { fn, call } = W;
  const useId = await toCandidate(W);
  await call(fn.answerReport, W.rider, { useId, answer: "not_felt" });
  await assert.rejects(call(fn.recordDeviceService, W.staff, { vehicleId: "V-0001", serviceType: "reattach", memo: "" }), { reason: "not_allowed_state" });
  const r = await call(fn.recordCandidateInspection, W.staff, { vehicleId: "V-0001", result: "no_issue", memo: "" });
  assert.deepEqual(r, { status: "available" });
  assert.deepEqual(W.ops("V-0001").markList, []);
  assert.equal(W.db.all("inspections")[0].stationId, null, "点検候補の点検ではステーションを選ばない（ADR-056）");
  assert.equal(W.openTickets("V-0001").length, 0);

  // デバイスの不調を付けてから交換
  W.db.data.vehicleOps["V-0001"].marks = { deviceFault: { since: new Date(), ticketId: null, reason: "boot" } };
  W.db.data.vehicleOps["V-0001"].markList = ["device_fault"];
  await assert.rejects(call(fn.recordDeviceService, W.staff, { vehicleId: "V-0001", serviceType: "replace", newDeviceId: "DEV-0099", memo: "" }), { reason: "device_unknown", field: "newDeviceId" });
  await assert.rejects(call(fn.recordDeviceService, W.staff, { vehicleId: "V-0001", serviceType: "replace", newDeviceId: "DEV-0004", memo: "" }), { reason: "device_revoked" });
  await assert.rejects(call(fn.recordDeviceService, W.staff, { vehicleId: "V-0001", serviceType: "replace", newDeviceId: "DEV-0001", memo: "" }), { reason: "same_device" });
  await assert.rejects(call(fn.recordDeviceService, W.staff, { vehicleId: "V-0001", serviceType: "replace", newDeviceId: "DEV-0002", memo: "" }), { reason: "device_in_use" });
  await assert.rejects(call(fn.recordDeviceService, W.staff, { vehicleId: "V-0001", serviceType: "replace", memo: "" }), { reason: "bad_input", field: "newDeviceId" });
  const s = await call(fn.recordDeviceService, W.staff, { vehicleId: "V-0001", serviceType: "replace", newDeviceId: "DEV-0003", memo: "交換" });
  assert.deepEqual(s, { status: "available" });
  const o = W.ops("V-0001");
  assert.deepEqual([o.deviceId, o.path, o.markList, o.unreachableCount], ["DEV-0003", "ble", [], 0]);
  assert.equal(W.db.doc("devices", "DEV-0001").vehicleId, null);
  assert.equal(W.db.doc("devices", "DEV-0003").vehicleId, "V-0001");
  const ins = W.db.all("inspections").find((x) => x.kind === "device_service");
  assert.deepEqual([ins.serviceType, ins.oldDeviceId, ins.newDeviceId], ["replace", "DEV-0001", "DEV-0003"]);
  checkConsistent(W);
});

test("E8：2人が同時に同じ車両を予約しても1人だけ通る", async () => {
  const W = makeWorld();
  const out = await Promise.allSettled([
    W.call(W.fn.reserve, W.rider, { vehicleId: "V-0003" }),
    W.call(W.fn.reserve, W.rider2, { vehicleId: "V-0003" }),
  ]);
  assert.equal(out.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(out.find((x) => x.status === "rejected").reason.reason, "not_available");
  assert.ok(W.db.txRetries >= 1, "偽の Firestore がやり直した");
  assert.equal(W.db.all("reservations").length, 1);
});

test("E9：2回呼ばれたとき（予約・取り消し・申し込み）。1人1台", async () => {
  const W = makeWorld();
  const { fn, call } = W;
  const a = await call(fn.reserve, W.rider, { vehicleId: "V-0003" });
  const b = await call(fn.reserve, W.rider, { vehicleId: "V-0003" });
  assert.equal(a.reservationId, b.reservationId);
  await assert.rejects(call(fn.reserve, W.rider, { vehicleId: "V-0001" }), { reason: "already_active" });
  await assert.rejects(call(fn.cancelReservation, W.rider2, { reservationId: a.reservationId }), { reason: "reservation_not_found" });
  assert.deepEqual(await call(fn.cancelReservation, W.rider, { reservationId: a.reservationId }), { cancelled: true });
  assert.deepEqual(await call(fn.cancelReservation, W.rider, { reservationId: a.reservationId }), { cancelled: true });
  assert.equal(W.ops("V-0003").status, "available");
  const q1 = await call(fn.requestRental, W.rider, { vehicleId: "V-0003" });
  const q2 = await call(fn.requestRental, W.rider, { vehicleId: "V-0003" });
  assert.equal(q1.requestId, q2.requestId);
  assert.deepEqual(q1.confirm, { state: "needed", reason: "unreachable" }, "デバイスが付いていない車両");
  await assert.rejects(call(fn.requestRental, W.rider2, { vehicleId: "V-0003" }), { reason: "not_available" }, "先の人の申し込みが開いている");
  await assert.rejects(call(fn.reserve, W.rider, { vehicleId: "V-9001" }), { reason: "not_available" }, "ダミー車両");
  await assert.rejects(call(fn.reserve, W.rider, { vehicleId: "V-0999" }), { reason: "vehicle_not_found" });
  await assert.rejects(call(fn.reserve, W.rider, { vehicleId: "bike1" }), { code: "invalid-argument", reason: "bad_input", field: "vehicleId" });
  checkConsistent(W);
});

test("予約の期限切れ・申し込みの期限切れ（見回り）。ちょうど締め切りで過ぎた扱い", async () => {
  const W = makeWorld();
  const r = await W.call(W.fn.reserve, W.rider, { vehicleId: "V-0003" });
  W.advance(599);
  await W.sweep();
  assert.equal(W.ops("V-0003").status, "reserved");
  W.advance(1);
  const sw = await W.sweep();
  assert.equal(sw.vehicles, 1);
  assert.equal(W.ops("V-0003").status, "available");
  const res = W.db.doc("reservations", r.reservationId);
  assert.equal(res.status, "expired");
  assert.equal(res.endedAt.getTime(), res.expiresAt.getTime(), "締め切りの時刻で書く");
  const q = await W.call(W.fn.requestRental, W.rider, { vehicleId: "V-0003" });
  W.advance(300);
  await W.sweep();
  assert.equal(W.db.doc("rentalRequests", q.requestId).status, "expired");
  await assert.rejects(W.call(W.fn.confirmRental, W.rider, { requestId: q.requestId, answer: "ok" }), { reason: "request_closed" });
  checkConsistent(W);
});

test("E2：役割の確かめ（ログインなし・役割なし・違う役割）", () => {
  const RIDER = ["rider"];
  const STAFF = ["staff", "admin"];
  assert.throws(() => requireRole(undefined, RIDER), { code: "unauthenticated" });
  assert.throws(() => requireRole({ uid: "x", token: {} }, RIDER), { code: "permission-denied", reason: "role" });
  assert.throws(() => requireRole({ uid: "x", token: { role: "rider" } }, STAFF), { code: "permission-denied" });
  assert.throws(() => requireRole({ uid: "x", token: { role: "viewer" } }, STAFF), { code: "permission-denied" });
  assert.deepEqual(requireRole({ uid: "x", token: { role: "admin", name: "管理者" } }, STAFF), { uid: "x", role: "admin", name: "管理者" });
  assert.equal(requireRole({ uid: "x", token: { role: "staff" } }, STAFF).name, "名前なし");
});
