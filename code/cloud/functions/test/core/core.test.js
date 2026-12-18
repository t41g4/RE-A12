// 判断の単体テスト（資料29 8.1。Firestore を使わない）
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const C = require("../../src/crypto");
const { decideCmd } = require("../../src/core/sync");
const { transition, allowed } = require("../../src/core/transition");
const { openTicket, closeTickets } = require("../../src/core/tickets");
const { settle } = require("../../src/core/settle");
const { makeBundle } = require("../../src/core/bundle");
const { newWork } = require("../../src/core/work");
const { parseResult, mountCheck, clearsNotReceived } = require("../../src/core/results");
const { confirmReason } = require("../../src/core/rental");
const { validate, syncBody } = require("../../src/core/validate");
const { mergeConfig } = require("../../src/io/config");
const { ACTOR } = require("../../src/core/codes");

const T = new Date("2026-12-14T01:00:00Z");
const cfg = mergeConfig({});
let n = 0;
const newId = (col) => `${col}-${++n}`;
function work(ops = {}, extra = {}) {
  const b = makeBundle({
    vehicleId: "V-0001",
    vehicle: { id: "V-0001", rentable: true, rentableAt: null, stationId: "ST-01", dummy: false },
    ops: { id: "V-0001", status: "available", stationId: "ST-01", marks: {}, markList: [], unreachableCount: 0, maintReason: null, pendingAbnormal: null, deviceId: "DEV-0001", path: "ble", ...ops },
    ...extra,
  });
  return newWork(b, T, cfg, newId);
}

test("U12：鍵・印・合言葉が見本の値（Python で別に計算）と同じ", () => {
  const v = JSON.parse(fs.readFileSync(path.join(__dirname, "../vectors/crypto.json"), "utf8"));
  const m = C.parseMasterKey(v.masterKeyHex);
  for (const c of v.cases) {
    assert.equal(C.deviceKey(m, c.dev, c.keyVersion).toString("hex"), c.deviceKey);
    assert.equal(C.wifiToken(m, c.dev, c.keyVersion), c.wifiToken);
    assert.equal(C.resultSig(m, c.dev, c.keyVersion, c.r), c.resultSig);
    for (const x of c.cmd) assert.equal(C.cmdSig(m, c.dev, c.keyVersion, x.t, x.id, c.nonce), x.sig);
    assert.ok(C.verifyResultSig(m, { id: c.dev, keyVersion: c.keyVersion }, c.r, c.resultSig));
    assert.ok(!C.verifyResultSig(m, { id: c.dev, keyVersion: c.keyVersion + 1 }, c.r, c.resultSig), "古い版の印は受け付けない");
  }
  assert.equal(C.safeEqualHex("ab", "ab"), false, "64文字でなければ合わない");
  assert.equal(C.bearerToken(`Bearer ${"a".repeat(64)}`), "a".repeat(64));
  assert.equal(C.bearerToken(`Bearer ${"A".repeat(64)}`), null);
  assert.throws(() => C.parseMasterKey("short"));
});

test("U11：Wi-Fi 版の cmd（資料24 7.3 の表の全部の行）", () => {
  const act = { useId: "X", phase: "active", startDelivered: false };
  const ret = { useId: "X", phase: "returning", startDelivered: true };
  assert.deepEqual(decideCmd(null, act), { cmd: { t: "start", use: "X" }, delivered: false });
  assert.deepEqual(decideCmd(null, ret), { cmd: null, delivered: false });
  assert.deepEqual(decideCmd(null, null), { cmd: null, delivered: false });
  assert.deepEqual(decideCmd("X", act), { cmd: null, delivered: true });
  assert.deepEqual(decideCmd("X", { ...act, startDelivered: true }), { cmd: null, delivered: false });
  assert.deepEqual(decideCmd("X", ret), { cmd: { t: "return", use: "X" }, delivered: false });
  assert.deepEqual(decideCmd("X", { useId: "Y", phase: "active" }), { cmd: { t: "return", use: "X" }, delivered: false });
  assert.deepEqual(decideCmd("X", { useId: null, phase: null }), { cmd: { t: "return", use: "X" }, delivered: false });
});

