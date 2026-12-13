#!/usr/bin/env node
/**
 * デバイスを登録し、ファームの secrets.h に書く値を表示する（資料21 4.4。v2.2 の provision_device.js を直した）
 * デバイスの鍵は親の鍵から計算する（ADR-044 の2）。鍵そのものはクラウドに置かない。
 *
 * 親の鍵は標準入力で渡す（ファイルに残さない。資料21 4.4）：
 *   gcloud secrets versions access latest --secret=DEVICE_MASTER_KEY --project <ID> \
 *     | node scripts/provision_device.js --project <ID> --device DEV-0001 --vehicle V-0001 --path ble
 *
 *   --path wifi|ble   書き込むファームの版（ADR-042）。ファームを書き換えたら --path を変えて実行し直す
 *   --vehicle         取り付ける車両（省略すると、どの車両にも付けない予備として登録する）
 *   --rotate          鍵の版を1つ上げる（古い版の印は受け付けなくなる。ファームも書き直す）
 */
"use strict";
const path = require("path");
const { db, arg, flag, fail, run, readStdin, FN_DIR } = require("./_admin");
const { parseMasterKey, deviceKey, wifiToken } = require(path.join(FN_DIR, "src", "crypto"));

const DEVICE_RE = /^[A-Za-z0-9-]{1,16}$/; // 【仮】T35（資料29 4.2）
const VEHICLE_RE = /^V-\d{4}$/;
const deviceId = arg("device");
const vehicleId = arg("vehicle");
const p = arg("path");
if (!deviceId || !p) fail("使い方: ... | node scripts/provision_device.js --project <ID> --device DEV-0001 --path ble|wifi [--vehicle V-0001] [--rotate]");
if (!DEVICE_RE.test(deviceId)) fail(`デバイスの番号 "${deviceId}" は使えません（英数字と - の16文字まで）`);
if (vehicleId && !VEHICLE_RE.test(vehicleId)) fail(`車両の番号 "${vehicleId}" は V-0001 の形にしてください`);
if (!["wifi", "ble"].includes(p)) fail("--path は wifi か ble にしてください");

run(async () => {
  let master;
  try { master = parseMasterKey(await readStdin()); } catch (e) { fail(`親の鍵を標準入力で渡してください（${e.message}）`); }
  const fs = db();
  const now = new Date();
  const dref = fs.collection("devices").doc(deviceId);
  const keyVersion = await fs.runTransaction(async (tx) => {
    const d = await tx.get(dref);
    let vops = null;
    const vref = vehicleId ? fs.collection("vehicleOps").doc(vehicleId) : null;
    if (vref) {
      vops = await tx.get(vref);
      if (!vops.exists) fail(`車両 ${vehicleId} がありません。先に seed.js で作ってください`);
      const cur = vops.get("deviceId");
      if (cur && cur !== deviceId) fail(`車両 ${vehicleId} にはデバイス ${cur} が付いています。付け替えは管理Web の「デバイスの整備（交換）」で行ってください`);
    }
    if (d.exists && d.get("revoked")) fail(`デバイス ${deviceId} は失効しています`);
    const otherVehicle = d.exists ? d.get("vehicleId") : null;
    if (vehicleId && otherVehicle && otherVehicle !== vehicleId) fail(`デバイス ${deviceId} は車両 ${otherVehicle} に付いています`);
    const ver = d.exists ? (d.get("keyVersion") || 1) + (flag("rotate") ? 1 : 0) : 1;
    if (d.exists) {
      tx.set(dref, { path: p, keyVersion: ver, vehicleId: vehicleId || otherVehicle || null }, { merge: true });
    } else {
      tx.set(dref, {
        vehicleId: vehicleId || null, path: p, keyVersion: ver, revoked: false, revokedAt: null,
        cur: { useId: null, phase: null, startDelivered: false }, fw: null, cfg: null, boot: null,
        badSigCount: 0, lastBadSigAt: null, lastContactAt: null, createdAt: now,
      });
    }
    if (vref) tx.set(vref, { deviceId, path: p, updatedAt: now }, { merge: true });
    return ver;
  });
  console.log(`登録しました：${deviceId}（鍵の版 ${keyVersion}、${p}${vehicleId ? `、車両 ${vehicleId}` : "、予備"}）`);
  console.log("\n// ファームの secrets.h に書く（secrets.h は公開リポジトリに入れない。名前は T41 で合わせる）");
  console.log(`#define DEVICE_ID "${deviceId}"`);
  console.log(`#define DEVICE_KEY_HEX "${deviceKey(master, deviceId, keyVersion).toString("hex")}"`);
  if (p === "wifi") console.log(`#define WIFI_TOKEN "${wifiToken(master, deviceId, keyVersion)}"`);
  console.log("");
});
