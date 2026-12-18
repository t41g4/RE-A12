// 画面の外で確かめられる部分のテスト（資料18 4.1 では管理Web の自動テストはないとしたが、
// 決まり（ボタンの出し分け・入力チェック・言い換え・デモの関数）は DOM なしで確かめられるので足した）
// 動かし方：code/admin-web で npm test（Node.js 18 以上）
import { test } from "node:test";
import assert from "node:assert/strict";

import { esc, html, label, UNKNOWN, fmtTime, fmtElapsed, fmtDeg, fmtBattery, undetectableText, maintReasonText, markCodes, stationText } from "../js/format.js";
import { actionsFor, inspectMode, canEnterWeb, checkInspection, checkDeviceService, checkLogin, sortTickets, filterVehicles, returnStations, defaultReturnStation, filterStations, stationMap, MEMO_MAX } from "../js/rules.js";
import { describeError, errorCode } from "../js/call.js";
import { mergeHistory } from "../js/data.js";
import { seed, runQuery, demoFunctions } from "../js/demo.js";
import { plain } from "../js/firebase.js";

const staff = { uid: "u1", name: "整備A", role: "staff" };
const viewer = { uid: "u2", name: "閲覧", role: "viewer" };
const now = Date.UTC(2026, 11, 14, 3, 0); // 12/14 12:00 JST

// ---------------------------------------------------------------- format.js
test("エスケープ：html`` に差し込んだ値は HTML として働かない（W-M10）", () => {
  const memo = `<script>alert("x")</script><img src=x onerror=1>`;
  const out = String(html`<div>${memo}</div>`);
  assert.ok(!out.includes("<script>"));
  assert.ok(out.includes("&lt;script&gt;"));
  assert.equal(esc(`"'&`), "&quot;&#39;&amp;");
  // 入れ子の html`` と配列はそのまま
  assert.equal(String(html`<ul>${["a<", "b"].map((x) => html`<li>${x}</li>`)}</ul>`), "<ul><li>a&lt;</li><li>b</li></ul>");
});

test("コード → 言葉。表にない値は「不明な値」", () => {
  assert.equal(label("status", "maintenance_required"), "要メンテ");
  assert.equal(label("inspection", "false_alarm"), "誤検知");
  assert.equal(label("status", "broken"), UNKNOWN);
  assert.equal(label("status", null), "—");
});

test("時刻は日本時間、年が違うときだけ年を足す", () => {
  const t = Date.UTC(2026, 11, 13, 11, 1); // 12/13 20:01 JST
  assert.equal(fmtTime(t, now), "12/13 20:01");
  assert.equal(fmtTime(Date.UTC(2025, 11, 31, 14, 59), now), "2025/12/31 23:59");
  assert.equal(fmtTime(null), "—");
});

test("経過時間は 13分・1時間33分・2日", () => {
  assert.equal(fmtElapsed(now - 13 * 60000, now), "13分");
  assert.equal(fmtElapsed(now - 93 * 60000, now), "1時間33分");
  assert.equal(fmtElapsed(now - 2 * 3600000, now), "2時間");
  assert.equal(fmtElapsed(now - 50 * 3600000, now), "2日");
  assert.equal(fmtElapsed(now - 10000, now), "1分未満");
});

test("角度・電池", () => {
  assert.equal(fmtDeg(18.4), "18°");
  assert.equal(fmtDeg(null), "—");
  assert.equal(fmtBattery(null), "不明");
});

test("検知できない状態の理由と、要メンテの理由", () => {
  assert.equal(undetectableText({ marks: { mountFault: {} } }), "取り付け異常");
  assert.equal(undetectableText({ marks: { deviceFault: { reason: "unreachable" } } }), "デバイスの不調：貸出のときに2回続けてやり取りできない");
  assert.equal(undetectableText({ marks: { candidate: {} } }), null);
  const t = Date.UTC(2026, 11, 13, 11, 1);
  assert.equal(maintReasonText({ maintReason: { kind: "abnormal", answer: null, at: t } }), "異常判定（12/13 20:01）");
  assert.equal(maintReasonText({ maintReason: { kind: "moderate_felt", answer: "felt", at: t } }), "中度判定（12/13 20:01）・返却時の申告「異常を感じた」");
  assert.deepEqual(markCodes({ marks: { candidate: {}, deviceFault: {} } }), ["candidate", "device_fault"]);
});

