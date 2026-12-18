// RE-A12 クラウド（Cloud Functions 第2世代）。T42 で作った（資料24・25・29）
// 公開する関数は資料24 3章の15個。中身は src/ にあり、ここは役割の確かめとエラーの形の変換だけを行う。
"use strict";

const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const { makeDeps } = require("./src/deps");
const { requireRole, RIDER, STAFF } = require("./src/auth");
const { CoreError } = require("./src/errors");
const rider = require("./src/handlers/rider");
const staff = require("./src/handlers/staff");
const { deviceSync } = require("./src/handlers/deviceSync");
const { sweepDeadlines } = require("./src/handlers/sweep");

initializeApp();

// 親の鍵（16進数の64文字）。Secret Manager に置き、関数に「秘密」として渡す（資料21 9.1）
const DEVICE_MASTER_KEY = defineSecret("DEVICE_MASTER_KEY");

// 地域は東京、同時に動く数は10まで（資料24 12.2・12.3）
const OPTS = { region: "asia-northeast1", maxInstances: 10, secrets: [DEVICE_MASTER_KEY] };

let deps = null;
function getDeps() {
  if (!deps) {
    deps = makeDeps({
      db: getFirestore(),
      masterKeyHex: () => DEVICE_MASTER_KEY.value(),
      log: (msg, data) => logger.info(msg, data || {}),
    });
  }
  return deps;
}

/** 判断の誤り（CoreError）を、呼び出し型の関数の誤り（HttpsError）に変える（資料29 4.2） */
function toHttpsError(e) {
  if (e instanceof HttpsError) return e;
  if (e instanceof CoreError) return new HttpsError(e.code, e.reason || e.code, e.details);
  logger.error("思いがけない誤り", { error: String((e && e.stack) || e) });
  return new HttpsError("internal", "internal");
}

const callable = (roles, fn) =>
  onCall(OPTS, async (req) => {
    try {
      const who = requireRole(req.auth, roles); // 最初に役割を確かめる（資料24 4.1）
      return await fn(getDeps(), who, req.data);
    } catch (e) {
      throw toHttpsError(e);
    }
  });

// 利用者（デモアプリ）の9つ
exports.reserve = callable(RIDER, rider.reserve);
exports.cancelReservation = callable(RIDER, rider.cancelReservation);
exports.requestRental = callable(RIDER, rider.requestRental);
exports.relayResults = callable(RIDER, rider.relayResults);
exports.reportDeviceUnreachable = callable(RIDER, rider.reportDeviceUnreachable);
exports.confirmRental = callable(RIDER, rider.confirmRental);
exports.startReturn = callable(RIDER, rider.startReturn);
exports.checkReturn = callable(RIDER, rider.checkReturn);
exports.startReportAnswer = callable(RIDER, rider.startReportAnswer);
exports.answerReport = callable(RIDER, rider.answerReport);

// 整備の担当（管理Web）の4つ
exports.startInspection = callable(STAFF, staff.startInspection);
exports.resolveInspection = callable(STAFF, staff.resolveInspection);
exports.recordCandidateInspection = callable(STAFF, staff.recordCandidateInspection);
exports.recordDeviceService = callable(STAFF, staff.recordDeviceService);

// Wi-Fi 版のデバイスの同期（HTTP の関数。資料20 6章）
exports.deviceSync = onRequest(OPTS, async (req, res) => {
  try {
    const r = await deviceSync(getDeps(), req);
    res.status(r.status).json(r.body);
  } catch (e) {
    logger.error("deviceSync の思いがけない誤り", { error: String((e && e.stack) || e) });
    res.status(500).json({ ok: false });
  }
});

// 1分ごとの見回り（資料24 9章）
exports.sweepDeadlines = onSchedule(
  { ...OPTS, schedule: "every 1 minutes", timeZone: "Asia/Tokyo", maxInstances: 1 },
  async () => {
    const r = await sweepDeadlines(getDeps());
    if (r.vehicles) logger.info("見回り", r);
  },
);
