// 入力の形（資料29 4.2）。形が違えば invalid-argument（bad_input、details.field）
// 知らない項目が入っていても断らず、使わない。
"use strict";

const { INSPECTION_RESULTS } = require("./codes");
const { badInput, precondition } = require("../errors");

const RE = {
  vehicleId: /^V-\d{4}$/, // 【仮】ADR-046 の8
  stationId: /^ST-\d{2}$/, // 【仮】
  deviceId: /^[A-Za-z0-9-]{1,16}$/, // 【仮】T35
  docId: /^[A-Za-z0-9]{1,32}$/, // 予約・申し込み・利用1回の番号
  nonce: /^[0-9a-f]{32}$/,
  sig: /^[0-9a-f]{64}$/,
};
const MAX_RESULT_BYTES = 512; // 資料20 4.3
const MAX_MEMO = 500; // 【仮】資料30 6章
const MAX_FORM_REASON = 200; // 【仮】T38

const obj = (data) => (data && typeof data === "object" && !Array.isArray(data) ? data : {});
const str = (d, k, re, { optional = false } = {}) => {
  const v = d[k];
  if (optional && (v === undefined || v === null || v === "")) return null;
  if (typeof v !== "string" || !re.test(v)) badInput(k);
  return v;
};
const oneOf = (d, k, list, { optional = false } = {}) => {
  const v = d[k];
  if (optional && (v === undefined || v === null || v === "")) return null;
  if (!list.includes(v)) badInput(k);
  return v;
};
const text = (d, k, max) => {
  const v = d[k] === undefined || d[k] === null ? "" : d[k];
  if (typeof v !== "string") badInput(k);
  const t = v.trim();
  if (t.length > max) badInput(k);
  return t;
};

/** 結果1件 { r, s }（資料20 4.3） */
function resultItem(x, field = "results") {
  if (!x || typeof x !== "object" || typeof x.r !== "string" || typeof x.s !== "string") badInput(field);
  if (x.r.length === 0 || Buffer.byteLength(x.r, "utf8") > MAX_RESULT_BYTES) badInput(field);
  if (!RE.sig.test(x.s)) badInput(field);
  return { r: x.r, s: x.s };
}

/** 場面と、場面に合う番号（rental → requestId、return → useId） */
function sceneRef(d) {
  const scene = oneOf(d, "scene", ["rental", "return"]);
  if (scene === "rental") return { scene, requestId: str(d, "requestId", RE.docId), useId: null };
  return { scene, requestId: null, useId: str(d, "useId", RE.docId) };
}

const v = {
  reserve: (data) => { const d = obj(data); return { vehicleId: str(d, "vehicleId", RE.vehicleId) }; },
  cancelReservation: (data) => { const d = obj(data); return { reservationId: str(d, "reservationId", RE.docId) }; },
  requestRental: (data) => {
    const d = obj(data);
    return { vehicleId: str(d, "vehicleId", RE.vehicleId), reservationId: str(d, "reservationId", RE.docId, { optional: true }) };
  },
  relayResults: (data) => {
    const d = obj(data);
    const ref = sceneRef(d);
    if (!Array.isArray(d.results) || d.results.length !== 1) badInput("results"); // 1件ずつ
    return { ...ref, item: resultItem(d.results[0]), nonce: str(d, "nonce", RE.nonce) };
  },
  reportDeviceUnreachable: (data) => sceneRef(obj(data)),
  confirmRental: (data) => {
    const d = obj(data);
    return {
      requestId: str(d, "requestId", RE.docId),
      answer: oneOf(d, "answer", ["ok", "puncture", "none"], { optional: true }),
      nonce: str(d, "nonce", RE.nonce, { optional: true }),
    };
  },
  startReturn: (data) => {
    const d = obj(data);
    const method = oneOf(d, "method", ["normal", "form"]);
    return {
      useId: str(d, "useId", RE.docId),
      method,
      stationId: str(d, "stationId", RE.stationId),
      reason: method === "form" ? text(d, "reason", MAX_FORM_REASON) : null,
      nonce: str(d, "nonce", RE.nonce, { optional: true }),
      // 位置（location）は受け取っても使わない・残さない（N-E5）
    };
  },
  checkReturn: (data) => { const d = obj(data); return { useId: str(d, "useId", RE.docId) }; },
  startReportAnswer: (data) => { const d = obj(data); return { useId: str(d, "useId", RE.docId) }; },
  answerReport: (data) => { const d = obj(data); return { useId: str(d, "useId", RE.docId), answer: oneOf(d, "answer", ["felt", "not_felt"]) }; },
  // 管理Web（入力の名前は T43 で決めた。資料20 8章）
  startInspection: (data) => { const d = obj(data); return { vehicleId: str(d, "vehicleId", RE.vehicleId) }; },
  resolveInspection: (data) => {
    const d = obj(data);
    const out = { vehicleId: str(d, "vehicleId", RE.vehicleId), result: oneOf(d, "result", INSPECTION_RESULTS) };
    if (d.mountChecked !== true) precondition("mount_not_checked", "mountChecked");
    // 戻したステーション（ADR-056）。あるか・表示用でないかは、読んでから確かめる（station_not_found）
    return { ...out, mountChecked: true, stationId: str(d, "stationId", RE.stationId), memo: text(d, "memo", MAX_MEMO) };
  },
  recordCandidateInspection: (data) => {
    const d = obj(data);
    return { vehicleId: str(d, "vehicleId", RE.vehicleId), result: oneOf(d, "result", INSPECTION_RESULTS), memo: text(d, "memo", MAX_MEMO) };
  },
  recordDeviceService: (data) => {
    const d = obj(data);
    const serviceType = oneOf(d, "serviceType", ["reattach", "replace"]);
    const out = { vehicleId: str(d, "vehicleId", RE.vehicleId), serviceType, newDeviceId: null };
    if (serviceType === "replace") {
      const n = typeof d.newDeviceId === "string" ? d.newDeviceId.trim() : d.newDeviceId;
      if (typeof n !== "string" || !RE.deviceId.test(n)) badInput("newDeviceId");
      out.newDeviceId = n;
    }
    return { ...out, memo: text(d, "memo", MAX_MEMO) };
  },
};

/**
 * Wi-Fi 版の同期の本文（資料20 6.2）。形が違えば null（→ 400）
 */
function syncBody(body) {
  const d = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!d) return null;
  if (typeof d.dev !== "string" || !RE.deviceId.test(d.dev)) return null;
  const use = d.use === undefined || d.use === null || d.use === "" ? null : d.use;
  if (use !== null && (typeof use !== "string" || !RE.docId.test(use))) return null;
  const results = d.results === undefined ? [] : d.results;
  if (!Array.isArray(results) || results.length > 2) return null;
  const items = [];
  for (const x of results) {
    if (!x || typeof x.r !== "string" || typeof x.s !== "string") return null;
    if (x.r.length === 0 || Buffer.byteLength(x.r, "utf8") > MAX_RESULT_BYTES || !RE.sig.test(x.s)) return null;
    items.push({ r: x.r, s: x.s });
  }
  const shortStr = (x) => (typeof x === "string" && x.length <= 64 ? x : null);
  return {
    dev: d.dev,
    use,
    results: items,
    fw: shortStr(d.fw),
    cfg: shortStr(d.cfg),
    boot: shortStr(d.boot),
    pend: Number.isInteger(d.pend) && d.pend >= 0 ? d.pend : 0,
  };
}

module.exports = { validate: v, syncBody, RE, MAX_MEMO, MAX_RESULT_BYTES };