// ---------------------------------------------------------------- rules.js
test("管理Web に入れるのは viewer・staff・admin だけ（W-M1）", () => {
  assert.ok(canEnterWeb("staff") && canEnterWeb("viewer") && canEnterWeb("admin"));
  assert.ok(!canEnterWeb("rider") && !canEnterWeb(null) && !canEnterWeb(undefined));
});

test("ボタンの出し分け（資料30 4.6）", () => {
  const v = (status, marks = {}) => ({ status, marks });
  assert.deepEqual(actionsFor("staff", v("maintenance_required")), { startInspection: true, inspect: true, serviceDevice: false });
  assert.deepEqual(actionsFor("staff", v("inspecting")), { startInspection: false, inspect: true, serviceDevice: false });
  assert.deepEqual(actionsFor("staff", v("available", { candidate: {} })), { startInspection: true, inspect: true, serviceDevice: false });
  assert.deepEqual(actionsFor("staff", v("available")), { startInspection: true, inspect: false, serviceDevice: false });
  // 要メンテで取り付け異常もある → 両方
  assert.deepEqual(actionsFor("admin", v("maintenance_required", { mountFault: {} })), { startInspection: true, inspect: true, serviceDevice: true });
  // 予約中・利用中はどれも出さない
  for (const s of ["reserved", "in_use"]) assert.deepEqual(actionsFor("staff", v(s, { mountFault: {}, candidate: {} })), { startInspection: false, inspect: false, serviceDevice: false });
  // 閲覧者には出さない（W-M2）
  assert.deepEqual(actionsFor("viewer", v("maintenance_required", { mountFault: {} })), { startInspection: false, inspect: false, serviceDevice: false });
});

test("点検結果の登録のモード", () => {
  assert.equal(inspectMode({ status: "maintenance_required", marks: {} }), "resolve");
  assert.equal(inspectMode({ status: "inspecting", marks: { candidate: {} } }), "resolve");
  assert.equal(inspectMode({ status: "available", marks: { candidate: {} } }), "candidate");
  assert.equal(inspectMode({ status: "available", marks: {} }), null);
});

test("入力チェック：解除は取り付けのチェックが必須（W-M6）、交換のときだけ番号が必須（W-M8）", () => {
  assert.deepEqual(checkInspection({ mode: "resolve", result: "puncture", mountChecked: true, stationId: "ST-01", memo: "" }), {});
  assert.ok(checkInspection({ mode: "resolve", result: "puncture", mountChecked: false, stationId: "ST-01" }).mountChecked);
  assert.ok(checkInspection({ mode: "resolve", result: "puncture", mountChecked: true, stationId: "" }).stationId, "解除は戻したステーションが必須（ADR-056）");
  assert.deepEqual(checkInspection({ mode: "candidate", result: "no_issue", mountChecked: false }), {});
  assert.ok(checkInspection({ mode: "candidate", result: "" }).result);
  assert.ok(checkInspection({ mode: "candidate", result: "other", memo: "あ".repeat(MEMO_MAX + 1) }).memo);
  assert.deepEqual(checkInspection({ mode: "candidate", result: "other", memo: ` ${"あ".repeat(MEMO_MAX)} ` }), {});

  assert.deepEqual(checkDeviceService({ serviceType: "reattach", newDeviceId: "" }), {});
  assert.ok(checkDeviceService({ serviceType: "replace", newDeviceId: "" }).newDeviceId);
  assert.ok(checkDeviceService({ serviceType: "replace", newDeviceId: "DEV_01" }).newDeviceId);
  assert.ok(checkDeviceService({ serviceType: "replace", newDeviceId: "DEV-0001", currentDeviceId: "DEV-0001" }).newDeviceId);
  assert.deepEqual(checkDeviceService({ serviceType: "replace", newDeviceId: "DEV-0002", currentDeviceId: "DEV-0001" }), {});
  assert.ok(checkDeviceService({}).serviceType);

  assert.deepEqual(checkLogin({ email: "a@b", password: "x" }), {});
  assert.ok(checkLogin({ email: "ab", password: "" }).email);
});

test("対応待ちは優先度、同じ優先度は古い順（W-M5）", () => {
  const t = (id, priority, createdAt) => ({ id, priority, createdAt });
  const got = sortTickets([t("a", "low", 1), t("b", "high", 5), t("c", "medium", 2), t("d", "high", 3), t("e", "low", 0)]);
  assert.deepEqual(got.map((x) => x.id), ["d", "b", "c", "e", "a"]);
});

