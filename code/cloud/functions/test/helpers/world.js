// テストの世界：偽の Firestore に、ステーション・車両・デバイスを入れ、時計を進められるようにする
"use strict";

const { FakeDb } = require("./fake_firestore");
const { makeDeps } = require("../../src/deps");
const { mergeConfig } = require("../../src/io/config");
const { resultSig, wifiToken, cmdSig } = require("../../src/crypto");
const rider = require("../../src/handlers/rider");
const staff = require("../../src/handlers/staff");
const { deviceSync } = require("../../src/handlers/deviceSync");
const { sweepDeadlines } = require("../../src/handlers/sweep");

const MASTER_HEX = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"; // 試験用
const T0 = Date.parse("2026-12-14T10:00:00+09:00");

function opsDoc(o) {
  return {
    status: "available", statusSince: new Date(T0 - 86400000), stationId: "ST-01", dummy: false,
    deviceId: null, path: null, marks: {}, markList: [], maintReason: null, pendingAbnormal: null,
    cur: { reservationId: null, requestId: null, useId: null }, unreachableCount: 0,
    lastResult: null, lastInspection: null, lastContactAt: null, lastResolvedAt: null,
    updatedAt: new Date(T0 - 86400000), ...o,
  };
}
function deviceDoc(o) {
  return {
    vehicleId: null, path: "ble", keyVersion: 1, revoked: false, revokedAt: null,
    cur: { useId: null, phase: null, startDelivered: false }, fw: null, cfg: null, boot: null,
    badSigCount: 0, lastBadSigAt: null, lastContactAt: null, createdAt: new Date(T0 - 86400000), ...o,
  };
}

/**
 * @param {object} [opt] { config: 設定値の上書き }
 */
function makeWorld(opt = {}) {
  const db = new FakeDb();
  const clock = { t: T0 };
  const logs = [];
  const cfg = mergeConfig({ ...(opt.config || {}) });
  const deps = makeDeps({
    db,
    masterKeyHex: () => MASTER_HEX,
    now: () => new Date(clock.t),
    config: async () => cfg,
    log: (msg, data) => logs.push({ msg, data }),
  });

  db.seed("stations", "ST-01", { name: "テスト駅前", lat: 35.0, lng: 135.0, dummy: false });
  db.seed("stations", "ST-02", { name: "テスト公園", lat: 35.01, lng: 135.01, dummy: false });
  db.seed("stations", "ST-03", { name: "テスト図書館（表示用）", lat: 34.99, lng: 135.02, dummy: true });
  const vehicle = (id, o = {}) => {
    const ops = opsDoc(o);
    db.seed("vehicleOps", id, ops);
    db.seed("vehicles", id, {
      name: id, stationId: ops.stationId, rentable: ops.status === "available" && !ops.dummy, rentableAt: null,
      dummy: ops.dummy, updatedAt: ops.updatedAt,
    });
  };
  vehicle("V-0001", { deviceId: "DEV-0001", path: "ble" });
  vehicle("V-0002", { deviceId: "DEV-0002", path: "wifi" });
  vehicle("V-0003", {});
  vehicle("V-9001", { dummy: true });
  db.seed("devices", "DEV-0001", deviceDoc({ vehicleId: "V-0001", path: "ble" }));
  db.seed("devices", "DEV-0002", deviceDoc({ vehicleId: "V-0002", path: "wifi" }));
  db.seed("devices", "DEV-0003", deviceDoc({ path: "ble" }));
  db.seed("devices", "DEV-0004", deviceDoc({ path: "ble", revoked: true, revokedAt: new Date(T0 - 3600000) }));

  const rider1 = { uid: "rider-1", role: "rider", name: "利用者1" };
  const rider2 = { uid: "rider-2", role: "rider", name: "利用者2" };
  const staff1 = { uid: "staff-1", role: "staff", name: "整備A" };

  // デバイスのまね
  const seqs = {};
  const makeResult = (dev, use, j, extra = {}) => {
    seqs[dev] = (seqs[dev] ?? 99) + 1;
    const v = { fmt: 1, dev, seq: extra.seq ?? seqs[dev], use, j, ...(j === "U" ? { why: extra.why ?? "boot" } : {}),
      tdev: extra.tdev ?? 1.2, trng: extra.trng ?? 0.8,
      qc: { drop: 0, clip: 0, g: 9.81, stuck: 0, nmove: 24, savef: 0 }, bat: null, cfg: "C-test", fw: extra.fw ?? "1.0.0-test", lost: 0,
      ...(extra.dur !== undefined ? { dur: extra.dur } : {}) };
    const r = extra.raw ?? JSON.stringify(v);
    const keyVersion = extra.keyVersion ?? 1;
    return { r, s: extra.badSig ? "0".repeat(64) : resultSig(Buffer.from(MASTER_HEX, "hex"), dev, keyVersion, r) };
  };
  const token = (dev, ver = 1) => wifiToken(Buffer.from(MASTER_HEX, "hex"), dev, ver);
  const cmdOk = (dev, t, id, nonce, value) => value === `${id}\n${cmdSig(Buffer.from(MASTER_HEX, "hex"), dev, 1, t, id, nonce)}`;
  const NONCE = "00112233445566778899aabbccddeeff";

  const call = (fn, who, data) => fn(deps, who, data);
  const sync = (dev, body = {}, auth = token(dev)) =>
    deviceSync(deps, { method: "POST", headers: { authorization: `Bearer ${auth}` }, body: { fmt: 1, dev, use: "", pend: 0, results: [], ...body } });

  return {
    db, deps, clock, logs, cfg, rider: rider1, rider2, staff: staff1, NONCE,
    advance: (sec) => { clock.t += sec * 1000; },
    ops: (id) => db.doc("vehicleOps", id),
    veh: (id) => db.doc("vehicles", id),
    use: (id) => db.doc("uses", id),
    tickets: (vid) => db.all("tickets").filter((t) => t.vehicleId === vid),
    openTickets: (vid) => db.all("tickets").filter((t) => t.vehicleId === vid && t.state !== "closed"),
    events: (vid) => db.all("events").filter((e) => e.vehicleId === vid),
    makeResult, token, cmdOk, call, sync,
    sweep: () => sweepDeadlines(deps),
    fn: { ...rider, ...staff },
  };
}

/** 2つの車両の文書がいつも同じ状態を表すか（資料29 8.2 E10：借りられる ⇔ available） */
function checkConsistent(world) {
  for (const o of world.db.all("vehicleOps")) {
    const v = world.db.doc("vehicles", o.id);
    const expect = o.status === "available" && !o.dummy;
    if (v.rentable !== expect) throw new Error(`${o.id}: rentable=${v.rentable} なのに status=${o.status}`);
    if (v.stationId !== o.stationId) throw new Error(`${o.id}: stationId が食い違う`);
    const list = ["candidate", "mountFault", "deviceFault", "notReceived"].filter((k) => o.marks[k]);
    const codes = { candidate: "candidate", mountFault: "mount_fault", deviceFault: "device_fault", notReceived: "not_received" };
    if (JSON.stringify(list.map((k) => codes[k])) !== JSON.stringify(o.markList)) throw new Error(`${o.id}: markList が marks と食い違う`);
  }
}

module.exports = { makeWorld, checkConsistent, MASTER_HEX, T0 };
