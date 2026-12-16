// 通しのテスト：Wi-Fi 版（完了の条件2：Wi-Fi 版の問い合わせに利用開始と返却を返せる。資料29 8.2 E3・E5）
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { makeWorld, checkConsistent } = require("../helpers/world");

const V = "V-0002";
const D = "DEV-0002";

async function rentWifi(W, who = W.rider) {
  await W.sync(D); // 最後の問い合わせを新しくしておく
  const q = await W.call(W.fn.requestRental, who, { vehicleId: V });
  assert.equal(q.path, "wifi");
  const c = await W.call(W.fn.confirmRental, who, { requestId: q.requestId, answer: q.confirm.state === "needed" ? "ok" : undefined });
  assert.equal(c.startcmd, null);
  return { q, useId: c.useId };
}

test("同期の確かめ：POST 以外は405、形が違えば400、合言葉が違う・BLE 版・失効は401", async () => {
  const W = makeWorld();
  assert.equal((await require("../../src/handlers/deviceSync").deviceSync(W.deps, { method: "GET", headers: {}, body: null })).status, 405);
  assert.equal((await W.sync(D, { dev: "bad id!" })).status, 400);
  assert.equal((await W.sync(D, {}, "0".repeat(64))).status, 401);
  assert.equal((await W.sync(D, {}, "short")).status, 401);
  assert.equal((await W.sync("DEV-0001", {}, W.token("DEV-0001"))).status, 401, "BLE 版のデバイス");
  assert.equal((await W.sync("DEV-0004", {}, W.token("DEV-0004"))).status, 401, "失効");
  assert.equal((await W.sync("DEV-9999", {}, W.token("DEV-9999"))).status, 401, "登録がない");
  const ok = await W.sync(D);
  assert.deepEqual(ok, { status: 200, body: { ok: true, acked: [], cmd: null, next: 3 } });
  assert.ok(W.db.doc("deviceBeats", D).lastSeenAt);
});

test("E5（Wi-Fi）：確定 → 問い合わせで start → 返却 → return → 結果（異常判定）→ 要メンテ", async () => {
  const W = makeWorld();
  const { useId } = await rentWifi(W);
  assert.equal(W.ops(V).status, "in_use");
  assert.equal(W.use(useId).startPending, true);

  // デバイスはまだ何も記録していない → start
  W.advance(3);
  const s1 = await W.sync(D);
  assert.deepEqual(s1.body.cmd, { t: "start", use: useId });
  // 答えを取りこぼしたら同じ指示（資料20 6.4 の2）
  const s1b = await W.sync(D);
  assert.deepEqual(s1b.body.cmd, { t: "start", use: useId });
  // デバイスが use を送ってきた → 伝わった
  W.advance(3);
  const s2 = await W.sync(D, { use: useId });
  assert.equal(s2.body.cmd, null);
  const u = W.use(useId);
  assert.equal(u.startPending, false);
  assert.ok(u.startDeliveredAt);
  assert.equal(W.db.doc("devices", D).cur.startDelivered, true);

  W.advance(600);
  const ret = await W.call(W.fn.startReturn, W.rider, { useId, method: "normal", stationId: "ST-01" });
  assert.equal(ret.returncmd, null);
  const s3 = await W.sync(D, { use: useId });
  assert.deepEqual(s3.body.cmd, { t: "return", use: useId });

  // デバイスは結果をまとめてすぐ同期する
  W.advance(2);
  const item = W.makeResult(D, useId, "A");
  const s4 = await W.sync(D, { use: "", results: [item], pend: 1 });
  assert.deepEqual(s4.body.acked, [`${D}-100`]);
  assert.equal(s4.body.cmd, null, "結果を受け取ったら cur が空になる");
  assert.equal(W.ops(V).status, "maintenance_required");
  assert.equal(W.veh(V).rentable, false);
  assert.equal(W.use(useId).report, "none", "異常判定では申告を出さない（ADR-049）");
  assert.equal(W.db.doc("results", `${D}-100`).via, "wifi");
  assert.equal(W.db.doc("results", `${D}-100`).mixed, false);
  // E3：同じ結果をもう一度
  const s5 = await W.sync(D, { results: [item] });
  assert.deepEqual(s5.body.acked, [`${D}-100`]);
  assert.equal(W.db.all("results").length, 1);
  checkConsistent(W);
});

