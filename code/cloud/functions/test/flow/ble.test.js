// 通しのテスト：BLE 版（資料29 8.2 E3・E4・E5・E6・E10 を偽の Firestore で）
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { makeWorld, checkConsistent } = require("../helpers/world");

/** 予約 → 申し込み → 確定 → 返却まで進めて、利用1回の番号を返す */
async function rideBle(W, who = W.rider) {
  const { fn, call, NONCE } = W;
  const r = await call(fn.reserve, who, { vehicleId: "V-0001" });
  const q = await call(fn.requestRental, who, { vehicleId: "V-0001", reservationId: r.reservationId });
  assert.equal(q.path, "ble");
  assert.equal(q.deviceId, "DEV-0001");
  assert.equal(q.confirm.state, "after_relay");
  const c = await call(fn.confirmRental, who, { requestId: q.requestId, nonce: NONCE });
  assert.ok(W.cmdOk("DEV-0001", "start", c.useId, NONCE, c.startcmd), "利用開始の指示の印");
  W.advance(600);
  const ret = await call(fn.startReturn, who, { useId: c.useId, method: "normal", stationId: "ST-02", nonce: NONCE });
  assert.ok(W.cmdOk("DEV-0001", "return", c.useId, NONCE, ret.returncmd), "返却の指示の印");
  return { useId: c.useId, ret, requestId: q.requestId };
}

test("E5（BLE）：予約→貸出→返却→異常判定→申告「異常は感じなかった」→点検候補", async () => {
  const W = makeWorld();
  const { fn, call, NONCE } = W;
  const { useId, ret } = await rideBle(W);
  assert.equal(ret.settlement.minutes, 10);
  assert.equal(W.ops("V-0001").status, "in_use", "返却のあとも結果を待つ間は利用中（BR-07①）");
  assert.equal(W.veh("V-0001").rentable, false);
  assert.equal(W.veh("V-0001").stationId, "ST-02");
  assert.ok(W.veh("V-0001").rentableAt, "結果を待つ締め切りが出る");
  checkConsistent(W);

  // 結果（異常判定）の中継
  W.advance(5);
  const item = W.makeResult("DEV-0001", useId, "A");
  const rel = await call(fn.relayResults, W.rider, { scene: "return", useId, results: [item], nonce: NONCE });
  assert.deepEqual(rel.acked, ["DEV-0001-100"]);
  assert.ok(W.cmdOk("DEV-0001", "ack", "DEV-0001-100", NONCE, rel.ackcmd));
  // 完了の条件1：異常判定を受け取ると要メンテになり、予約・貸出の対象から外れる
  const o = W.ops("V-0001");
  assert.equal(o.status, "maintenance_required");
  assert.equal(o.maintReason.kind, "abnormal");
  assert.equal(W.veh("V-0001").rentable, false);
  await assert.rejects(call(fn.reserve, W.rider2, { vehicleId: "V-0001" }), { reason: "not_available" });
  await assert.rejects(call(fn.requestRental, W.rider2, { vehicleId: "V-0001" }), { reason: "not_available" });
  const u = W.use(useId);
  assert.equal(u.result, "received");
  assert.equal(u.report, "open");
  const tk = W.openTickets("V-0001");
  assert.equal(tk.length, 1);
  assert.deepEqual([tk[0].kind, tk[0].priority, tk[0].reasonCode], ["maintenance", "high", "abnormal_waiting"]);
  const res = W.db.doc("results", "DEV-0001-100");
  assert.deepEqual([res.timing, res.handling, res.via, res.scene, res.j], ["on_time", "applied", "ble", "return", "A"]);
  checkConsistent(W);

  // E3：同じ結果をもう一度送っても1件だけ
  const again = await call(fn.relayResults, W.rider, { scene: "return", useId, results: [item], nonce: NONCE });
  assert.deepEqual(again.acked, ["DEV-0001-100"]);
  assert.equal(W.db.all("results").length, 1);

  // 申告：操作を始めると1回だけ2分延びる
  const d0 = Date.parse(W.use(useId).reportDeadline);
  const s1 = await call(fn.startReportAnswer, W.rider, { useId });
  assert.equal(Date.parse(s1.reportDeadline) - d0, 120000);
  const s2 = await call(fn.startReportAnswer, W.rider, { useId });
  assert.equal(s2.reportDeadline, s1.reportDeadline, "2回目は延ばさない");

  const a = await call(fn.answerReport, W.rider, { useId, answer: "not_felt" });
  assert.deepEqual(a, { accepted: true });
  const o2 = W.ops("V-0001");
  assert.equal(o2.status, "available");
  assert.deepEqual(o2.markList, ["candidate"]);
  const tk2 = W.tickets("V-0001");
  assert.equal(tk2.find((t) => t.kind === "maintenance").closeReason, "moved_to_candidate");
  assert.equal(tk2.find((t) => t.kind === "candidate").state, "open");
  assert.equal(W.db.doc("answers", `${useId}_report`).answer, "not_felt");
  // 2回目の答えは変えない
  await call(fn.answerReport, W.rider, { useId, answer: "felt" });
  assert.equal(W.db.doc("answers", `${useId}_report`).answer, "not_felt");
  checkConsistent(W);
});

