// ボタンを出す条件（資料30 4.6、資料26 4.4）と、画面の側の入力チェック（資料30 6章）
// 守りは関数とルール（資料27 4章）。ここは使いやすさのためで、どの画面からも同じものを使う。
// DOM を使わないので、node --test で確かめられる（test/rules.test.js）

export const OPERATOR_ROLES = ["staff", "admin"];   // 操作できる役割
export const WEB_ROLES = ["viewer", "staff", "admin"]; // 管理Web に入れる役割（資料27）

export const INSPECTION_RESULTS = [
  "puncture", "low_pressure", "tire_damage", "wheel_damage",
  "mount_loose", "sensor_fault", "other", "no_issue", "false_alarm",
];
/** 点検候補の点検で選ぶと「その場で直せなかったら点検中に」と添える点検結果（資料30 5.5） */
export const NEEDS_REPAIR_RESULTS = ["puncture", "low_pressure", "tire_damage", "wheel_damage"];

export const MEMO_MAX = 500;                     // 【仮】資料30 6章・資料29 4.2
export const DEVICE_ID_RE = /^[A-Za-z0-9-]{1,16}$/; // 【仮】T35（資料25 2.3）

export function canEnterWeb(role) {
  return WEB_ROLES.includes(role);
}

export function canOperate(role) {
  return OPERATOR_ROLES.includes(role);
}

const has = (v, mark) => Boolean(v && v.marks && v.marks[mark]);

/** 点検中にする：要メンテ、または貸出できる */
export function canStartInspection(role, v) {
  return canOperate(role) && v != null && ["maintenance_required", "available"].includes(v.status);
}

/** 点検結果の登録のモード：resolve（解除）／candidate（点検候補の点検）／null（できない） */
export function inspectMode(v) {
  if (!v) return null;
  if (["maintenance_required", "inspecting"].includes(v.status)) return "resolve";
  if (v.status === "available" && has(v, "candidate")) return "candidate";
  return null;
}

export function canInspect(role, v) {
  return canOperate(role) && inspectMode(v) !== null;
}

/** デバイスの整備を登録：取り付け異常かデバイスの不調があり、予約中・利用中でない */
export function canServiceDevice(role, v) {
  return canOperate(role) && v != null
    && ["available", "maintenance_required", "inspecting"].includes(v.status)
    && (has(v, "mountFault") || has(v, "deviceFault"));
}

/** 車両の詳細（SW-04）に出すボタン */
export function actionsFor(role, v) {
  return {
    startInspection: canStartInspection(role, v),
    inspect: canInspect(role, v),
    serviceDevice: canServiceDevice(role, v),
  };
}

// ---------------------------------------------------------------------------
// 入力チェック（資料30 6章）。誤りは { field: 文 } で返す。空なら通る
// ---------------------------------------------------------------------------

export function normalizeMemo(s) {
  return String(s ?? "").trim();
}

export function checkLogin({ email, password }) {
  const e = {};
  const m = String(email ?? "").trim();
  if (!m || !m.includes("@")) e.email = "メールアドレスを入れてください";
  if (!password) e.password = "パスワードを入れてください";
  return e;
}

export function checkInspection({ mode, result, mountChecked, memo }) {
  const e = {};
  if (!INSPECTION_RESULTS.includes(result)) e.result = "点検結果を選んでください";
  if (mode === "resolve" && mountChecked !== true) e.mountChecked = "解除の前に、センサーの取り付けを確かめてください";
  if (normalizeMemo(memo).length > MEMO_MAX) e.memo = `メモは${MEMO_MAX}文字までにしてください`;
  return e;
}

export function checkDeviceService({ serviceType, newDeviceId, currentDeviceId, memo }) {
  const e = {};
  if (!["reattach", "replace"].includes(serviceType)) e.serviceType = "整備の種類を選んでください";
  if (serviceType === "replace") {
    const id = String(newDeviceId ?? "").trim();
    if (!id) e.newDeviceId = "新しいデバイスの番号を入れてください";
    else if (!DEVICE_ID_RE.test(id)) e.newDeviceId = "デバイスの番号は英数字と「-」の16文字までです";
    else if (currentDeviceId && id === currentDeviceId) e.newDeviceId = "今付いているデバイスと同じ番号です";
  }
  if (normalizeMemo(memo).length > MEMO_MAX) e.memo = `メモは${MEMO_MAX}文字までにしてください`;
  return e;
}

// ---------------------------------------------------------------------------
// 一覧の並びと絞り込み（資料26 4.2・4.3）
// ---------------------------------------------------------------------------

const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

/** 対応待ち：優先度（高→中→低）、同じ優先度は作った時刻の古い順。データの順に頼らない */
export function sortTickets(list) {
  return [...list].sort((a, b) =>
    (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9)
    || (a.createdAt ?? 0) - (b.createdAt ?? 0)
    || String(a.id).localeCompare(String(b.id)));
}

/** 管理Web で「開いている」チケット（open と working） */
export function isOpenTicket(t) {
  return t && (t.state === "open" || t.state === "working");
}

/** 「検知できない状態」（取り付け異常かデバイスの不調。続けてやり取りできない車両を含む） */
export function isUndetectable(v) {
  return has(v, "mountFault") || has(v, "deviceFault");
}

/** 車両一覧の絞り込み。statuses・marks は空なら条件なし。text は番号の一部 */
export function filterVehicles(list, { statuses = [], marks = [], text = "" } = {}) {
  const q = String(text).trim().toLowerCase();
  return list.filter((v) => {
    if (statuses.length && !statuses.includes(v.status)) return false;
    if (marks.length) {
      const codes = Array.isArray(v.markList) ? v.markList : [];
      const hit = marks.some((m) => (m === "undetectable" ? isUndetectable(v) : codes.includes(m)));
      if (!hit) return false;
    }
    if (q && !String(v.id).toLowerCase().includes(q)) return false;
    return true;
  });
}