test("車両一覧の絞り込み", () => {
  const list = [
    { id: "V-0001", status: "maintenance_required", markList: [], marks: {} },
    { id: "V-9001", status: "available", markList: ["candidate"], marks: { candidate: {} } },
    { id: "V-9002", status: "available", markList: ["mount_fault"], marks: { mountFault: {} } },
  ];
  assert.deepEqual(filterVehicles(list, { statuses: ["available"] }).map((v) => v.id), ["V-9001", "V-9002"]);
  assert.deepEqual(filterVehicles(list, { marks: ["mount_fault", "device_fault"] }).map((v) => v.id), ["V-9002"]);
  assert.deepEqual(filterVehicles(list, { text: "90" }).map((v) => v.id), ["V-9001", "V-9002"]);
  assert.equal(filterVehicles(list, {}).length, 3);
  const at = list.map((v, i) => ({ ...v, stationId: ["ST-01", "ST-02", "ST-01"][i] }));
  assert.deepEqual(filterVehicles(at, { station: "ST-01" }).map((v) => v.id), ["V-0001", "V-9002"]);
  assert.deepEqual(filterVehicles(at, { station: "ST-01", statuses: ["available"] }).map((v) => v.id), ["V-9002"]);
  assert.equal(filterVehicles(at, { station: "" }).length, 3);
});

test("ステーション（ADR-056）：解除で選べるのは表示用でないもの、最初は今のステーション", () => {
  const rows = [
    { id: "ST-03", name: "図書館", dummy: true },
    { id: "ST-02", name: "公園", dummy: false },
    { id: "ST-01", name: "駅前", dummy: false },
  ];
  const choices = returnStations(rows);
  assert.deepEqual(choices.map((s) => s.id), ["ST-01", "ST-02"]);
  assert.equal(defaultReturnStation({ stationId: "ST-02" }, choices), "ST-02");
  assert.equal(defaultReturnStation({ stationId: "ST-03" }, choices), "", "今のステーションが表示用なら選んでもらう");
  assert.equal(defaultReturnStation({ stationId: null }, choices), "");
  assert.equal(defaultReturnStation({ stationId: "ST-01" }, null), "", "まだ読んでいない");
  // 絞り込みの欄は表示用も、車両にだけ出てくる番号も出す
  assert.deepEqual(filterStations(rows, [{ stationId: "ST-09" }, { stationId: "ST-01" }]).map((s) => s.id), ["ST-01", "ST-02", "ST-03", "ST-09"]);
  const map = stationMap(rows);
  assert.equal(stationText("ST-01", map), "ST-01 駅前");
  assert.equal(stationText("ST-03", map), "ST-03 図書館（表示用）");
  assert.equal(stationText("ST-09", map), "ST-09");
  assert.equal(stationText(null, map), "—");
  assert.equal(String(html`<td>${stationText("ST-01", { "ST-01": { name: "<b>x</b>" } })}</td>`), "<td>ST-01 &lt;b&gt;x&lt;/b&gt;</td>");
});

// ---------------------------------------------------------------- call.js
test("エラーの言い換え（資料30 4.4）", () => {
  assert.equal(errorCode({ code: "functions/failed-precondition" }), "failed-precondition");
  assert.equal(describeError({ code: "functions/permission-denied" }).action, "reauth");
  assert.equal(describeError({ code: "functions/unauthenticated" }).action, "login");
  const fp = describeError({ code: "functions/failed-precondition", details: { reason: "not_allowed_state" } });
  assert.equal(fp.action, "reload");
  assert.match(fp.message, /車両の状態が変わった/);
  const dev = describeError({ code: "functions/failed-precondition", details: { reason: "device_unknown" } });
  assert.deepEqual([dev.action, dev.field, dev.message], ["field", "newDeviceId", "登録されていない番号です"]);
  const st = describeError({ code: "functions/not-found", details: { reason: "station_not_found" } });
  assert.deepEqual([st.action, st.field], ["field", "stationId"], "ステーションの誤りは選ぶ欄のそばに出す（ADR-056）");
  assert.equal(describeError({ code: "functions/deadline-exceeded" }).message, "通信できませんでした。もう一度お試しください");
  assert.equal(describeError(new Error("boom")).action, "retry");
});

