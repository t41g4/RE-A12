// 関数が使う道具（Firestore・時刻・設定値・親の鍵・ログ）をまとめる
// 本番は index.js が、テストは偽の Firestore と決まった時刻で作る。
"use strict";

const { loadConfig } = require("./io/config");
const { idMaker } = require("./io/firestore");
const { parseMasterKey } = require("./crypto");

/**
 * @param {object} p
 * @param {object} p.db            Firestore（Admin SDK）か偽物
 * @param {() => string} p.masterKeyHex 親の鍵（16進数の64文字）を返す
 * @param {() => Date} [p.now]
 * @param {() => Promise<object>} [p.config] 設定値（省略時は config/system を60秒覚えて読む）
 * @param {(msg:string, data?:object) => void} [p.log]
 */
function makeDeps(p) {
  const log = p.log || (() => {});
  let master = null;
  let masterHex = null;
  return {
    db: p.db,
    now: p.now || (() => new Date()),
    log,
    newId: idMaker(p.db),
    config: p.config || (() => loadConfig(p.db, { log })),
    master() {
      const hex = p.masterKeyHex();
      if (!master || hex !== masterHex) { master = parseMasterKey(hex); masterHex = hex; }
      return master;
    },
  };
}

module.exports = { makeDeps };
