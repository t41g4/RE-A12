// デモデータで動く作り（資料30 9章。v2.2 の demoBackend をまねた）
// - Firebase の設定（config.js）がないときに使う。見出しの帯に「デモデータ」と出す
// - データの形は Firestore と同じ（資料25 3章）。時刻だけミリ秒の数にしている
// - 画面は HTML ごとに分かれているので、データはブラウザの localStorage に置き、
//   ほかのタブの変更も storage イベントで届く（2つのタブで「同時に操作したとき」を試せる。資料30 7章）
// - 関数（IF-W02〜W05）は、資料29 5.10〜5.13 の処理をこのファイルの中でまねる。本物は T42 で作る
// - ステーションは code/cloud/seed/mvp.example.json と同じ（ADR-056、T62）
// - ブラウザのコンソールから demo.receiveResult("V-9006", "A") などで「結果が届いた」をまねられる（W-M3 の確かめ用）。"M" で中度判定（T61）

const STORE_KEY = "re-a12-admin-web-demo-v1";
const SESSION_KEY = "re-a12-admin-web-demo-user";
const MIN = 60000, HOUR = 3600000, DAY = 86400000;

// デモのアカウント。パスワードはすべて demo（画面に出す。本物のアカウントではない）
export const DEMO_ACCOUNTS = [
  { email: "staff@demo", name: "整備A（デモ）", role: "staff" },
  { email: "staff2@demo", name: "整備B（デモ）", role: "staff" },
  { email: "viewer@demo", name: "閲覧（デモ）", role: "viewer" },
  { email: "admin@demo", name: "管理（デモ）", role: "admin" },
  { email: "rider@demo", name: "利用者（デモ）", role: "rider" },
  { email: "norole@demo", name: "役割なし（デモ）", role: null },
];
export const DEMO_PASSWORD = "demo";

// ---------------------------------------------------------------------------
// 最初のデータ
// ---------------------------------------------------------------------------