// ---------------------------------------------------------------- data.js・firebase.js
test("履歴は4つを時刻の新しい順に混ぜて limit 件", () => {
  const got = {
    events: [{ id: "e1", at: 30 }, { id: "e2", at: 10 }],
    results: [{ id: "r1", receivedAt: 30 }],
    answers: [{ id: "a1", shownAt: 20 }],
    inspections: [{ id: "i1", at: 40 }],
  };
  const out = mergeHistory(got, 4);
  assert.deepEqual(out.map((h) => h.doc.id), ["i1", "r1", "e1", "a1"]);
});

test("Firestore の時刻はミリ秒の数に変える", () => {
  const ts = { toMillis: () => 123 };
  assert.deepEqual(plain({ a: ts, b: [ts, { c: ts }], d: null, e: "x" }), { a: 123, b: [123, { c: 123 }], d: null, e: "x" });
});

// ---------------------------------------------------------------- demo.js（資料29 5.10〜5.13 のまね）
function call(db, name, input, user = staff) {
  return demoFunctions[name](db, input, user, now);
}
function throwsReason(fn, code, reason) {
  assert.throws(fn, (e) => e.code === code && (reason == null || e.details.reason === reason));
}

test("デモ：点検中にする（2回目は何もせず成功、利用中は not_allowed_state）", () => {
  const db = seed(now);
  assert.deepEqual(call(db, "startInspection", { vehicleId: "V-0001" }), { status: "inspecting" });
  assert.equal(db.vehicleOps["V-0001"].status, "inspecting");
  assert.equal(db.tickets.tDemo01.state, "working");
  const n = Object.keys(db.events).length;
  assert.deepEqual(call(db, "startInspection", { vehicleId: "V-0001" }), { status: "inspecting" });
  assert.equal(Object.keys(db.events).length, n);
  throwsReason(() => call(db, "startInspection", { vehicleId: "V-9006" }), "failed-precondition", "not_allowed_state");
  throwsReason(() => call(db, "startInspection", { vehicleId: "V-0001" }, viewer), "permission-denied", "role");
  throwsReason(() => call(db, "startInspection", { vehicleId: "V-7777" }), "not-found", "vehicle_not_found");
  throwsReason(() => call(db, "startInspection", { vehicleId: "x" }), "invalid-argument", "bad_input");
});

test("デモ：解除で貸出できるに戻り、誤検知が記録される（完了の条件）", () => {
  const db = seed(now);
  throwsReason(() => call(db, "resolveInspection", { vehicleId: "V-0001", result: "false_alarm", mountChecked: false, stationId: "ST-01" }), "failed-precondition", "mount_not_checked");
  call(db, "resolveInspection", { vehicleId: "V-0001", result: "false_alarm", mountChecked: true, stationId: "ST-01", memo: "  段差の連続  " });
  const v = db.vehicleOps["V-0001"];
  assert.equal(v.status, "available");
  assert.equal(v.maintReason, null);
  assert.equal(v.lastInspection.result, "false_alarm");
  const ins = Object.values(db.inspections).find((i) => i.vehicleId === "V-0001");
  assert.equal(ins.falseAlarm, true);
  assert.equal(ins.memo, "段差の連続");
  assert.equal(ins.by.name, "整備A");
  assert.equal(db.tickets.tDemo01.state, "closed");
  assert.equal(db.tickets.tDemo01.closeReason, "resolved");
  // 2回目は状態が合わない（同時に操作したとき。W-M9）
  throwsReason(() => call(db, "resolveInspection", { vehicleId: "V-0001", result: "no_issue", mountChecked: true, stationId: "ST-01" }), "failed-precondition", "not_allowed_state");
});