test("Wi-Fi 版：同期の印が合わない結果は acked に入れず 200 を返し、cmd は返す", async () => {
  const W = makeWorld();
  const { useId } = await rentWifi(W);
  const s = await W.sync(D, { results: [W.makeResult(D, useId, "A", { badSig: true })] });
  assert.equal(s.status, 200);
  assert.deepEqual(s.body.acked, []);
  assert.deepEqual(s.body.cmd, { t: "start", use: useId });
  assert.equal(W.db.doc("devices", D).badSigCount, 1);
});

test("Wi-Fi 版：確定から9秒のあいだに利用開始を受け取りに来ない → 1回と数える。2回でデバイスの不調", async () => {
  const W = makeWorld();
  const { useId } = await rentWifi(W);
  W.advance(9);
  await W.sweep();
  assert.equal(W.use(useId).startMissCounted, true);
  assert.equal(W.ops(V).unreachableCount, 1);
  W.advance(60);
  await W.call(W.fn.startReturn, W.rider, { useId, method: "normal", stationId: "ST-01" });
  W.advance(90);
  await W.sweep();
  assert.deepEqual(W.ops(V).markList, ["not_received"]);

  // 2回目：最後の問い合わせが古いので確認（unreachable）
  W.advance(60);
  const q = await W.call(W.fn.requestRental, W.rider2, { vehicleId: V });
  assert.deepEqual(q.confirm, { state: "needed", reason: "unreachable" });
  const c = await W.call(W.fn.confirmRental, W.rider2, { requestId: q.requestId, answer: "ok" });
  W.advance(10);
  await W.sweep();
  const o = W.ops(V);
  assert.equal(o.unreachableCount, 2);
  assert.ok(o.markList.includes("device_fault"));
  assert.ok(o.markList.includes("not_received"), "unreachable の確認で印は残す（BR-10②）");
  // 受け取りに来たら0に戻る
  await W.sync(D, { use: c.useId });
  assert.equal(W.ops(V).unreachableCount, 0);
});

test("遅れて届いた異常判定：予約中なら確認待ち → 予約した人の申し込みで abnormal → 答えずに進む → 点検候補", async () => {
  const W = makeWorld();
  const { useId } = await rentWifi(W);
  await W.sync(D, { use: useId });
  W.advance(60);
  await W.call(W.fn.startReturn, W.rider, { useId, method: "normal", stationId: "ST-01" });
  W.advance(90);
  await W.sweep(); // 届かない → 貸出できる＋印
  const r = await W.call(W.fn.reserve, W.rider2, { vehicleId: V });
  assert.equal(r.notice, "check_tire");
  // Wi-Fi がつながって、遅れて結果が届く
  W.advance(30);
  await W.sync(D, { use: "", results: [W.makeResult(D, useId, "A")] });
  const o = W.ops(V);
  assert.equal(o.status, "reserved", "予約した人の利用とぶつけない（K-074）");
  assert.ok(o.pendingAbnormal);
  assert.deepEqual(o.markList, [], "前回の結果が届いたので印は外れる");
  assert.equal(W.db.doc("results", `${D}-100`).timing, "late");

  const q = await W.call(W.fn.requestRental, W.rider2, { vehicleId: V, reservationId: r.reservationId });
  assert.deepEqual(q.confirm, { state: "needed", reason: "abnormal" });
  const c = await W.call(W.fn.confirmRental, W.rider2, { requestId: q.requestId }); // 答えずに進む
  assert.ok(c.useId);
  const o2 = W.ops(V);
  assert.equal(o2.status, "in_use");
  assert.deepEqual(o2.markList, ["candidate"]);
  assert.equal(o2.pendingAbnormal, null);
  assert.equal(W.db.doc("answers", `${q.requestId}_precheck`).answer, "none");
  checkConsistent(W);
});

