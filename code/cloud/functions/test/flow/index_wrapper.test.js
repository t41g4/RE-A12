// index.js の包み：役割の確かめと、誤りの形（HttpsError と details）の変換
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-re-a12";
const fns = require("../../index");

test("公開する関数は16個", () => {
  assert.deepEqual(Object.keys(fns).sort(), [
    "answerReport", "cancelReservation", "checkReturn", "confirmRental", "deviceSync", "recordCandidateInspection", "recordDeviceService",
    "relayResults", "reportDeviceUnreachable", "requestRental", "reserve", "resolveInspection", "startInspection",
    "startReportAnswer", "startReturn", "sweepDeadlines",
  ]);
});

test("E2：役割がなければ permission-denied（details.reason ＝ role）、入力の誤りは details.field 付き", async () => {
  await assert.rejects(fns.reserve.run({ auth: null, data: {} }), (e) => e.code === "unauthenticated");
  await assert.rejects(fns.reserve.run({ auth: { uid: "u", token: {} }, data: {} }), (e) => e.code === "permission-denied" && e.details.reason === "role");
  await assert.rejects(fns.startInspection.run({ auth: { uid: "u", token: { role: "rider" } }, data: {} }), (e) => e.code === "permission-denied");
  await assert.rejects(fns.resolveInspection.run({ auth: { uid: "u", token: { role: "staff" } }, data: { vehicleId: "V-0001", result: "other" } }),
    (e) => e.code === "failed-precondition" && e.details.reason === "mount_not_checked" && e.details.field === "mountChecked");
  await assert.rejects(fns.reserve.run({ auth: { uid: "u", token: { role: "rider" } }, data: { vehicleId: "x" } }),
    (e) => e.code === "invalid-argument" && e.details.reason === "bad_input" && e.details.field === "vehicleId");
});