test("E4：印が合わない結果は受け取らず、受け取りの確認を返さない", async () => {
  const W = makeWorld();
  const { useId } = await rideBle(W);
  const bad = W.makeResult("DEV-0001", useId, "A", { badSig: true });
  await assert.rejects(W.call(W.fn.relayResults, W.rider, { scene: "return", useId, results: [bad], nonce: W.NONCE }), { reason: "bad_signature" });
  assert.equal(W.db.all("results").length, 0);
  assert.equal(W.ops("V-0001").status, "in_use");
  assert.equal(W.db.doc("devices", "DEV-0001").badSigCount, 1);
  // ほかのデバイスの正しい印の結果も、文脈のデバイスと違えば受け取らない（資料24 5.2 の5）
  const other = W.makeResult("DEV-0003", useId, "A");
  await assert.rejects(W.call(W.fn.relayResults, W.rider, { scene: "return", useId, results: [other], nonce: W.NONCE }), { reason: "bad_signature" });
});

test("申告「異常を感じた」→ 要メンテのまま、チケットの理由が変わる。締め切りを過ぎた答えは deadline_passed", async () => {
  const W = makeWorld();
  const { useId } = await rideBle(W);
  await W.call(W.fn.relayResults, W.rider, { scene: "return", useId, results: [W.makeResult("DEV-0001", useId, "A")], nonce: W.NONCE });
  await W.call(W.fn.answerReport, W.rider, { useId, answer: "felt" });
  assert.equal(W.ops("V-0001").status, "maintenance_required");
  assert.equal(W.ops("V-0001").maintReason.answer, "felt");
  assert.equal(W.openTickets("V-0001")[0].reasonCode, "abnormal_felt");

  const W2 = makeWorld();
  const r2 = await rideBle(W2);
  await W2.call(W2.fn.relayResults, W2.rider, { scene: "return", useId: r2.useId, results: [W2.makeResult("DEV-0001", r2.useId, "A")], nonce: W2.NONCE });
  W2.advance(90);
  await assert.rejects(W2.call(W2.fn.answerReport, W2.rider, { useId: r2.useId, answer: "not_felt" }), { reason: "deadline_passed" });
  // 例外で書き込みは捨てられるので、見回りで「答えなかった」になる
  await W2.sweep();
  assert.equal(W2.use(r2.useId).report, "no_answer");
  assert.equal(W2.db.doc("answers", `${r2.useId}_report`).answer, "no_answer");
  assert.equal(W2.openTickets("V-0001")[0].reasonCode, "abnormal_no_answer");
  assert.equal(W2.ops("V-0001").status, "maintenance_required");
});

