// 設定値を読む（資料29 4.7、資料24 11章）
// config/system を読み、関数の中で60秒だけ覚えておく【仮】T42。
// 文書がない・項目がないときは既定（core/codes.js）を使い、ログに残す。
"use strict";

const { CONFIG_DEFAULTS } = require("../core/codes");

const CACHE_MS = 60 * 1000;
let cache = null; // { at, cfg }

/** 文書の値と既定を合わせる。数でない値は既定に戻す（null を許す項目は null も受ける） */
function mergeConfig(doc, log = () => {}) {
  const cfg = { ...CONFIG_DEFAULTS };
  const missing = [];
  for (const k of Object.keys(CONFIG_DEFAULTS)) {
    const v = doc ? doc[k] : undefined;
    const nullable = CONFIG_DEFAULTS[k] === null;
    if (v === undefined) { missing.push(k); continue; }
    if (v === null && nullable) { cfg[k] = null; continue; }
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) cfg[k] = v;
    else missing.push(k);
  }
  if (missing.length) log("config/system に無い・形の違う項目があるので既定を使いました", { keys: missing });
  return Object.freeze(cfg);
}

async function loadConfig(db, { nowMs = Date.now(), log } = {}) {
  if (cache && nowMs - cache.at < CACHE_MS) return cache.cfg;
  const snap = await db.collection("config").doc("system").get();
  const cfg = mergeConfig(snap.exists ? snap.data() : null, log);
  cache = { at: nowMs, cfg };
  return cfg;
}

/** テスト用：覚えている値を捨てる */
function clearConfigCache() { cache = null; }

module.exports = { loadConfig, mergeConfig, clearConfigCache, CACHE_MS };