test("U8：資料24 10章にない移り変わりを止める。印だけの変更は許す", () => {
  assert.ok(allowed("available", "reserved"));
  assert.ok(allowed("in_use", "in_use"));
  for (const [f, t] of [["in_use", "inspecting"], ["reserved", "inspecting"], ["inspecting", "maintenance_required"], ["maintenance_required", "in_use"], ["inspecting", "in_use"]]) {
    assert.ok(!allowed(f, t), `${f}→${t}`);
  }
  const w = work({ status: "in_use" });
  assert.throws(() => transition(w, { from: "in_use", to: "inspecting", trigger: "x", actor: ACTOR.SYSTEM }), { reason: "not_allowed_state" });
  assert.throws(() => transition(w, { from: "available", to: "reserved", trigger: "x", actor: ACTOR.SYSTEM }), { reason: "not_allowed_state" });
  const r = transition(w, { from: "in_use", to: "maintenance_required", trigger: "result_abnormal", actor: ACTOR.DEVICE, maintReason: { kind: "abnormal" }, addMarks: { notReceived: { since: T, useId: "u" } } });
  assert.deepEqual(r.added, ["not_received"]);
  assert.equal(w.b.vehicle.rentable, false);
  assert.equal(w.plan.byCollection().events.length, 1);
  transition(w, { from: "maintenance_required", to: "available", trigger: "resolved", actor: ACTOR.SYSTEM, removeMarks: ["notReceived"] });
  assert.equal(w.b.ops.maintReason, null, "要メンテでなくなったら理由を消す");
  assert.deepEqual(w.b.ops.markList, []);
  assert.equal(w.b.vehicle.rentable, true);
});

test("U9：チケットは1台・1種類に1つ。優先度は種類で決まる。閉じる理由", () => {
  const w = work();
  const a = openTicket(w, "maintenance", "abnormal");
  const b = openTicket(w, "maintenance", "moderate_felt");
  assert.equal(a, b);
  assert.equal(w.b.tickets.length, 1);
  assert.equal(w.b.tickets[0].reasonCode, "moderate_felt");
  assert.equal(w.b.tickets[0].priority, "high");
  openTicket(w, "candidate", "moderate_not_felt");
  assert.equal(w.b.tickets.find((t) => t.kind === "candidate").priority, "medium");
  openTicket(w, "mount", "mount");
  assert.equal(w.b.tickets.find((t) => t.kind === "mount").priority, "low");
  const closed = closeTickets(w, ["maintenance", "candidate"], "resolved", { uid: "s", name: "A" });
  assert.equal(closed.length, 2);
  assert.ok(w.b.tickets.filter((t) => t.state === "closed").every((t) => t.closeReason === "resolved" && t.closedBy.name === "A"));
  assert.notEqual(openTicket(w, "maintenance", "late_abnormal"), a, "閉じたあとは新しく作る");
});

