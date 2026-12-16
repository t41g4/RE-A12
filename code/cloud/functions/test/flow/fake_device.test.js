// 仮の Wi-Fi 版デバイス（scripts/fake_wifi_device.js。T45b）を、本物の deviceSync の処理（偽の Firestore）につないで通す
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { makeWorld, checkConsistent } = require("../helpers/world");
const { deviceSync } = require("../../src/handlers/deviceSync");
const { deviceKey } = require("../../src/crypto");
const { createFakeDevice } = require(path.join(__dirname, "..", "..", "..", "scripts", "fake_wifi_device.js"));

const V = "V-0002";
const D = "DEV-0002";
const MASTER_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"; // helpers/world.js と同じ試験用

function fakeDevice(W, opts = {}) {
  const logs = [];
  const fetch = async (url, o) => {
    const r = await deviceSync(W.deps, { method: o.method, headers: o.headers, body: JSON.parse(o.body) });
    return { status: r.status, json: async () => r.body };
  };
  const keyHex = opts.keyHex ?? deviceKey(Buffer.from(MASTER_HEX, "hex"), D, 1).toString("hex");
  const d = createFakeDevice({ url: "http://test/deviceSync", dev: D, keyHex, fetch, judge: opts.judge, nowMs: () => W.clock.t, log: (m) => logs.push(m) });
  return { d, logs };
}

async function rentAndReturn(W, d) {
  await d.syncOnce(); // 最後の問い合わせを新しくする
  const q = await W.call(W.fn.requestRental, W.rider, { vehicleId: V });
  const c = await W.call(W.fn.confirmRental, W.rider, { requestId: q.requestId, answer: q.confirm.state === "needed" ? "ok" : undefined });
  await d.syncOnce();
  assert.equal(d.state.use, c.useId, "利用開始を受け取る");
  W.advance(60);
  await W.call(W.fn.startReturn, W.rider, { useId: c.useId, method: "normal", stationId: "ST-01" });
  return c.useId;
}

test("仮のデバイス：中度判定を送る → 点検候補・申告 → 「あった」で要メンテ（M4）", async () => {
  const W = makeWorld();
  const { d } = fakeDevice(W, { judge: "M" });
  const useId = await rentAndReturn(W, d);
  await d.syncOnce(); // 返却を受け取り、結果を作ってすぐ送る
  assert.equal(d.state.use, "");
  assert.equal(d.state.pending.length, 0, "クラウドが受け取ったら消す");
  assert.equal(W.ops(V).status, "available");
  assert.deepEqual(W.ops(V).markList, ["candidate"]);
  assert.equal(W.use(useId).report, "open");
  await W.call(W.fn.answerReport, W.rider, { useId, answer: "felt" });
  assert.equal(W.ops(V).status, "maintenance_required");
  checkConsistent(W);
});

test("仮のデバイス：異常判定を送る → 申告なしで要メンテ（M1）", async () => {
  const W = makeWorld();
  const { d } = fakeDevice(W);
  d.setJudge("A");
  const useId = await rentAndReturn(W, d);
  await d.syncOnce();
  assert.equal(W.ops(V).status, "maintenance_required");
  assert.equal(W.use(useId).report, "none");
  checkConsistent(W);
});

test("仮のデバイス：通信を止めると結果が届かず、戻すと遅れて届く", async () => {
  const W = makeWorld();
  const { d } = fakeDevice(W, { judge: "A" });
  const useId = await rentAndReturn(W, d);
  d.setOnline(false);
  assert.deepEqual(await d.syncOnce(), { skipped: true });
  W.advance(90);
  await W.sweep();
  assert.equal(W.use(useId).result, "not_received");
  assert.deepEqual(W.ops(V).markList, ["not_received"]);
  d.setOnline(true);
  await d.syncOnce(); // ここで返却を受け取り、結果を作って送る
  assert.equal(W.db.doc("results", `${D}-${d.state.lastSeq}`).timing, "late");
  assert.equal(W.ops(V).status, "maintenance_required", "貸出できる車両に遅れて届いた異常判定 → 要メンテ");
  checkConsistent(W);
});

test("仮のデバイス：鍵が違えば 401 で、何も変わらない", async () => {
  const W = makeWorld();
  const { d, logs } = fakeDevice(W, { keyHex: "ab".repeat(32) });
  const r = await d.syncOnce();
  assert.equal(r.status, 401);
  assert.ok(logs.some((m) => m.includes("HTTP 401")));
  assert.throws(() => fakeDevice(W, { keyHex: "short" }), /64文字/);
  assert.throws(() => d.setJudge("X"), /判定/);
});
