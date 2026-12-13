// 1分ごとの見回り sweepDeadlines（資料29 5.15、資料24 9章）
// 期限を過ぎた文書を探し、車両ごとに別のトランザクションで settle する。判断は関数と同じ settle を使う。
"use strict";

const { queryDocs, readBundle, applyPlan } = require("../io/firestore");
const { settle } = require("../core/settle");
const { runTx } = require("./common");

async function sweepDeadlines(deps) {
  const db = deps.db;
  const cfg = await deps.config();
  const now = deps.now();
  const lim = cfg.sweepLimit;
  const q = (col, f, v, tf) => db.collection(col).where(f, "==", v).where(tf, "<=", now).orderBy(tf).limit(lim);
  const found = await Promise.all([
    queryDocs(null, q("reservations", "status", "active", "expiresAt")).then((l) => l.map((d) => ({ v: d.vehicleId, reservationId: d.id }))),
    queryDocs(null, q("uses", "result", "waiting", "resultDeadline")).then((l) => l.map((d) => ({ v: d.vehicleId, useId: d.id }))),
    queryDocs(null, q("uses", "report", "open", "reportDeadline")).then((l) => l.map((d) => ({ v: d.vehicleId, useId: d.id }))),
    queryDocs(null, q("uses", "startPending", true, "startDeadline")).then((l) => l.map((d) => ({ v: d.vehicleId, useId: d.id }))),
    queryDocs(null, q("rentalRequests", "status", "open", "expiresAt")).then((l) => l.map((d) => ({ v: d.vehicleId, requestId: d.id }))),
  ]);

  // 車両ごとにまとめる（重なりを除く）
  const byVehicle = new Map();
  for (const f of found.flat()) {
    if (!f.v) continue;
    const e = byVehicle.get(f.v) || { useIds: new Set(), reservationIds: new Set(), requestIds: new Set() };
    if (f.useId) e.useIds.add(f.useId);
    if (f.reservationId) e.reservationIds.add(f.reservationId);
    if (f.requestId) e.requestIds.add(f.requestId);
    byVehicle.set(f.v, e);
  }

  let ok = 0;
  let failed = 0;
  for (const [vehicleId, e] of byVehicle) {
    try {
      await runTx(deps, async (tx, k) => {
        const b = await readBundle(tx, db, vehicleId, {
          useIds: [...e.useIds], reservationIds: [...e.reservationIds], requestIds: [...e.requestIds],
        });
        if (!b) return;
        const w = k.work(b);
        settle(w);
        applyPlan(tx, db, w.plan);
      });
      ok++;
    } catch (err) {
      failed++;
      deps.log("見回りで1台が失敗した（続ける）", { vehicleId, error: String(err && err.stack || err) });
    }
  }
  return { vehicles: byVehicle.size, ok, failed };
}

module.exports = { sweepDeadlines };