test("U4：期限（予約・結果を待つ時間・申告・Wi-Fi の利用開始・申し込み）。ちょうど締め切りは過ぎた扱い", () => {
  const just = new Date(T.getTime());
  const later = new Date(T.getTime() + 1000);
  const w = work({ status: "in_use", cur: { reservationId: null, requestId: null, useId: "u1" } }, {
    uses: [{ id: "u1", phase: "returned", result: "waiting", resultDeadline: just, returnAcceptedAt: new Date(T.getTime() - 90000), report: "none", startPending: false }],
  });
  settle(w);
  assert.equal(w.b.ops.status, "available");
  assert.equal(w.b.uses.u1.result, "not_received");
  assert.equal(w.b.ops.marks.notReceived.since.getTime(), just.getTime(), "印の since は締め切りの時刻");

  const w2 = work({ status: "maintenance_required", maintReason: { kind: "abnormal", resultId: "r" }, cur: { reservationId: null, requestId: null, useId: "u1" } }, {
    uses: [{ id: "u1", phase: "returned", result: "received", report: "open", reportDeadline: later }],
  });
  settle(w2);
  assert.equal(w2.b.uses.u1.report, "open", "締め切りの前");

  const w3 = work({ status: "reserved", pendingAbnormal: { resultId: "r9", since: T }, cur: { reservationId: "r1", requestId: null, useId: null } }, {
    reservations: [{ id: "r1", status: "active", expiresAt: just, uid: "x" }],
  });
  settle(w3);
  assert.equal(w3.b.ops.status, "maintenance_required");
  assert.equal(w3.b.ops.maintReason.kind, "late_abnormal");
  assert.equal(w3.b.ops.pendingAbnormal, null);
  assert.equal(w3.b.ops.cur.reservationId, null);

  // 予約なしの申し込みの中でできた確認待ちの異常判定は、申し込みが切れたら要メンテ（T42 で足した）
  const w4 = work({ status: "available", pendingAbnormal: { resultId: "r9", since: T }, cur: { reservationId: null, requestId: "q1", useId: null } }, {
    requests: [{ id: "q1", status: "open", expiresAt: just, uid: "x" }],
  });
  settle(w4);
  assert.equal(w4.b.requests.q1.status, "expired");
  assert.equal(w4.b.ops.status, "maintenance_required");

  // Wi-Fi の利用開始：2回目でデバイスの不調
  const w5 = work({ status: "in_use", unreachableCount: 1, path: "wifi", cur: { reservationId: null, requestId: null, useId: "u1" } }, {
    uses: [{ id: "u1", phase: "active", startPending: true, startDeadline: just, report: "none" }],
  });
  settle(w5);
  assert.equal(w5.b.ops.unreachableCount, 2);
  assert.equal(w5.b.ops.marks.deviceFault.reason, "unreachable");
  assert.equal(w5.b.uses.u1.startMissCounted, true);
});

test("U3：貸出前の確認の理由（優先する順）", () => {
  const beatOld = { lastSeenAt: new Date(T.getTime() - 10000) };
  const beatNew = { lastSeenAt: new Date(T.getTime() - 3000) };
  const wifi = (ops, beat) => work({ path: "wifi", deviceId: "DEV-0002", ...ops }, { beat }).b;
  const o = { now: T, cfg, checkBeat: true };
  assert.equal(confirmReason(wifi({}, beatNew), null, o), null);
  assert.equal(confirmReason(wifi({}, beatOld), null, o), "unreachable");
  assert.equal(confirmReason(wifi({}, null), null, o), "unreachable");
  assert.equal(confirmReason(wifi({ marks: { notReceived: {} } }, beatNew), null, o), "not_received");
  assert.equal(confirmReason(wifi({ marks: { notReceived: {} } }, beatOld), null, o), "unreachable");
  assert.equal(confirmReason(wifi({ pendingAbnormal: { resultId: "r" }, marks: { notReceived: {} } }, beatOld), null, o), "abnormal");
  const ble = work({ marks: { notReceived: {} } }).b;
  assert.equal(confirmReason(ble, { unreachableReported: true }), "unreachable");
  assert.equal(confirmReason(ble, { abnormalResultId: "r" }), "abnormal");
  assert.equal(confirmReason(ble, {}), "not_received");
  assert.equal(confirmReason(work({ deviceId: null, path: null }).b, {}), "unreachable", "デバイスが付いていない");
});