test("デモ：解除で戻したステーションに変わり、点検結果に残る。表示用・ないものは station_not_found（ADR-056）", () => {
  const db = seed(now);
  const v = db.vehicleOps["V-9004"]; // 点検中・ST-02
  throwsReason(() => call(db, "resolveInspection", { vehicleId: "V-9004", result: "puncture", mountChecked: true }), "invalid-argument", "bad_input");
  throwsReason(() => call(db, "resolveInspection", { vehicleId: "V-9004", result: "puncture", mountChecked: true, stationId: "ST-03" }), "not-found", "station_not_found");
  throwsReason(() => call(db, "resolveInspection", { vehicleId: "V-9004", result: "puncture", mountChecked: true, stationId: "ST-99" }), "not-found", "station_not_found");
  assert.equal(v.status, "inspecting");
  call(db, "resolveInspection", { vehicleId: "V-9004", result: "puncture", mountChecked: true, stationId: "ST-04" });
  assert.equal(v.status, "available");
  assert.equal(v.stationId, "ST-04");
  const ins = Object.values(db.inspections).find((i) => i.vehicleId === "V-9004");
  assert.equal(ins.stationId, "ST-04");
  // 解除で選べるステーションはデモデータで4か所（ST-03 は表示用）
  assert.deepEqual(returnStations(runQuery(db, "stations")).map((s) => s.id), ["ST-01", "ST-02", "ST-04", "ST-05"]);
});

test("デモ：解除で点検候補・前回の結果が届いていない の印は外れ、取り付け異常は残る", () => {
  const db = seed(now);
  const v = db.vehicleOps["V-9001"];
  v.status = "maintenance_required";
  v.marks.notReceived = { since: now };
  v.marks.mountFault = { since: now };
  call(db, "resolveInspection", { vehicleId: "V-9001", result: "puncture", mountChecked: true, stationId: "ST-01" });
  assert.deepEqual(Object.keys(v.marks), ["mountFault"]);
  assert.deepEqual(v.markList, ["mount_fault"]);
});

test("デモ：点検候補の点検で印が外れ、状態は貸出できるのまま（W-M7）", () => {
  const db = seed(now);
  call(db, "recordCandidateInspection", { vehicleId: "V-9001", result: "no_issue" });
  const v = db.vehicleOps["V-9001"];
  assert.equal(v.status, "available");
  assert.equal(v.marks.candidate, undefined);
  assert.equal(db.tickets.tDemo02.closeReason, "candidate_inspected");
  throwsReason(() => call(db, "recordCandidateInspection", { vehicleId: "V-9001", result: "no_issue" }), "failed-precondition", "not_allowed_state");
});

test("デモ：デバイスの整備（取り付け直し・交換と、交換先の確かめ）", () => {
  const db = seed(now);
  throwsReason(() => call(db, "recordDeviceService", { vehicleId: "V-9003", serviceType: "replace", newDeviceId: "DEV-0099" }), "failed-precondition", "device_unknown");
  throwsReason(() => call(db, "recordDeviceService", { vehicleId: "V-9003", serviceType: "replace", newDeviceId: "DEV-0003" }), "failed-precondition", "device_revoked");
  throwsReason(() => call(db, "recordDeviceService", { vehicleId: "V-9003", serviceType: "replace", newDeviceId: "DEV-9001" }), "failed-precondition", "device_in_use");
  throwsReason(() => call(db, "recordDeviceService", { vehicleId: "V-9003", serviceType: "replace", newDeviceId: "DEV-9003" }), "failed-precondition", "same_device");
  call(db, "recordDeviceService", { vehicleId: "V-9003", serviceType: "replace", newDeviceId: "DEV-0002" });
  const v = db.vehicleOps["V-9003"];
  assert.equal(v.deviceId, "DEV-0002");
  assert.equal(v.path, "wifi");
  assert.equal(v.unreachableCount, 0);
  assert.deepEqual(v.markList, []);
  assert.equal(db.devices["DEV-9003"].vehicleId, null);
  assert.equal(db.devices["DEV-0002"].vehicleId, "V-9003");

  call(db, "recordDeviceService", { vehicleId: "V-9002", serviceType: "reattach" });
  assert.deepEqual(db.vehicleOps["V-9002"].markList, []);
  // 印がない車両はできない
  throwsReason(() => call(db, "recordDeviceService", { vehicleId: "V-9002", serviceType: "reattach" }), "failed-precondition", "not_allowed_state");
});

test("デモ：問い合わせ（開いているチケット・1台の履歴）", () => {
  const db = seed(now);
  const open = runQuery(db, "tickets", { where: [["state", "in", ["open", "working"]]] });
  assert.equal(open.length, 5);
  const ev = runQuery(db, "events", { where: [["vehicleId", "==", "V-0001"]], orderBy: ["at", "desc"], limit: 2 });
  assert.equal(ev.length, 2);
  assert.ok(ev[0].at >= ev[1].at);
});