test("遅れて届いた異常判定：予約が期限切れになったら要メンテ。貸出できる車両ならすぐ要メンテ", async () => {
  const W = makeWorld();
  const { useId } = await rentWifi(W);
  await W.sync(D, { use: useId });
  await W.call(W.fn.startReturn, W.rider, { useId, method: "normal", stationId: "ST-01" });
  W.advance(90);
  await W.sweep();
  await W.call(W.fn.reserve, W.rider2, { vehicleId: V });
  await W.sync(D, { results: [W.makeResult(D, useId, "A")] });
  W.advance(600);
  await W.sweep();
  const o = W.ops(V);
  assert.equal(o.status, "maintenance_required");
  assert.equal(o.maintReason.kind, "late_abnormal");
  assert.equal(W.openTickets(V)[0].reasonCode, "late_abnormal");

  const W2 = makeWorld();
  const x = await rentWifi(W2);
  await W2.sync(D, { use: x.useId });
  await W2.call(W2.fn.startReturn, W2.rider, { useId: x.useId, method: "normal", stationId: "ST-01" });
  W2.advance(90);
  await W2.sweep();
  await W2.sync(D, { results: [W2.makeResult(D, x.useId, "A")] });
  assert.equal(W2.ops(V).status, "maintenance_required");
  assert.equal(W2.use(x.useId).report, "none", "遅れて届いた結果では申告を出さない");
});

test("利用中に遅れて届いた異常判定 → 点検候補。その利用もまた異常判定なら要メンテ（申告なし。点検候補は閉じる。BR-04①）", async () => {
  const W = makeWorld();
  const a = await rentWifi(W);
  await W.sync(D, { use: a.useId });
  await W.call(W.fn.startReturn, W.rider, { useId: a.useId, method: "normal", stationId: "ST-01" });
  W.advance(90);
  await W.sweep();
  const b = await rentWifi(W, W.rider2);
  // デバイスは前の利用を記録したまま → 前の返却を先に伝える（資料24 5.7）
  const s = await W.sync(D, { use: a.useId });
  assert.deepEqual(s.body.cmd, { t: "return", use: a.useId });
  const s2 = await W.sync(D, { use: "", results: [W.makeResult(D, a.useId, "A")] });
  assert.deepEqual(s2.body.cmd, { t: "start", use: b.useId });
  const res = W.db.doc("results", `${D}-100`);
  assert.equal(res.mixed, true, "返却の受付のあとに次の利用1回が確定していた（区切りのずれ）");
  assert.deepEqual(W.ops(V).markList, ["candidate"]);
  assert.equal(W.ops(V).status, "in_use");

  await W.sync(D, { use: b.useId });
  await W.call(W.fn.startReturn, W.rider2, { useId: b.useId, method: "normal", stationId: "ST-01" });
  const since = W.ops(V).marks.candidate.since;
  await W.sync(D, { use: "", results: [W.makeResult(D, b.useId, "A")] });
  const o = W.ops(V);
  assert.equal(o.status, "maintenance_required");
  assert.equal(W.use(b.useId).report, "none", "申告は出さない（BR-04①）");
  assert.deepEqual(o.markList, [], "点検候補の印を外す（資料24 4.6）");
  const mt = W.openTickets(V).find((t) => t.kind === "maintenance");
  assert.equal(mt.reasonCode, "abnormal_repeat");
  assert.equal(Date.parse(mt.suspectedSince), Date.parse(since));
  assert.equal(W.tickets(V).find((t) => t.kind === "candidate").closeReason, "moved_to_maintenance");
  assert.equal(W.openTickets(V).length, 1, "1台に高と中が並ばない");
  checkConsistent(W);
});

test("判定できなかった（U）：boot はデバイスの不調、nomove は記録だけ。どちらも貸出できるへ", async () => {
  const W = makeWorld();
  const a = await rentWifi(W);
  await W.sync(D, { use: a.useId });
  await W.call(W.fn.startReturn, W.rider, { useId: a.useId, method: "normal", stationId: "ST-01" });
  await W.sync(D, { results: [W.makeResult(D, a.useId, "U", { why: "boot" })] });
  let o = W.ops(V);
  assert.equal(o.status, "available");
  assert.equal(o.marks.deviceFault.reason, "boot");
  assert.equal(W.use(a.useId).result, "received");
  assert.equal(W.db.doc("results", `${D}-100`).mount, "unchecked");

  const W2 = makeWorld();
  const b = await rentWifi(W2);
  await W2.sync(D, { use: b.useId });
  await W2.call(W2.fn.startReturn, W2.rider, { useId: b.useId, method: "normal", stationId: "ST-01" });
  await W2.sync(D, { results: [W2.makeResult(D, b.useId, "U", { why: "nomove", dur: 30 })] });
  o = W2.ops(V);
  assert.equal(o.status, "available");
  assert.deepEqual(o.markList, []);
});

