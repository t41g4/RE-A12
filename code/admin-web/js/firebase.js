// Firebase とのつなぎ（資料30 1章・4.1〜4.3）と、デモデータとの切り替え（資料30 9章）
//
// config.js（公開リポジトリに置かない。config.example.js を写して作る）があれば Firebase につなぐ。
//   - window.ADMIN_WEB_CONFIG.emulator があればエミュレータにつなぐ（T42 の関数ができる前後の確かめ用）
// config.js がなければ、デモデータ（demo.js）で動く。
//
// 画面からは、どちらでも同じ形で使う：
//   onAuth / signIn / signOut / refreshRole / watchQuery / watchDoc / call
// 読み取りで返すデータは、Firestore の時刻をミリ秒の数に変えたふつうのオブジェクト（デモと同じ形）。

import { createDemoBackend } from "./demo.js";

// Firebase JS SDK の版。CDN から読む版は固定する（資料30 1章）。既存の管理Web（HTML/vehicle-admin）と同じ版【事実】
export const FIREBASE_SDK_VERSION = "12.19.0";
const CDN = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;

export const CALL_TIMEOUT_MS = 15000; // 関数を待つのは 15 秒まで【仮】資料29

let backendPromise = null;

/** 画面ごとに1回だけ作る */
export function getBackend() {
  if (!backendPromise) {
    const cfg = typeof window !== "undefined" ? window.ADMIN_WEB_CONFIG : null;
    backendPromise = cfg && cfg.firebase ? createLiveBackend(cfg) : Promise.resolve(createDemoBackend());
  }
  return backendPromise;
}

/** Firestore の時刻（toMillis を持つもの）を、ミリ秒の数に変える。中のまとまり・並びも変える */
export function plain(v) {
  if (v == null || typeof v !== "object") return v;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (Array.isArray(v)) return v.map(plain);
  const o = {};
  for (const [k, x] of Object.entries(v)) o[k] = plain(x);
  return o;
}

async function createLiveBackend(cfg) {
  const [{ initializeApp }, A, F, Fn] = await Promise.all([
    import(`${CDN}/firebase-app.js`),
    import(`${CDN}/firebase-auth.js`),
    import(`${CDN}/firebase-firestore.js`),
    import(`${CDN}/firebase-functions.js`),
  ]);
  const app = initializeApp(cfg.firebase);
  const auth = A.getAuth(app);
  const db = F.getFirestore(app);
  const fns = Fn.getFunctions(app, cfg.region || "asia-northeast1");

  const emu = cfg.emulator;
  if (emu) {
    const host = emu.host || "127.0.0.1";
    A.connectAuthEmulator(auth, `http://${host}:${emu.authPort || 9099}`, { disableWarnings: true });
    F.connectFirestoreEmulator(db, host, emu.firestorePort || 8080);
    Fn.connectFunctionsEmulator(fns, host, emu.functionsPort || 5001);
  }

  const toUser = async (u, force = false) => {
    if (!u) return null;
    const tok = await u.getIdTokenResult(force);
    return { uid: u.uid, email: u.email, name: u.displayName || u.email, role: tok.claims.role ?? null };
  };

  const buildQuery = (col, q = {}) => {
    const parts = [];
    for (const [f, op, v] of q.where || []) parts.push(F.where(f, op, v));
    if (q.orderBy) parts.push(F.orderBy(q.orderBy[0], q.orderBy[1] || "asc"));
    if (q.limit) parts.push(F.limit(q.limit));
    return F.query(F.collection(db, col), ...parts);
  };

  return {
    mode: emu ? "emulator" : "live",
    modeLabel: emu ? `エミュレータ（${cfg.firebase.projectId}）` : cfg.firebase.projectId,

    onAuth(cb) {
      // 身分証が新しくなったとき（役割の付け替えを含む）にも呼ばれる（資料30 4.1）
      return A.onIdTokenChanged(auth, async (u) => cb(await toUser(u)));
    },
    async signIn(email, password) {
      await A.signInWithEmailAndPassword(auth, email, password);
    },
    async signOut() {
      await A.signOut(auth);
    },
    async refreshRole() {
      const u = await toUser(auth.currentUser, true);
      return u ? u.role : null;
    },

    watchQuery(col, q, cb, onError) {
      return F.onSnapshot(buildQuery(col, q),
        (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...plain(d.data()) }))),
        (err) => onError && onError(err));
    },
    watchDoc(col, id, cb, onError) {
      return F.onSnapshot(F.doc(db, col, id),
        (d) => cb(d.exists() ? { id: d.id, ...plain(d.data()) } : null),
        (err) => onError && onError(err));
    },

    async call(name, input) {
      const res = await Fn.httpsCallable(fns, name, { timeout: CALL_TIMEOUT_MS })(input);
      return res.data;
    },
  };
}
