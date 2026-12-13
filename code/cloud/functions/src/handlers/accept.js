// 結果の受け取り（資料29 6章の acceptResult、資料24 5.1・5.2）
// BLE 版の中継（relayResults）と Wi-Fi 版の同期（deviceSync）が、結果1件ごとに使う。
// 読み取りは呼ぶ側がトランザクションの最初に済ませ、ここでは判断だけを行う。
"use strict";

const { verifyResultSig } = require("../crypto");
const { parseResult, resultIdOf, unreadableIdOf, isUseId, storeUnreadable, decideResult } = require("../core/results");

/** 受け取らない（受け取りの確認を返さない）とき。トランザクションの外で記録する（資料24 5.2 の4） */
class RejectError extends Error {
  constructor(reason, deviceId) {
    super(`result rejected: ${reason}`);
    this.name = "RejectError";
    this.reason = reason; // device（登録がない・失効）／signature（印が合わない・dev が違う）
    this.deviceId = deviceId || null;
  }
}

/** 結果の文字列を先に読む（純粋。トランザクションの前に使ってよい） */
function preParse(item) {
  const p = parseResult(item.r);
  return { p, useId: p.ok && isUseId(p.use) ? p.use : null };
}

/** 結果の番号（読めないときは文脈のデバイスと印から作る） */
const idFor = (p, deviceId, item) => (p.ok ? resultIdOf(p) : unreadableIdOf(deviceId, item.s));

/**
 * @param {object} w  作業場（settle のあと。車両がわからないときは w.b が null）
 * @param {Buffer} master 親の鍵
 * @param {object} x { item, p, id, device（文脈のデバイス）, existing（同じ番号の結果があるか）, use, via, scene, mixed }
 * @returns {{id:string, dup:boolean, doc:object|null}}
 */
function acceptDecide(w, master, x, log = () => {}) {
  const dev = x.device;
  if (!dev || dev.revoked) throw new RejectError("device", dev ? dev.id : null);
  if (!verifyResultSig(master, dev, x.item.r, x.item.s)) throw new RejectError("signature", dev.id);
  if (x.p.ok && x.p.dev !== dev.id) throw new RejectError("signature", dev.id); // ほかのデバイスの結果の流用（資料24 5.2 の5）
  if (x.existing) return { id: x.id, dup: true, doc: null }; // 重複：受け取りの確認だけ（FR-C7③）

  const vctx = { deviceId: dev.id, via: x.via, scene: x.scene, vehicleId: w.b ? w.b.vehicleId : dev.vehicleId || null };
  if (!x.p.ok) return { id: x.id, dup: false, doc: storeUnreadable(w, x.id, x.item, vctx, x.p.reason, x.p) };
  const use = x.use;
  if (!w.b || !use || use.deviceId !== dev.id) {
    return { id: x.id, dup: false, doc: storeUnreadable(w, x.id, x.item, vctx, "unknown_use", x.p) };
  }
  if (use.phase !== "returned") {
    // 起きないはず（利用1回がまだ返却されていない）。読めないと同じに扱い、ログに残す【仮】T42（資料24 5.3）
    log("返却されていない利用1回の結果が届いた", { resultId: x.id, useId: use.id });
    return { id: x.id, dup: false, doc: storeUnreadable(w, x.id, x.item, vctx, "use_active", x.p) };
  }
  const doc = decideResult(w, {
    id: x.id, item: x.item, p: x.p, use, via: x.via, scene: x.scene, mixed: !!x.mixed, device: dev, request: w.b.request,
  });
  return { id: x.id, dup: false, doc };
}

/**
 * 受け取らなかった結果を記録する（トランザクションの外）：デバイスの badSigCount を1増やし、ログに残す
 */
async function recordReject(deps, err, extra) {
  deps.log("結果を受け取らなかった", { reason: err.reason, deviceId: err.deviceId, ...extra });
  if (!err.deviceId) return;
  try {
    await deps.db.runTransaction(async (tx) => {
      const r = deps.db.collection("devices").doc(err.deviceId);
      const s = await tx.get(r);
      if (!s.exists) return;
      const n = (s.data().badSigCount || 0) + 1;
      tx.set(r, { badSigCount: n, lastBadSigAt: deps.now() }, { merge: true });
    });
  } catch (e) {
    deps.log("badSigCount を書けなかった", { error: String(e) });
  }
}

module.exports = { RejectError, preParse, idFor, acceptDecide, recordReject };
