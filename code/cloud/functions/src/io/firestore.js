// Firestore の読み書きの部品（資料29 3章の io/）
// 読むときは timestamp を Date に直し、文書を `{ id, ...項目 }` の形にする。
// 書くときは id を外し、undefined の項目を除く。
"use strict";

const { makeBundle } = require("../core/bundle");

/** timestamp（toDate を持つもの）を Date に直す（入れ子も） */
function fromStore(v) {
  if (v == null) return v;
  if (v instanceof Date) return v;
  if (typeof v.toDate === "function") return v.toDate();
  if (Array.isArray(v)) return v.map(fromStore);
  if (typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = fromStore(x);
    return out;
  }
  return v;
}

/** 書く前に undefined を除く（入れ子も）。Date はそのまま（Firestore が timestamp にする） */
function toStore(v) {
  if (v === undefined) return undefined;
  if (v === null || v instanceof Date || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.filter((x) => x !== undefined).map(toStore);
  if (typeof v.toDate === "function") return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const y = toStore(x);
    if (y !== undefined) out[k] = y;
  }
  return out;
}

/** スナップショットを `{ id, ...項目 }` に。なければ null */
function plain(snap) {
  if (!snap || !snap.exists) return null;
  return { ...fromStore(snap.data()), id: snap.id };
}

const ref = (db, col, id) => db.collection(col).doc(id);

/** トランザクションの中で文書を読む（なければ null） */
async function readDoc(tx, db, col, id) {
  if (!id) return null;
  return plain(await tx.get(ref(db, col, id)));
}

async function readMany(tx, db, col, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  if (list.length === 0) return [];
  const snaps = await tx.getAll(...list.map((id) => ref(db, col, id)));
  return snaps.map(plain).filter(Boolean);
}

async function queryDocs(txOrNull, q) {
  const snap = txOrNull ? await txOrNull.get(q) : await q.get();
  return snap.docs.map(plain);
}

/**
 * 車両のまとまりを、トランザクションの中でまとめて読む（資料29 4.3）
 * @param {object} opts
 * @param {string[]} [opts.useIds]  今の利用1回のほかに読む利用1回
 * @param {string[]} [opts.reservationIds]
 * @param {string[]} [opts.requestIds]
 * @param {boolean} [opts.device]   付いているデバイスを読む
 * @param {boolean} [opts.beat]     deviceBeats を読む
 * @param {object} [opts.preloaded] すでに読んだ文書（同じ文書を2つの物にしないため）：{ uses:[], device }
 * @returns {Promise<object|null>} 車両がなければ null
 */
async function readBundle(tx, db, vehicleId, opts = {}) {
  const [vs, os] = await tx.getAll(ref(db, "vehicles", vehicleId), ref(db, "vehicleOps", vehicleId));
  const vehicle = plain(vs);
  const ops = plain(os);
  if (!vehicle || !ops) return null;
  const cur = ops.cur || {};
  const pre = opts.preloaded || {};
  const preUses = (pre.uses || []).filter(Boolean);
  const preUseIds = new Set(preUses.map((u) => u.id));

  const reservations = await readMany(tx, db, "reservations", [cur.reservationId, ...(opts.reservationIds || [])]);
  const requests = await readMany(tx, db, "rentalRequests", [cur.requestId, ...(opts.requestIds || [])]);
  const uses = [
    ...preUses,
    ...(await readMany(tx, db, "uses", [cur.useId, ...(opts.useIds || [])].filter((id) => !preUseIds.has(id)))),
  ];
  let device = null;
  if (ops.deviceId && pre.device && pre.device.id === ops.deviceId) device = pre.device;
  else if (ops.deviceId && opts.device) device = await readDoc(tx, db, "devices", ops.deviceId);
  const beat = ops.deviceId && opts.beat ? await readDoc(tx, db, "deviceBeats", ops.deviceId) : null;
  const tickets = await queryDocs(
    tx,
    db.collection("tickets").where("vehicleId", "==", vehicleId).where("state", "in", ["open", "working"]),
  );
  return makeBundle({ vehicleId, vehicle, ops, reservations, requests, uses, device, beat, tickets });
}

/** Plan を書く（資料29 3章の io/apply.js）。トランザクションの最後に呼ぶ */
function applyPlan(tx, db, plan) {
  for (const w of plan.writes.values()) {
    const { id: _id, ...data } = w.data;
    if (w.op === "put") tx.set(ref(db, w.col, w.id), toStore(data));
    else tx.set(ref(db, w.col, w.id), toStore(data), { merge: true });
  }
}

/** 自動の ID を作る（Firestore の20文字の ID） */
const idMaker = (db) => (col) => db.collection(col).doc().id;

module.exports = { fromStore, toStore, plain, ref, readDoc, readMany, queryDocs, readBundle, applyPlan, idMaker };