test("取り付けの確かめ：規定の値が空なら比べない。値があれば超えたら取り付け異常", async () => {
  const W = makeWorld();
  const a = await rentWifi(W);
  await W.sync(D, { use: a.useId });
  await W.call(W.fn.startReturn, W.rider, { useId: a.useId, method: "normal", stationId: "ST-01" });
  await W.sync(D, { results: [W.makeResult(D, a.useId, "N", { tdev: 40 })] });
  assert.equal(W.db.doc("results", `${D}-100`).mount, "unchecked");
  assert.deepEqual(W.ops(V).markList, []);

  const W2 = makeWorld({ config: { mountMaxDevDeg: 15, mountMaxRangeDeg: 10 } });
  const b = await rentWifi(W2);
  await W2.sync(D, { use: b.useId });
  await W2.call(W2.fn.startReturn, W2.rider, { useId: b.useId, method: "normal", stationId: "ST-01" });
  await W2.sync(D, { results: [W2.makeResult(D, b.useId, "N", { tdev: -16 })] });
  const o = W2.ops(V);
  assert.equal(o.status, "available", "取り付け異常では除外しない（取付B）");
  assert.deepEqual(o.markList, ["mount_fault"]);
  assert.equal(W2.db.doc("results", `${D}-100`).mount, "fault");
  assert.equal(W2.openTickets(V)[0].kind, "mount");
});

test("フォームでの返却：Wi-Fi 版は結果が届く（資料20 6.4 の6）", async () => {
  const W = makeWorld();
  const a = await rentWifi(W);
  await W.sync(D, { use: a.useId });
  const ret = await W.call(W.fn.startReturn, W.rider, { useId: a.useId, method: "form", stationId: "ST-02", reason: "位置が取れない" });
  assert.equal(ret.returncmd, null);
  assert.equal(W.use(a.useId).returnReason, "位置が取れない");
  const s = await W.sync(D, { use: a.useId });
  assert.deepEqual(s.body.cmd, { t: "return", use: a.useId });
  // 2回目の返却の受付は同じ締め切りを返す
  const again = await W.call(W.fn.startReturn, W.rider, { useId: a.useId, method: "form", stationId: "ST-02", reason: "x" });
  assert.equal(again.resultDeadline, ret.resultDeadline);
});

test("遅れて届いた中度判定 → 点検候補の印だけ。申告は出さない。要メンテの車両では記録だけ（資料24 5.6、ADR-049）", async () => {
  const W = makeWorld();
  const { useId } = await rentWifi(W);
  await W.sync(D, { use: useId });
  await W.call(W.fn.startReturn, W.rider, { useId, method: "normal", stationId: "ST-01" });
  W.advance(90);
  await W.sweep();
  await W.sync(D, { results: [W.makeResult(D, useId, "M")] });
  const o = W.ops(V);
  assert.equal(o.status, "available");
  assert.deepEqual(o.markList, ["candidate"]);
  assert.equal(W.openTickets(V)[0].reasonCode, "late_moderate");
  assert.equal(W.use(useId).report, "none");
  const res = W.db.doc("results", `${D}-100`);
  assert.deepEqual([res.timing, res.handling, res.j], ["late", "late_applied", "M"]);
  checkConsistent(W);

  const W2 = makeWorld();
  const x = await rentWifi(W2);
  await W2.sync(D, { use: x.useId });
  await W2.call(W2.fn.startReturn, W2.rider, { useId: x.useId, method: "normal", stationId: "ST-01" });
  W2.advance(90);
  await W2.sweep();
  W2.db.data.vehicleOps[V].status = "maintenance_required";
  W2.db.data.vehicles[V].rentable = false;
  await W2.sync(D, { results: [W2.makeResult(D, x.useId, "M")] });
  assert.deepEqual(W2.ops(V).markList, [], "要メンテの車両では記録だけ");
  assert.equal(W2.openTickets(V).length, 0);
});