let autoId = 0;
function newId(prefix) {
  autoId += 1;
  return `${prefix}${Date.now().toString(36)}${autoId.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function ops(id, status, o = {}) {
  const marks = o.marks || {};
  const map = { candidate: "candidate", mountFault: "mount_fault", deviceFault: "device_fault", notReceived: "not_received" };
  return {
    status, statusSince: o.statusSince ?? Date.now() - DAY, stationId: o.stationId ?? "ST-01", dummy: id.startsWith("V-9"),
    deviceId: o.deviceId ?? null, path: o.path ?? null, marks,
    markList: Object.keys(map).filter((k) => marks[k]).map((k) => map[k]),
    maintReason: o.maintReason ?? null, pendingAbnormal: o.pendingAbnormal ?? null,
    cur: { reservationId: null, requestId: null, useId: null, ...(o.cur || {}) },
    unreachableCount: o.unreachableCount ?? 0, lastResult: o.lastResult ?? null, lastInspection: o.lastInspection ?? null,
    lastContactAt: o.lastContactAt ?? Date.now() - 30 * MIN, lastResolvedAt: o.lastResolvedAt ?? null, updatedAt: Date.now(),
  };
}

function device(id, vehicleId, path, o = {}) {
  return {
    vehicleId, path, keyVersion: 1, revoked: o.revoked ?? false, revokedAt: o.revoked ? Date.now() - 3 * DAY : null,
    cur: { useId: null, phase: null, startDelivered: false }, fw: o.fw ?? `1.0.0-${path}`, cfg: o.cfg ?? "C-2026.12.11-01",
    boot: o.boot ?? "ok", badSigCount: 0, lastBadSigAt: null, createdAt: Date.now() - 10 * DAY,
  };
}

function result(id, vehicleId, useId, j, at, o = {}) {
  const [dev, seq] = [id.replace(/-\d+$/, ""), Number(id.split("-").pop())];
  return {
    dev, seq, useId, vehicleId, raw: "(デモ)", sig: "0".repeat(64), via: o.via ?? "wifi", scene: o.scene ?? "sync",
    receivedAt: at, timing: o.timing ?? "on_time", handling: o.handling ?? "applied", mixed: false, mount: o.mount ?? "ok",
    unreadable: null, fmt: 1, j, why: o.why, tdev: o.tdev ?? 2.4, trng: o.trng ?? 3.1,
    qc: { drop: 0, clip: 0, g: 9.81, stuck: 0, nmove: o.nmove ?? 48, savef: 0 },
    bat: null, cfg: "C-2026.12.11-01", fw: o.fw ?? "1.0.0-wifi", lost: 0, npos: j === "A" ? 9 : j === "M" ? 4 : 0, mc: j === "A" ? 5 : j === "M" ? 2 : 0,
    lmax: j === "A" ? -3.2 : j === "M" ? -8.5 : -14.8, dur: 900,
  };
}

function ticket(vehicleId, kind, reasonCode, createdAt, o = {}) {
  const priority = { maintenance: "high", candidate: "medium", mount: "low", device: "low" }[kind];
  return {
    vehicleId, kind, priority, state: o.state ?? "open", reasonCode, createdAt, workingAt: o.workingAt ?? null,
    closedAt: null, closedBy: null, closeReason: null, suspectedSince: o.suspectedSince ?? null,
    refs: { resultId: o.resultId ?? null, useId: o.useId ?? null, inspectionId: null },
  };
}

function event(vehicleId, at, from, to, trigger, o = {}) {
  return {
    vehicleId, at, from, to, marksAdded: o.added ?? [], marksRemoved: o.removed ?? [], trigger,
    actor: o.actor ?? { kind: "system", uid: null, name: null },
    refs: { reservationId: null, useId: null, resultId: null, ticketId: null, inspectionId: null, ...(o.refs || {}) },
  };
}

/** ステーション（code/cloud/seed/mvp.example.json と同じ。ST-03 は表示用） */
export const DEMO_STATIONS = {
  "ST-01": { name: "デモ駅前", lat: 35.0, lng: 135.0, dummy: false },
  "ST-02": { name: "デモ公園", lat: 35.003, lng: 135.004, dummy: false },
  "ST-03": { name: "デモ図書館", lat: 34.997, lng: 135.005, dummy: true },
  "ST-04": { name: "デモ商店街", lat: 34.998, lng: 134.996, dummy: false },
  "ST-05": { name: "デモ大学前", lat: 35.005, lng: 134.998, dummy: false },
};
const stationsCopy = () => JSON.parse(JSON.stringify(DEMO_STATIONS));

export function seed(now = Date.now()) {
  const db = { stations: stationsCopy(), vehicleOps: {}, devices: {}, results: {}, tickets: {}, answers: {}, events: {}, inspections: {} };
  const add = (col, id, doc) => { db[col][id] = doc; return id; };
  const dev = { kind: "device", uid: null, name: null };
  const rider = { kind: "rider", uid: null, name: null };
  const staffB = { kind: "staff", uid: "demo-staff2", name: "整備B（デモ）" };

  // V-0001：実車。返却の異常判定で要メンテ（申告は出さない。ADR-049）
  const r1 = add("results", "DEV-0001-000041", result("DEV-0001-000041", "V-0001", "useDemo0001", "A", now - 13 * MIN, { tdev: 3.2, trng: 4.0 }));
  add("results", "DEV-0001-000040", result("DEV-0001-000040", "V-0001", "useDemo0000", "N", now - 2 * DAY));
  const t1 = add("tickets", "tDemo01", ticket("V-0001", "maintenance", "abnormal", now - 13 * MIN, { resultId: r1, useId: "useDemo0001" }));
  add("events", "eDemo01", event("V-0001", now - 40 * MIN, "available", "reserved", "reserved", { actor: rider }));
  add("events", "eDemo02", event("V-0001", now - 35 * MIN, "reserved", "in_use", "rental_confirmed", { actor: rider, refs: { useId: "useDemo0001" } }));
  add("events", "eDemo03", event("V-0001", now - 13 * MIN, "in_use", "maintenance_required", "result_abnormal", { actor: dev, refs: { useId: "useDemo0001", resultId: r1, ticketId: t1 } }));
  db.vehicleOps["V-0001"] = ops("V-0001", "maintenance_required", {
    statusSince: now - 13 * MIN, deviceId: "DEV-0001", path: "wifi",
    maintReason: { kind: "abnormal", resultId: r1, answer: null, at: now - 13 * MIN },
    lastResult: { resultId: r1, j: "A", at: now - 13 * MIN, tdev: 3.2, trng: 4.0, timing: "on_time" }, lastContactAt: now - 1 * MIN,
  });

  // V-9001：点検候補（中度判定・申告「異常は感じなかった」。ADR-049）
  const r2 = add("results", "DEV-9001-000210", result("DEV-9001-000210", "V-9001", "useDemo9001", "M", now - 93 * MIN, { via: "ble", scene: "return", fw: "1.0.0-ble" }));
  add("answers", "useDemo9001_report", { kind: "report", vehicleId: "V-9001", useId: "useDemo9001", requestId: null, resultId: r2, reason: "moderate", answer: "not_felt", shownAt: now - 93 * MIN, answeredAt: now - 92 * MIN });
  const t2 = add("tickets", "tDemo02", ticket("V-9001", "candidate", "moderate_not_felt", now - 93 * MIN, { resultId: r2 }));
  add("events", "eDemo04", event("V-9001", now - 93 * MIN, "in_use", "available", "result_moderate", { actor: dev, added: ["candidate"], refs: { resultId: r2, ticketId: t2 } }));
  db.vehicleOps["V-9001"] = ops("V-9001", "available", {
    deviceId: "DEV-9001", path: "ble", marks: { candidate: { since: now - 93 * MIN, ticketId: t2, resultId: r2 } },
    lastResult: { resultId: r2, j: "M", at: now - 93 * MIN, tdev: 1.8, trng: 2.9, timing: "on_time" }, lastContactAt: now - 93 * MIN,
  });

  // V-9002：取り付け異常（傾きのずれが大きい）
  const r3 = add("results", "DEV-9002-000077", result("DEV-9002-000077", "V-9002", "useDemo9002", "N", now - DAY - 2 * HOUR, { tdev: 18.4, trng: 6.2, mount: "fault" }));
  const t3 = add("tickets", "tDemo03", ticket("V-9002", "mount", "mount", now - DAY - 2 * HOUR, { resultId: r3 }));
  add("events", "eDemo05", event("V-9002", now - DAY - 2 * HOUR, "in_use", "available", "mount_fault", { actor: dev, added: ["mount_fault"], refs: { resultId: r3, ticketId: t3 } }));
  db.vehicleOps["V-9002"] = ops("V-9002", "available", {
    deviceId: "DEV-9002", path: "wifi", marks: { mountFault: { since: now - DAY - 2 * HOUR, ticketId: t3, resultId: r3 } },
    lastResult: { resultId: r3, j: "N", at: now - DAY - 2 * HOUR, tdev: 18.4, trng: 6.2, timing: "on_time" },
  });

  // V-9003：デバイスの不調（貸出のときに2回続けてやり取りできない）
  const t4 = add("tickets", "tDemo04", ticket("V-9003", "device", "unreachable", now - 2 * DAY - 3 * HOUR));
  add("events", "eDemo06", event("V-9003", now - 2 * DAY - 3 * HOUR, "available", "available", "device_fault", { added: ["device_fault"], refs: { ticketId: t4 } }));
  db.vehicleOps["V-9003"] = ops("V-9003", "available", {
    deviceId: "DEV-9003", path: "ble", unreachableCount: 2, lastContactAt: now - 3 * DAY,
    marks: { deviceFault: { since: now - 2 * DAY - 3 * HOUR, ticketId: t4, reason: "unreachable" } },
  });

  // V-9004：点検中（貸出前の確認で「パンクしている」→ 要メンテ → 点検中）
  const t5 = add("tickets", "tDemo05", ticket("V-9004", "maintenance", "precheck_puncture", now - 5 * HOUR, { state: "working", workingAt: now - 4 * HOUR }));
  add("events", "eDemo07", event("V-9004", now - 5 * HOUR, "available", "maintenance_required", "precheck_puncture", { actor: rider, refs: { ticketId: t5 } }));
  add("events", "eDemo08", event("V-9004", now - 4 * HOUR, "maintenance_required", "inspecting", "inspection_started", { actor: staffB, refs: { ticketId: t5 } }));
  db.vehicleOps["V-9004"] = ops("V-9004", "inspecting", {
    statusSince: now - 4 * HOUR, deviceId: "DEV-9004", path: "wifi", stationId: "ST-02", // 拠点で修理中。解除で戻した先を選ぶ（ADR-056）
    maintReason: { kind: "precheck_puncture", resultId: null, answer: null, at: now - 5 * HOUR },
  });

  // V-9005：予約中、V-9006：利用中（操作のボタンを出さない）
  db.vehicleOps["V-9005"] = ops("V-9005", "reserved", { deviceId: "DEV-9005", path: "ble", stationId: "ST-04", statusSince: now - 4 * MIN, cur: { reservationId: "rDemo9005" } });
  db.vehicleOps["V-9006"] = ops("V-9006", "in_use", { deviceId: "DEV-9006", path: "wifi", stationId: "ST-02", statusSince: now - 25 * MIN, cur: { useId: "useDemo9006" } });

  // V-9007：前回の結果が届いていない
  add("events", "eDemo09", event("V-9007", now - 6 * HOUR, "in_use", "available", "result_wait_expired", { added: ["not_received"], refs: { useId: "useDemo9007" } }));
  db.vehicleOps["V-9007"] = ops("V-9007", "available", {
    deviceId: "DEV-9007", path: "ble", stationId: "ST-03", marks: { notReceived: { since: now - 6 * HOUR, useId: "useDemo9007" } }, lastContactAt: now - 6 * HOUR,
  });

  // V-9008：貸出できる（前に「異常なし」で解除した）
  const i1 = add("inspections", "iDemo01", { vehicleId: "V-9008", kind: "resolve", result: "no_issue", falseAlarm: true, mountChecked: true, serviceType: null, oldDeviceId: null, newDeviceId: null, stationId: "ST-05", memo: "空気圧・タイヤとも問題なし", by: { uid: "demo-staff2", name: "整備B（デモ）" }, at: now - 3 * DAY, ticketIds: [] });
  add("events", "eDemo10", event("V-9008", now - 3 * DAY, "maintenance_required", "available", "resolved", { actor: staffB, refs: { inspectionId: i1 } }));
  db.vehicleOps["V-9008"] = ops("V-9008", "available", {
    deviceId: "DEV-9008", path: "wifi", stationId: "ST-05", lastResolvedAt: now - 3 * DAY,
    lastInspection: { inspectionId: i1, result: "no_issue", at: now - 3 * DAY, byName: "整備B（デモ）" },
    lastResult: { resultId: "DEV-9008-000012", j: "N", at: now - 2 * HOUR, tdev: 1.1, trng: 2.0, timing: "on_time" },
  });
  add("results", "DEV-9008-000012", result("DEV-9008-000012", "V-9008", "useDemo9008", "N", now - 2 * HOUR, { tdev: 1.1, trng: 2.0 }));

  // デバイス（交換に使える予備 DEV-0002、失効した DEV-0003 を含む）
  db.devices["DEV-0001"] = device("DEV-0001", "V-0001", "wifi");
  for (const [n, p] of [["9001", "ble"], ["9002", "wifi"], ["9003", "ble"], ["9004", "wifi"], ["9005", "ble"], ["9006", "wifi"], ["9007", "ble"], ["9008", "wifi"]]) {
    db.devices[`DEV-${n}`] = device(`DEV-${n}`, `V-${n}`, p);
  }
  db.devices["DEV-0002"] = device("DEV-0002", null, "wifi");
  db.devices["DEV-0003"] = device("DEV-0003", null, "ble", { revoked: true });
  return db;
}

// ---------------------------------------------------------------------------
// 置き場所（localStorage。読めないときはメモリだけ）
// ---------------------------------------------------------------------------

let memoryDb = null;

function load() {
  try {
    const s = localStorage.getItem(STORE_KEY);
    if (s) {
      const db = JSON.parse(s);
      if (!db.stations) db.stations = stationsCopy(); // T62 より前に保存したデモデータにはステーションがない
      return db;
    }
  } catch { /* 読めないときは作り直す */ }
  if (!memoryDb) memoryDb = seed();
  save(memoryDb);
  return memoryDb;
}

function save(db) {
  memoryDb = db;
  try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); } catch { /* メモリだけで続ける */ }
}

// ---------------------------------------------------------------------------
// 問い合わせ（data.js が使う形。Firestore の where / orderBy / limit の一部だけ）
// ---------------------------------------------------------------------------

function matches(doc, [field, op, value]) {
  const v = field.split(".").reduce((o, k) => (o == null ? undefined : o[k]), doc);
  if (op === "==") return v === value;
  if (op === "in") return value.includes(v);
  if (op === "array-contains") return Array.isArray(v) && v.includes(value);
  throw new Error(`デモで使えない条件: ${op}`);
}

export function runQuery(db, col, q = {}) {
  let rows = Object.entries(db[col] || {}).map(([id, d]) => ({ id, ...d }));
  for (const w of q.where || []) rows = rows.filter((d) => matches(d, w));
  if (q.orderBy) {
    const [f, dir] = q.orderBy;
    rows.sort((a, b) => ((a[f] ?? 0) - (b[f] ?? 0)) * (dir === "desc" ? -1 : 1));
  }
  if (q.limit) rows = rows.slice(0, q.limit);
  return rows;
}

// ---------------------------------------------------------------------------
// 関数（資料29 5.10〜5.13 をまねる）
// ---------------------------------------------------------------------------

export class DemoCallError extends Error {
  constructor(code, reason, field) {
    super(reason || code);
    this.code = code;
    this.details = { reason, field };
  }
}
const fail = (code, reason, field) => { throw new DemoCallError(code, reason, field); };

const VEHICLE_RE = /^V-\d{4}$/;
const STATION_RE = /^ST-\d{2}$/; // 【仮】資料29 4.2
const DEVICE_RE = /^[A-Za-z0-9-]{1,16}$/;
const RESULTS = ["puncture", "low_pressure", "tire_damage", "wheel_damage", "mount_loose", "sensor_fault", "other", "no_issue", "false_alarm"];
const MARK_CODE = { candidate: "candidate", mountFault: "mount_fault", deviceFault: "device_fault", notReceived: "not_received" };

function memoOf(input) {
  const m = String(input.memo ?? "").trim();
  if (m.length > 500) fail("invalid-argument", "bad_input", "memo");
  return m;
}

function vehicleOf(db, input) {
  if (typeof input.vehicleId !== "string" || !VEHICLE_RE.test(input.vehicleId)) fail("invalid-argument", "bad_input", "vehicleId");
  const v = db.vehicleOps[input.vehicleId];
  if (!v) fail("not-found", "vehicle_not_found");
  return v;
}

/** 状態と印を変え、履歴（DT-10）を1件書く（資料29 4.5 の transition のまね） */
function transition(db, vehicleId, to, trigger, actor, { removeMarks = [], refs = {}, now }) {
  const v = db.vehicleOps[vehicleId];
  const removed = [];
  for (const k of removeMarks) {
    if (v.marks[k]) { delete v.marks[k]; removed.push(MARK_CODE[k]); }
  }
  v.markList = Object.keys(MARK_CODE).filter((k) => v.marks[k]).map((k) => MARK_CODE[k]);
  const from = v.status;
  if (to !== from) { v.status = to; v.statusSince = now; }
  v.updatedAt = now;
  db.events[newId("e")] = event(vehicleId, now, from, to, trigger, { actor, removed, refs });
}

function closeTickets(db, vehicleId, kinds, reason, who, now, inspectionId) {
  const ids = [];
  for (const [id, t] of Object.entries(db.tickets)) {
    if (t.vehicleId === vehicleId && kinds.includes(t.kind) && (t.state === "open" || t.state === "working")) {
      Object.assign(t, { state: "closed", closedAt: now, closedBy: { uid: who.uid, name: who.name }, closeReason: reason });
      t.refs = { ...t.refs, inspectionId: inspectionId ?? null };
      ids.push(id);
    }
  }
  return ids;
}

function requireOperator(user) {
  if (!user) fail("unauthenticated");
  if (!["staff", "admin"].includes(user.role)) fail("permission-denied", "role");
  return { kind: "staff", uid: user.uid, name: user.name };
}

export const demoFunctions = {
  startInspection(db, input, user, now) {
    const actor = requireOperator(user);
    const v = vehicleOf(db, input);
    if (v.status === "inspecting") return { status: "inspecting" };
    if (!["maintenance_required", "available"].includes(v.status)) fail("failed-precondition", "not_allowed_state");
    transition(db, input.vehicleId, "inspecting", "inspection_started", actor, { now });
    for (const t of Object.values(db.tickets)) {
      if (t.vehicleId === input.vehicleId && ["maintenance", "candidate"].includes(t.kind) && t.state === "open") {
        t.state = "working"; t.workingAt = now;
      }
    }
    return { status: "inspecting" };
  },

  resolveInspection(db, input, user, now) {
    const actor = requireOperator(user);
    const v = vehicleOf(db, input);
    if (!RESULTS.includes(input.result)) fail("invalid-argument", "bad_input", "result");
    if (input.mountChecked !== true) fail("failed-precondition", "mount_not_checked");
    if (typeof input.stationId !== "string" || !STATION_RE.test(input.stationId)) fail("invalid-argument", "bad_input", "stationId");
    const memo = memoOf(input);
    if (!["maintenance_required", "inspecting"].includes(v.status)) fail("failed-precondition", "not_allowed_state");
    // 戻したステーションは、あって表示用でないこと（資料29 5.11 の2a、ADR-056）
    const st = (db.stations || {})[input.stationId];
    if (!st || st.dummy) fail("not-found", "station_not_found");
    const iid = newId("i");
    const falseAlarm = ["no_issue", "false_alarm"].includes(input.result);
    db.inspections[iid] = { vehicleId: input.vehicleId, kind: "resolve", result: input.result, falseAlarm, mountChecked: true, serviceType: null, oldDeviceId: null, newDeviceId: null, stationId: input.stationId, memo, by: { uid: actor.uid, name: actor.name }, at: now, ticketIds: [] };
    const ticketIds = closeTickets(db, input.vehicleId, ["maintenance", "candidate"], "resolved", actor, now, iid);
    db.inspections[iid].ticketIds = ticketIds;
    transition(db, input.vehicleId, "available", "resolved", actor, { removeMarks: ["candidate", "notReceived"], refs: { inspectionId: iid, ticketId: ticketIds[0] ?? null }, now });
    Object.assign(v, { stationId: input.stationId, pendingAbnormal: null, maintReason: null, lastResolvedAt: now, lastInspection: { inspectionId: iid, result: input.result, at: now, byName: actor.name } });
    return { status: "available" };
  },

  recordCandidateInspection(db, input, user, now) {
    const actor = requireOperator(user);
    const v = vehicleOf(db, input);
    if (!RESULTS.includes(input.result)) fail("invalid-argument", "bad_input", "result");
    const memo = memoOf(input);
    if (!(v.status === "available" && v.marks.candidate)) fail("failed-precondition", "not_allowed_state");
    const iid = newId("i");
    db.inspections[iid] = { vehicleId: input.vehicleId, kind: "candidate", result: input.result, falseAlarm: ["no_issue", "false_alarm"].includes(input.result), mountChecked: null, serviceType: null, oldDeviceId: null, newDeviceId: null, stationId: null, memo, by: { uid: actor.uid, name: actor.name }, at: now, ticketIds: [] };
    const ticketIds = closeTickets(db, input.vehicleId, ["candidate"], "candidate_inspected", actor, now, iid);
    db.inspections[iid].ticketIds = ticketIds;
    transition(db, input.vehicleId, "available", "candidate_inspected", actor, { removeMarks: ["candidate"], refs: { inspectionId: iid, ticketId: ticketIds[0] ?? null }, now });
    v.lastInspection = { inspectionId: iid, result: input.result, at: now, byName: actor.name };
    return { status: "available" };
  },

  recordDeviceService(db, input, user, now) {
    const actor = requireOperator(user);
    const v = vehicleOf(db, input);
    if (!["reattach", "replace"].includes(input.serviceType)) fail("invalid-argument", "bad_input", "serviceType");
    const memo = memoOf(input);
    if (!(v.marks.mountFault || v.marks.deviceFault) || ["reserved", "in_use"].includes(v.status)) fail("failed-precondition", "not_allowed_state");
    const oldId = v.deviceId;
    let newIdValue = null;
    if (input.serviceType === "replace") {
      newIdValue = String(input.newDeviceId ?? "").trim();
      if (!DEVICE_RE.test(newIdValue)) fail("invalid-argument", "bad_input", "newDeviceId");
      const nd = db.devices[newIdValue];
      if (!nd) fail("failed-precondition", "device_unknown", "newDeviceId");
      if (nd.revoked) fail("failed-precondition", "device_revoked", "newDeviceId");
      if (newIdValue === oldId) fail("failed-precondition", "same_device", "newDeviceId");
      if (nd.vehicleId && nd.vehicleId !== input.vehicleId) fail("failed-precondition", "device_in_use", "newDeviceId");
      if (oldId && db.devices[oldId]) Object.assign(db.devices[oldId], { vehicleId: null, cur: { useId: null, phase: null, startDelivered: false } });
      nd.vehicleId = input.vehicleId;
      v.deviceId = newIdValue;
      v.path = nd.path;
    }
    const iid = newId("i");
    db.inspections[iid] = { vehicleId: input.vehicleId, kind: "device_service", result: null, falseAlarm: false, mountChecked: null, serviceType: input.serviceType, oldDeviceId: oldId, newDeviceId: newIdValue, stationId: null, memo, by: { uid: actor.uid, name: actor.name }, at: now, ticketIds: [] };
    const ticketIds = closeTickets(db, input.vehicleId, ["mount", "device"], "device_serviced", actor, now, iid);
    db.inspections[iid].ticketIds = ticketIds;
    transition(db, input.vehicleId, v.status, "device_serviced", actor, { removeMarks: ["mountFault", "deviceFault"], refs: { inspectionId: iid, ticketId: ticketIds[0] ?? null }, now });
    v.unreachableCount = 0;
    return { status: v.status };
  },
};

// ---------------------------------------------------------------------------
// 画面から使う形（firebase.js の liveBackend と同じ形）
// ---------------------------------------------------------------------------

export function createDemoBackend() {
  const listeners = new Set();
  const authListeners = new Set();

  const notify = () => {
    const db = load();
    for (const l of listeners) l(db);
  };
  // ほかのタブで変わったとき
  try {
    window.addEventListener("storage", (e) => {
      if (e.key === STORE_KEY) notify();
      if (e.key === SESSION_KEY) for (const l of authListeners) l(currentUser()); // ほかのタブでログイン・ログアウトした
    });
  } catch { /* window がないとき（テスト）は何もしない */ }

  const currentUser = () => {
    try {
      const s = localStorage.getItem(SESSION_KEY);
      return s ? JSON.parse(s) : null;
    } catch { return null; }
  };
  const setUser = (u) => {
    // Firebase と同じく、同じブラウザのタブどうしでログインを共有する（localStorage）
    try { if (u) localStorage.setItem(SESSION_KEY, JSON.stringify(u)); else localStorage.removeItem(SESSION_KEY); } catch { /* 無視 */ }
    for (const l of authListeners) l(u);
  };

  const backend = {
    mode: "demo",
    modeLabel: "デモデータ",

    // --- ログイン（資料30 4.1 の形をまねる）---
    onAuth(cb) {
      authListeners.add(cb);
      setTimeout(() => cb(currentUser()), 0);
      return () => authListeners.delete(cb);
    },
    async signIn(email, password) {
      await new Promise((r) => setTimeout(r, 200));
      const a = DEMO_ACCOUNTS.find((x) => x.email === String(email).trim().toLowerCase());
      if (!a || password !== DEMO_PASSWORD) { const e = new Error("wrong"); e.code = "auth/invalid-credential"; throw e; }
      setUser({ uid: `demo-${a.email.split("@")[0]}`, email: a.email, name: a.name, role: a.role });
    },
    async signOut() { setUser(null); },
    async refreshRole() { return currentUser()?.role ?? null; },

    // --- 読み取り ---
    watchQuery(col, q, cb) {
      const run = (db) => cb(runQuery(db, col, q));
      listeners.add(run);
      setTimeout(() => run(load()), 0);
      return () => listeners.delete(run);
    },
    watchDoc(col, id, cb) {
      const run = (db) => { const d = db[col]?.[id]; cb(d ? { id, ...d } : null); };
      listeners.add(run);
      setTimeout(() => run(load()), 0);
      return () => listeners.delete(run);
    },

    // --- 関数の呼び出し ---
    async call(name, input) {
      await new Promise((r) => setTimeout(r, 350)); // 「送っています…」が見えるように少し待つ
      const fn = demoFunctions[name];
      if (!fn) throw new DemoCallError("not-found", "function_not_found");
      const db = load();
      const out = fn(db, JSON.parse(JSON.stringify(input ?? {})), currentUser(), Date.now());
      save(db);
      notify();
      return out;
    },

    // --- デモだけ ---
    reset() { save(seed()); notify(); },
    /** 結果が届いたことにする（W-M3 の確かめ用）。利用中・予約中・貸出できるの車両に使う */
    receiveResult(vehicleId, j = "A") {
      const db = load();
      const v = db.vehicleOps[vehicleId];
      if (!v) throw new Error(`${vehicleId} はありません`);
      const now = Date.now();
      const rid = `${v.deviceId || "DEV-X"}-${String(now % 1e6).padStart(6, "0")}`;
      db.results[rid] = result(rid, vehicleId, v.cur.useId, j, now, { fw: `1.0.0-${v.path || "wifi"}`, via: v.path || "wifi" });
      v.lastResult = { resultId: rid, j, at: now, tdev: 2.4, trng: 3.1, timing: "on_time" };
      v.lastContactAt = now;
      const devActor = { kind: "device", uid: null, name: null };
      if (j === "A") {
        // 異常判定：申告なしで要メンテ。点検候補なら閉じて時刻を引き継ぐ（資料24 4.6、ADR-049）
        const cand = v.marks.candidate;
        const tid = newId("t");
        db.tickets[tid] = { ...ticket(vehicleId, "maintenance", cand ? "abnormal_repeat" : "abnormal", now, { resultId: rid, useId: v.cur.useId }), suspectedSince: cand ? cand.since : null };
        if (cand) closeTickets(db, vehicleId, ["candidate"], "moved_to_maintenance", { uid: null, name: null }, now);
        v.maintReason = { kind: "abnormal", resultId: rid, answer: null, at: now };
        transition(db, vehicleId, "maintenance_required", "result_abnormal", devActor, { removeMarks: ["candidate"], refs: { resultId: rid, ticketId: tid, useId: v.cur.useId }, now });
      } else if (j === "M") {
        // 中度判定：点検候補（貸出は続ける）。デモでは申告の答えは待たない
        let tid = v.marks.candidate?.ticketId;
        if (!v.marks.candidate) {
          tid = newId("t");
          db.tickets[tid] = ticket(vehicleId, "candidate", "moderate_waiting", now, { resultId: rid, useId: v.cur.useId });
          v.marks.candidate = { since: now, ticketId: tid, resultId: rid };
        }
        transition(db, vehicleId, "available", "result_moderate", devActor, { refs: { resultId: rid, ticketId: tid }, now });
      } else {
        transition(db, vehicleId, "available", j === "U" ? "result_undetermined" : "result_normal", { kind: "device", uid: null, name: null }, { refs: { resultId: rid }, now });
      }
      v.cur = { reservationId: null, requestId: null, useId: null };
      save(db);
      notify();
      return rid;
    },
  };
  return backend;
}
