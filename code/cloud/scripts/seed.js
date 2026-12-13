#!/usr/bin/env node
/**
 * 初期の書き込み：設定値（config/system）・ステーション・車両（v2.2 の seed_config.js を直した。資料29 9章）
 *
 *   node scripts/seed.js --project <ID> --file seed/mvp.example.json
 *
 * - 設定値は、ファイルの config と既定（資料25 3.14）を合わせて、まるごと書く
 * - ステーションは上書きする
 * - 車両は、まだないものだけ作る（状態は「貸出できる」）。あるものは名前・ステーション・ダミーかだけ直す
 *   --reset-vehicles を付けると、状態・印・今の予約などを最初に戻す（デモをやり直すとき。履歴は残る）
 * - デバイスは provision_device.js で登録する
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { db, arg, flag, fail, run, FN_DIR } = require("./_admin");
const { CONFIG_DEFAULTS } = require(path.join(FN_DIR, "src", "core", "codes"));

const file = arg("file");
if (!file) fail("使い方: node scripts/seed.js --project <ID> --file seed/mvp.example.json [--reset-vehicles]");
let spec;
try { spec = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { fail(`${file} を読めません: ${e.message}`); }

const freshOps = (v, now) => ({
  status: "available", statusSince: now, stationId: v.stationId, dummy: !!v.dummy,
  deviceId: null, path: null, marks: {}, markList: [], maintReason: null, pendingAbnormal: null,
  cur: { reservationId: null, requestId: null, useId: null }, unreachableCount: 0,
  lastResult: null, lastInspection: null, lastContactAt: null, lastResolvedAt: null, updatedAt: now,
});

run(async () => {
  const f = db();
  const now = new Date();
  const cfg = { ...CONFIG_DEFAULTS };
  for (const [k, v] of Object.entries(spec.config || {})) {
    if (!(k in CONFIG_DEFAULTS)) fail(`知らない設定値 ${k}`);
    cfg[k] = v;
  }
  await f.collection("config").doc("system").set({ ...cfg, updatedAt: now });
  console.log("config/system を書きました");

  for (const s of spec.stations || []) {
    if (!/^ST-\d{2}$/.test(s.id)) fail(`ステーションの番号 ${s.id} は ST-01 の形にしてください`);
    await f.collection("stations").doc(s.id).set({ name: s.name, lat: s.lat, lng: s.lng, dummy: !!s.dummy });
  }
  console.log(`ステーション ${(spec.stations || []).length} か所を書きました`);

  for (const v of spec.vehicles || []) {
    if (!/^V-\d{4}$/.test(v.id)) fail(`車両の番号 ${v.id} は V-0001 の形にしてください`);
    const oref = f.collection("vehicleOps").doc(v.id);
    const vref = f.collection("vehicles").doc(v.id);
    const cur = await oref.get();
    const pub = { name: v.name || v.id, stationId: v.stationId, dummy: !!v.dummy, updatedAt: now };
    if (!cur.exists || flag("reset-vehicles")) {
      const ops = freshOps(v, now);
      if (cur.exists) { ops.deviceId = cur.get("deviceId") || null; ops.path = cur.get("path") || null; } // デバイスの付け先は残す
      await oref.set(ops);
      await vref.set({ ...pub, rentable: !v.dummy, rentableAt: null });
    } else {
      await oref.set({ stationId: v.stationId, dummy: !!v.dummy, updatedAt: now }, { merge: true });
      await vref.set(pub, { merge: true });
    }
  }
  console.log(`車両 ${(spec.vehicles || []).length} 台を書きました${flag("reset-vehicles") ? "（状態を最初に戻した）" : ""}`);
});