test("正常判定 → 貸出できる。要観察も同じ", async () => {
  for (const j of ["N", "W"]) {
    const W = makeWorld();
    const { useId } = await rideBle(W);
    await W.call(W.fn.relayResults, W.rider, { scene: "return", useId, results: [W.makeResult("DEV-0001", useId, j)], nonce: W.NONCE });
    assert.equal(W.ops("V-0001").status, "available");
    assert.equal(W.use(useId).report, "none");
    assert.equal(W.veh("V-0001").rentable, true);
    assert.equal(W.openTickets("V-0001").length, 0);
    checkConsistent(W);
  }
});

test("E6：返却のあと結果が届かない → 見回りで印 → 予約の通知 → 貸出前の確認（not_received）→ 中継で印が外れる", async () => {
  const W = makeWorld();
  const { fn, call, NONCE } = W;
  const { useId } = await rideBle(W);
  W.advance(89);
  await W.sweep();
  assert.equal(W.ops("V-0001").status, "in_use", "締め切りの前");
  W.advance(1);
  await W.sweep();
  const o = W.ops("V-0001");
  assert.equal(o.status, "available");
  assert.deepEqual(o.markList, ["not_received"]);
  assert.equal(W.use(useId).result, "not_received");
  assert.equal(W.openTickets("V-0001").length, 0, "この印にはチケットを作らない");
  checkConsistent(W);

  const r = await call(fn.reserve, W.rider2, { vehicleId: "V-0001" });
  assert.equal(r.notice, "check_tire", "予約中の通知（BR-08）");
  const q = await call(fn.requestRental, W.rider2, { vehicleId: "V-0001", reservationId: r.reservationId });
  assert.deepEqual(q.confirm, { state: "after_relay", reason: "not_received" });
  // 前の利用の結果（正常判定）が、次の人の申し込みの中で届く
  const rel = await call(fn.relayResults, W.rider2, { scene: "rental", requestId: q.requestId, results: [W.makeResult("DEV-0001", useId, "N")], nonce: NONCE });
  assert.deepEqual(rel.confirm, { state: "none", reason: null });
  assert.deepEqual(W.ops("V-0001").markList, []);
  assert.equal(W.db.doc("results", "DEV-0001-100").timing, "in_rental");
  const c = await call(fn.confirmRental, W.rider2, { requestId: q.requestId, nonce: NONCE });
  assert.ok(c.useId);
  assert.equal(W.ops("V-0001").status, "in_use");
  checkConsistent(W);
});

test("貸出の申し込みの中で前の利用の異常判定が届く → 確認（abnormal）→「問題なさそう」で点検候補にして貸す", async () => {
  const W = makeWorld();
  const { fn, call, NONCE } = W;
  const { useId } = await rideBle(W);
  W.advance(90);
  await W.sweep();
  const q = await call(fn.requestRental, W.rider2, { vehicleId: "V-0001" });
  const rel = await call(fn.relayResults, W.rider2, { scene: "rental", requestId: q.requestId, results: [W.makeResult("DEV-0001", useId, "A")], nonce: NONCE });
  assert.deepEqual(rel.confirm, { state: "needed", reason: "abnormal" });
  assert.equal(W.ops("V-0001").status, "available", "確認を出す前に要メンテにしない（資料24 5.3 の4）");
  const c = await call(fn.confirmRental, W.rider2, { requestId: q.requestId, answer: "ok", nonce: NONCE });
  const o = W.ops("V-0001");
  assert.equal(o.status, "in_use");
  assert.deepEqual(o.markList, ["candidate"]);
  const ans = W.db.doc("answers", `${q.requestId}_precheck`);
  assert.deepEqual([ans.reason, ans.answer, ans.useId], ["abnormal", "ok", c.useId]);
  assert.equal(W.openTickets("V-0001").find((t) => t.kind === "candidate").reasonCode, "precheck_abnormal");
});

