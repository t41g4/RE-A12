// 関数の入口に共通の部品
"use strict";

const { newWork } = require("../core/work");
const { settle } = require("../core/settle");
const { readBundle, readDoc, applyPlan } = require("../io/firestore");
const { notFound } = require("../errors");

/**
 * トランザクションを1つ動かす。やり直されたときは now を取り直す（資料29 4.8）
 * fn(tx, k) の k：{ now, cfg, work(b) }
 */
async function runTx(deps, fn) {
  const cfg = await deps.config();
  return deps.db.runTransaction(async (tx) => {
    const now = deps.now();
    const work = (b) => newWork(b, now, cfg, deps.newId);
    return fn(tx, { now, cfg, work });
  });
}

/** 車両のまとまりを読み、期限を当てた作業場を返す。車両がなければ vehicle_not_found */
async function settledWork(tx, deps, k, vehicleId, opts) {
  const b = await readBundle(tx, deps.db, vehicleId, opts);
  if (!b) notFound("vehicle_not_found");
  const w = k.work(b);
  settle(w);
  return w;
}

/** 本人の文書を読む。ない・他人のものは not-found（あるかどうかを教えない。資料24 4.1） */
async function readOwn(tx, deps, col, id, uid, reason) {
  const d = await readDoc(tx, deps.db, col, id);
  if (!d || d.uid !== uid) notFound(reason);
  return d;
}

const finish = (tx, deps, w, response) => {
  applyPlan(tx, deps.db, w.plan);
  return response;
};

module.exports = { runTx, settledWork, readOwn, finish };
