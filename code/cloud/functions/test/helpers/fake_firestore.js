// テスト用の小さな Firestore のまね（v2.2 の test/fake_firestore.js を写して直した。資料29 9章）
// - トランザクションは「読むのを全部先に」を確かめる（Firestore の決まり）
// - 楽観的な同時実行の制御をまねる：読んだ文書・問い合わせたコレクションが、書く前にほかから変わっていたらやり直す
// - 時刻は Date のまま持つ（本物は timestamp で返すが、src/io/firestore.js が Date に直すので同じに扱える）
"use strict";

const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const isMap = (v) => v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);
const val = (x) => (x instanceof Date ? x.getTime() : x);

function deepMerge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isMap(v) && isMap(a[k]) ? deepMerge(a[k], v) : v;
  return out;
}
const getPath = (d, f) => f.split(".").reduce((o, k) => (o == null ? undefined : o[k]), d);

class DocSnap {
  constructor(ref, data) {
    this.ref = ref;
    this.id = ref.id;
    this._d = clone(data);
    this.exists = data !== undefined;
  }
  data() { return clone(this._d); }
  get(f) { return this._d ? getPath(this._d, f) : undefined; }
}

class QuerySnap {
  constructor(docs) { this.docs = docs; this.empty = docs.length === 0; this.size = docs.length; }
  forEach(fn) { this.docs.forEach(fn); }
}

class DocRef {
  constructor(db, col, id) { this.db = db; this.col = col; this.id = id; this.path = `${col}/${id}`; }
  async get() { return new DocSnap(this, this.db._read(this)); }
  async set(d, o) { this.db._write(this, d, o && o.merge); }
  async update(d) {
    if (this.db._read(this) === undefined) throw new Error(`not found ${this.path}`);
    this.db._write(this, d, true);
  }
  async delete() { this.db._delete(this); }
}

class Query {
  constructor(db, col, filters = [], order = [], lim = null) { Object.assign(this, { db, col, filters, order, lim }); }
  where(f, op, v) { return new Query(this.db, this.col, [...this.filters, [f, op, v]], this.order, this.lim); }
  orderBy(f, dir = "asc") { return new Query(this.db, this.col, this.filters, [...this.order, [f, dir]], this.lim); }
  limit(n) { return new Query(this.db, this.col, this.filters, this.order, n); }
  async get() { return this._run(); }
  _run() {
    const m = this.db.data[this.col] || {};
    let rows = Object.entries(m).filter(([, d]) => this.filters.every(([f, op, v]) => {
      const raw = getPath(d, f);
      const x = val(raw === undefined ? null : raw);
      const y = Array.isArray(v) ? v.map(val) : val(v);
      switch (op) {
        case "==": return x === y;
        case "in": return y.includes(x);
        case "<": return x !== null && x < y;
        case "<=": return x !== null && x <= y;
        case ">": return x !== null && x > y;
        case ">=": return x !== null && x >= y;
        default: throw new Error(`op ${op}`);
      }
    }));
    for (const [f, dir] of [...this.order].reverse()) {
      rows.sort((a, b) => {
        const x = val(getPath(a[1], f)); const y = val(getPath(b[1], f));
        return (x > y ? 1 : x < y ? -1 : 0) * (dir === "desc" ? -1 : 1);
      });
    }
    if (this.lim != null) rows = rows.slice(0, this.lim);
    return new QuerySnap(rows.map(([id, d]) => new DocSnap(new DocRef(this.db, this.col, id), d)));
  }
}

class ColRef extends Query {
  doc(id) { return new DocRef(this.db, this.col, id || `auto${String(++this.db.autoId).padStart(4, "0")}`); }
}

class Tx {
  constructor(db) { this.db = db; this.writes = []; this.reads = new Map(); this.cols = new Map(); }
  _checkRead() { if (this.writes.length) throw new Error("Firestore transactions require all reads before writes"); }
  async get(x) {
    this._checkRead();
    if (x instanceof DocRef) { this.reads.set(x.path, this.db._ver(x.path)); return x.get(); }
    this.cols.set(x.col, this.db._colVer(x.col));
    return x._run();
  }
  async getAll(...refs) {
    this._checkRead();
    if (refs.length === 0) throw new Error("getAll needs at least one ref");
    return Promise.all(refs.map((r) => { this.reads.set(r.path, this.db._ver(r.path)); return r.get(); }));
  }
  set(ref, d, o) { this.writes.push(() => this.db._write(ref, d, o && o.merge)); return this; }
  update(ref, d) {
    this.writes.push(() => {
      if (this.db._read(ref) === undefined) throw new Error(`update missing ${ref.path}`);
      this.db._write(ref, d, true);
    });
    return this;
  }
  create(ref, d) {
    this.writes.push(() => {
      if (this.db._read(ref) !== undefined) throw new Error(`already exists ${ref.path}`);
      this.db._write(ref, d, false);
    });
    return this;
  }
  _stale() {
    for (const [p, v] of this.reads) if (this.db._ver(p) !== v) return true;
    for (const [c, v] of this.cols) if (this.db._colVer(c) !== v) return true;
    return false;
  }
}

class Batch {
  constructor(db) { this.db = db; this.ops = []; }
  set(ref, d, o) { this.ops.push(() => this.db._write(ref, d, o && o.merge)); return this; }
  update(ref, d) { this.ops.push(() => this.db._write(ref, d, true)); return this; }
  async commit() { this.ops.forEach((f) => f()); }
}

class FakeDb {
  constructor() { this.data = {}; this.vers = new Map(); this.colVers = new Map(); this.autoId = 0; this.txRetries = 0; this.writeLog = []; }
  collection(n) { return new ColRef(this, n); }
  batch() { return new Batch(this); }
  _ver(p) { return this.vers.get(p) || 0; }
  _colVer(c) { return this.colVers.get(c) || 0; }
  _read(ref) { const c = this.data[ref.col]; return c ? c[ref.id] : undefined; }
  _bump(ref) {
    this.vers.set(ref.path, this._ver(ref.path) + 1);
    this.colVers.set(ref.col, this._colVer(ref.col) + 1);
  }
  _write(ref, d, merge) {
    for (const [k, v] of Object.entries(d)) if (v === undefined) throw new Error(`undefined を書こうとした ${ref.path}.${k}`);
    this.data[ref.col] = this.data[ref.col] || {};
    const cur = this.data[ref.col][ref.id];
    this.data[ref.col][ref.id] = clone(merge && cur ? deepMerge(cur, d) : d);
    this.writeLog.push(ref.path);
    this._bump(ref);
  }
  _delete(ref) { if (this.data[ref.col]) delete this.data[ref.col][ref.id]; this._bump(ref); }
  async runTransaction(fn, { maxAttempts = 5 } = {}) {
    for (let i = 0; i < maxAttempts; i++) {
      const tx = new Tx(this);
      const out = await fn(tx);
      if (tx._stale()) { this.txRetries++; continue; } // ほかが先に書いた → やり直す
      tx.writes.forEach((w) => w());
      return out;
    }
    throw new Error("transaction: too much contention");
  }
  // --- テスト用 ---
  seed(col, id, d) { this.data[col] = this.data[col] || {}; this.data[col][id] = clone(d); }
  doc(col, id) { const c = this.data[col]; return c && c[id] ? clone(c[id]) : undefined; }
  all(col) { return Object.entries(this.data[col] || {}).map(([id, d]) => ({ id, ...clone(d) })); }
}

module.exports = { FakeDb };