test("貸出前の確認で「パンクしている」→ 要メンテ、申し込みと予約を終える", async () => {
  const W = makeWorld();
  const { fn, call, NONCE } = W;
  const { useId } = await rideBle(W);
  W.advance(90);
  await W.sweep();
  const r = await call(fn.reserve, W.rider2, { vehicleId: "V-0001" });
  const q = await call(fn.requestRental, W.rider2, { vehicleId: "V-0001", reservationId: r.reservationId });
  await call(fn.relayResults, W.rider2, { scene: "rental", requestId: q.requestId, results: [W.makeResult("DEV-0001", useId, "A")], nonce: NONCE });
  const c = await call(fn.confirmRental, W.rider2, { requestId: q.requestId, answer: "puncture", nonce: NONCE });
  assert.deepEqual(c, { cancelled: true });
  assert.equal(W.ops("V-0001").status, "maintenance_required");
  assert.equal(W.ops("V-0001").maintReason.kind, "precheck_puncture");
  assert.equal(W.db.doc("reservations", r.reservationId).status, "cancelled");
  assert.equal(W.db.doc("rentalRequests", q.requestId).status, "cancelled");
  assert.equal(W.openTickets("V-0001")[0].reasonCode, "precheck_puncture");
  checkConsistent(W);
});

test("BLE 版でつながらなかった：申し込みで2回続くとデバイスの不調。中継できたら0に戻る", async () => {
  const W = makeWorld();
  const { fn, call, NONCE } = W;
  const q1 = await call(fn.requestRental, W.rider, { vehicleId: "V-0001" });
  const u1 = await call(fn.reportDeviceUnreachable, W.rider, { scene: "rental", requestId: q1.requestId });
  assert.deepEqual(u1.confirm, { state: "needed", reason: "unreachable" });
  await call(fn.reportDeviceUnreachable, W.rider, { scene: "rental", requestId: q1.requestId }); // 2回目は数えない
  assert.equal(W.ops("V-0001").unreachableCount, 1);
  // つながらなかった申し込みはナンスなしで確定できる（利用開始の指示はない）
  const c0 = await call(fn.confirmRental, W.rider, { requestId: q1.requestId, answer: "ok" });
  await assert.rejects(call(fn.confirmRental, W.rider2, { requestId: q1.requestId }), { reason: "request_not_found" }, "他人の申し込み");
  const c1 = await call(fn.confirmRental, W.rider, { requestId: q1.requestId }); // 2回目：同じ利用1回
  assert.equal(c1.useId, c0.useId);
  assert.equal(c1.startcmd, null, "つながらなかったので利用開始の指示はない");
  assert.equal(W.db.doc("answers", `${q1.requestId}_precheck`).answer, "ok");
  assert.equal(W.ops("V-0001").unreachableCount, 1, "ナンスがないので0に戻さない");
  W.advance(60);
  await call(fn.startReturn, W.rider, { useId: c1.useId, method: "form", stationId: "ST-01", reason: "位置が取れない" });
  W.advance(90);
  await W.sweep();
  const q2 = await call(fn.requestRental, W.rider, { vehicleId: "V-0001" });
  await call(fn.reportDeviceUnreachable, W.rider, { scene: "rental", requestId: q2.requestId });
  const o = W.ops("V-0001");
  assert.equal(o.unreachableCount, 2);
  assert.ok(o.markList.includes("device_fault"));
  assert.equal(o.marks.deviceFault.reason, "unreachable");
  assert.equal(W.openTickets("V-0001").find((t) => t.kind === "device").reasonCode, "unreachable");
  assert.equal(o.status, "available", "デバイスの不調では貸出を止めない");
  // 答えずに確定（確認を出したのに答えが空 → none）
  const c2 = await call(fn.confirmRental, W.rider, { requestId: q2.requestId });
  assert.equal(W.db.doc("answers", `${q2.requestId}_precheck`).answer, "none");
  W.advance(60);
  await call(fn.startReturn, W.rider, { useId: c2.useId, method: "normal", stationId: "ST-01", nonce: NONCE });
  await call(fn.relayResults, W.rider, { scene: "return", useId: c2.useId, results: [W.makeResult("DEV-0001", c2.useId, "N")], nonce: NONCE });
  assert.equal(W.ops("V-0001").unreachableCount, 0, "中継できたら0に戻る（FR-C16②）");
  assert.ok(W.ops("V-0001").markList.includes("device_fault"), "印は整備で外すまで残る");
});