test("結果の文字列を読む・取り付けの確かめ・印を外すかの決まり", () => {
  assert.deepEqual(parseResult("not json"), { ok: false, reason: "parse" });
  assert.equal(parseResult(JSON.stringify({ fmt: 1, dev: "DEV-1", seq: 3, use: "u", j: "X" })).ok, false);
  const p = parseResult(JSON.stringify({ fmt: 1, dev: "DEV-1", seq: 3, use: "u", j: "N" }));
  assert.deepEqual([p.ok, p.dev, p.seq, p.use], [true, "DEV-1", 3, "u"]);
  assert.equal(mountCheck(cfg, { j: "N", tdev: 90 }), "unchecked", "規定の値が空");
  const c2 = { ...cfg, mountMaxDevDeg: 15, mountMaxRangeDeg: null };
  assert.equal(mountCheck(c2, { j: "N", tdev: -15 }), "ok");
  assert.equal(mountCheck(c2, { j: "N", tdev: -15.1 }), "fault");
  assert.equal(mountCheck(c2, { j: "U", why: "boot", tdev: 99 }), "unchecked");
  const o = { marks: { notReceived: { since: T, useId: "u1" } } };
  assert.ok(clearsNotReceived(o, { id: "u1" }));
  assert.ok(clearsNotReceived(o, { id: "u0", returnAcceptedAt: new Date(T.getTime() - 1) }), "それより前の利用1回");
  assert.ok(!clearsNotReceived(o, { id: "u2", returnAcceptedAt: new Date(T.getTime() + 1) }), "あとの利用1回では外さない");
});

test("入力の形（資料29 4.2）", () => {
  assert.throws(() => validate.reserve({}), { reason: "bad_input", field: "vehicleId" });
  assert.deepEqual(validate.reserve({ vehicleId: "V-0001", extra: 1 }), { vehicleId: "V-0001" }, "知らない項目は使わない");
  assert.throws(() => validate.relayResults({ scene: "return", useId: "u1", results: [], nonce: "0".repeat(32) }), { field: "results" });
  assert.throws(() => validate.relayResults({ scene: "return", useId: "u1", results: [{ r: "x".repeat(513), s: "0".repeat(64) }], nonce: "0".repeat(32) }), { field: "results" });
  assert.throws(() => validate.relayResults({ scene: "rental", useId: "u1", results: [{ r: "x", s: "0".repeat(64) }], nonce: "0".repeat(32) }), { field: "requestId" });
  assert.throws(() => validate.resolveInspection({ vehicleId: "V-0001", result: "puncture", mountChecked: "yes" }), { reason: "mount_not_checked" });
  assert.throws(() => validate.resolveInspection({ vehicleId: "V-0001", result: "bad", mountChecked: true }), { field: "result" });
  assert.throws(() => validate.resolveInspection({ vehicleId: "V-0001", result: "puncture", mountChecked: true }), { reason: "bad_input", field: "stationId" });
  assert.equal(validate.resolveInspection({ vehicleId: "V-0001", result: "puncture", mountChecked: true, stationId: "ST-02" }).stationId, "ST-02");
  assert.throws(() => validate.recordCandidateInspection({ vehicleId: "V-0001", result: "other", memo: "あ".repeat(501) }), { field: "memo" });
  assert.equal(validate.recordCandidateInspection({ vehicleId: "V-0001", result: "other", memo: " x " }).memo, "x");
  assert.equal(validate.startReturn({ useId: "u1", method: "normal", stationId: "ST-01", location: { lat: 1 } }).location, undefined, "位置は持たない");
  assert.equal(syncBody({ dev: "DEV-0002", results: [{}, {}, {}] }), null, "結果は2件まで");
  assert.deepEqual(syncBody({ dev: "DEV-0002" }).results, []);
});

test("設定値：無い・形の違う項目は既定。規定の値は null を受ける", () => {
  const c = mergeConfig({ resultWaitSec: 45, wifiPollSec: "x", mountMaxDevDeg: null });
  assert.equal(c.resultWaitSec, 45);
  assert.equal(c.wifiPollSec, 3);
  assert.equal(c.mountMaxDevDeg, null);
  assert.equal(mergeConfig(null).unreachableLimit, 2);
});
