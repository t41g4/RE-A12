// Wi-Fi 版の同期 deviceSync（IF-S1。資料29 5.14、資料24 7章、資料20 6章）
// HTTP の関数。答えは { status, body } で返し、index.js が送る。
"use strict";

const { syncBody } = require("../core/validate");
const { decideCmd } = require("../core/sync");
const { settle } = require("../core/settle");
const { wifiToken, safeEqualHex, bearerToken } = require("../crypto");
const { ms } = require("../core/work");
const { plain, ref, readDoc, readBundle, queryDocs, applyPlan } = require("../io/firestore");
const { runTx } = require("./common");
const { RejectError, preParse, idFor, acceptDecide, recordReject } = require("./accept");

const reply = (status, body) => ({ status, body });

/** 結果1件を、別のトランザクションで受け取る（1件の失敗がほかに響かないように。資料24 7.3 の1） */
async function acceptOne(deps, devId, item) {
  const { p, useId } = preParse(item);
  return runTx(deps, async (tx, k) => {
    const db = deps.db;
    const device = await readDoc(tx, db, "devices", devId);
    const id = idFor(p, devId, item);
    const existing = await readDoc(tx, db, "results", id);
    const use = useId ? await readDoc(tx, db, "uses", useId) : null;
    const vehicleId = (use && use.deviceId === devId && use.vehicleId) || (device && device.vehicleId) || null;
    const b = vehicleId
      ? await readBundle(tx, db, vehicleId, { device: true, preloaded: { device, uses: use && use.vehicleId === vehicleId ? [use] : [] } })
      : null;
    // 区切りのずれ（資料24 5.7）：返却の受付から今までの間に、同じ車両の次の利用1回が確定していたか
    let mixed = false;
    if (b && use && use.returnAcceptedAt && !existing) {
      const later = await queryDocs(tx, db.collection("uses").where("vehicleId", "==", b.vehicleId).where("startedAt", ">", use.returnAcceptedAt));
      mixed = later.some((x) => x.id !== use.id && ms(x.startedAt) <= ms(k.now));
    }
    const w = k.work(b);
    if (b) settle(w);
    const out = acceptDecide(w, deps.master(), {
      item, p, id, device, existing, use: b && use ? b.uses[use.id] : use, via: "wifi", scene: "sync", mixed,
    }, deps.log);
    applyPlan(tx, db, w.plan);
    return out.id;
  });
}

/** 利用開始が初めて伝わったことを記録する（資料29 5.14 の5） */
async function markDelivered(deps, devId, useId) {
  return runTx(deps, async (tx, k) => {
    const db = deps.db;
    const device = await readDoc(tx, db, "devices", devId);
    if (!device || !device.cur || device.cur.useId !== useId || device.cur.startDelivered) return;
    const use = await readDoc(tx, db, "uses", useId);
    if (!use) return;
    const b = await readBundle(tx, db, use.vehicleId, { device: true, preloaded: { device, uses: [use] } });
    if (!b) return;
    const w = k.work(b);
    settle(w);
    const dev = b.device && b.device.id === devId ? b.device : device;
    dev.cur = { ...dev.cur, startDelivered: true };
    w.plan.put("devices", dev);
    const u = b.uses[useId];
    u.startDeliveredAt = k.now;
    u.startPending = false;
    w.plan.put("uses", u);
    b.ops.unreachableCount = 0; // 受け取りに来たら0に戻す（資料24 6.3）
    w.plan.put("vehicleOps", b.ops);
    applyPlan(tx, db, w.plan);
  });
}

/**
 * @param {object} deps
 * @param {{method:string, headers:object, body:any}} req
 */
async function deviceSync(deps, req) {
  if (req.method !== "POST") return reply(405, { ok: false });
  const body = syncBody(req.body);
  if (!body) return reply(400, { ok: false });
  const db = deps.db;
  const cfg = await deps.config();

  // 確かめ（資料24 7.2）：この読み取り1回だけ
  const device = plain(await ref(db, "devices", body.dev).get());
  if (!device || device.revoked || device.path !== "wifi") return reply(401, { ok: false });
  const token = bearerToken(req.headers && (req.headers.authorization || req.headers.Authorization));
  if (!token || !safeEqualHex(wifiToken(deps.master(), device.id, device.keyVersion), token)) return reply(401, { ok: false });

  // 結果を先に受け取る（資料20 6.4 の1）
  const acked = [];
  for (const item of body.results) {
    try {
      acked.push(await acceptOne(deps, device.id, item));
    } catch (e) {
      if (e instanceof RejectError) await recordReject(deps, e, { via: "wifi", deviceId: device.id });
      else deps.log("結果を受け取れなかった（続ける）", { deviceId: device.id, error: String(e && e.stack || e) });
    }
  }

  // cmd を決める（資料24 7.3）。結果を書いたあとのデバイスの文書を読み直す
  let cur = device.cur;
  if (body.results.length) {
    const fresh = plain(await ref(db, "devices", device.id).get());
    cur = fresh ? fresh.cur : null;
  }
  const { cmd, delivered } = decideCmd(body.use, cur);
  if (delivered) {
    try { await markDelivered(deps, device.id, body.use); }
    catch (e) { deps.log("利用開始が伝わったことを書けなかった", { deviceId: device.id, error: String(e) }); }
  }

  // 書くもの（資料24 7.4）：deviceBeats は毎回。devices は変わったときだけ。最後にやり取りした時刻は60秒ごと
  const now = deps.now();
  const batch = db.batch();
  batch.set(ref(db, "deviceBeats", device.id), { lastSeenAt: now, pend: body.pend });
  const patch = {};
  for (const k of ["fw", "cfg", "boot"]) if (body[k] !== null && body[k] !== device[k]) patch[k] = body[k];
  if (!device.lastContactAt || ms(now) - ms(device.lastContactAt) >= cfg.contactWriteSec * 1000) {
    patch.lastContactAt = now;
    if (device.vehicleId) batch.set(ref(db, "vehicleOps", device.vehicleId), { lastContactAt: now }, { merge: true });
  }
  if (Object.keys(patch).length) batch.set(ref(db, "devices", device.id), patch, { merge: true });
  await batch.commit();

  return reply(200, { ok: true, acked, cmd, next: cfg.wifiPollSec });
}

module.exports = { deviceSync, acceptOne, markDelivered };
