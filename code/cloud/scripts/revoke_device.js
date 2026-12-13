#!/usr/bin/env node
/**
 * デバイスを失効させる（受け付けない印。資料21 4.4）。その番号の結果・同期を受け取らず、指示にも印を付けなくなる
 *
 *   node scripts/revoke_device.js --project <ID> --device DEV-0001
 */
"use strict";
const { db, arg, fail, run } = require("./_admin");

const deviceId = arg("device");
if (!deviceId) fail("使い方: node scripts/revoke_device.js --project <ID> --device DEV-0001");

run(async () => {
  const ref = db().collection("devices").doc(deviceId);
  const s = await ref.get();
  if (!s.exists) fail(`デバイス ${deviceId} は登録されていません`);
  await ref.set({ revoked: true, revokedAt: new Date() }, { merge: true });
  console.log(`失効させました：${deviceId}${s.get("vehicleId") ? `（車両 ${s.get("vehicleId")} に付いたまま。交換は管理Web で）` : ""}`);
});
