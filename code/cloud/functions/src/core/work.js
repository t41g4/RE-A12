// 判断の作業場（Plan）
// 判断の関数は Firestore に触れず、車両のまとまり（bundle）の中の文書を書き換えながら、
// 「書くこと」の一覧（Plan）を作る。io/apply.js が Plan を Firestore に書く（資料29 3章）。
//
// 文書はメモリの中では `{ id, ...項目 }` の形で持つ（書くときに id を外す）。
// 時刻は Date で持つ（Firestore に書くと timestamp になる。読むときに Date に戻す）。
"use strict";

class Plan {
  constructor() {
    /** @type {Map<string, {col:string,id:string,op:"put"|"merge",data:object}>} */
    this.writes = new Map();
  }
  /** 文書をまるごと書く（読んだ文書を書き換えたとき・新しく作るとき）。data は参照で持つので、あとの変更も書かれる */
  put(col, doc) {
    if (!doc || !doc.id) throw new Error(`put: id がない (${col})`);
    this.writes.set(`${col}/${doc.id}`, { col, id: doc.id, op: "put", data: doc });
    return doc;
  }
  /** 読んでいない文書の一部の項目だけを書く（入れ子のまとまりは使わない） */
  merge(col, id, patch) {
    const key = `${col}/${id}`;
    const cur = this.writes.get(key);
    if (cur && cur.op === "put") Object.assign(cur.data, patch);
    else if (cur) Object.assign(cur.data, patch);
    else this.writes.set(key, { col, id, op: "merge", data: { ...patch } });
  }
  has(col, id) { return this.writes.has(`${col}/${id}`); }
  get size() { return this.writes.size; }
  /** テスト用：書く文書を「コレクション → [文書]」で返す */
  byCollection() {
    const out = {};
    for (const w of this.writes.values()) (out[w.col] ||= []).push({ op: w.op, ...w.data, id: w.id });
    return out;
  }
}

/**
 * 判断に使う作業場を作る
 * @param {object} b    車両のまとまり（io/bundle.js）
 * @param {Date} now    呼び出しの最初に取った時刻（資料29 4.8）
 * @param {object} cfg  設定値
 * @param {(col:string)=>string} newId  自動の ID を作る
 */
function newWork(b, now, cfg, newId) {
  return { b, now, cfg, newId, plan: new Plan(), log: [] };
}

// --- 時刻 -------------------------------------------------------------------
const ms = (d) => (d == null ? null : d instanceof Date ? d.getTime() : typeof d === "number" ? d : new Date(d).getTime());
const addSec = (d, sec) => new Date(ms(d) + sec * 1000);
/** 期限を過ぎたか。ちょうど締め切りの時刻は「過ぎた」（資料29 8.1 U4） */
const passed = (deadline, now) => deadline != null && ms(deadline) <= ms(now);
const iso = (d) => (d == null ? null : new Date(ms(d)).toISOString());

module.exports = { Plan, newWork, ms, addSec, passed, iso };
