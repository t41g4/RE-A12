// 値のコード（資料25 4章）と、設定値の既定（資料25 3.14）
"use strict";

const STATUS = Object.freeze({
  AVAILABLE: "available",
  RESERVED: "reserved",
  IN_USE: "in_use",
  MAINT: "maintenance_required",
  INSPECTING: "inspecting",
});

// 印：marks の項目名 → markList のコード（資料25 4.2）。並びは markList の並び
const MARKS = Object.freeze({
  candidate: "candidate",
  mountFault: "mount_fault",
  deviceFault: "device_fault",
  notReceived: "not_received",
});

// 保守チケットの種類と優先度（資料25 4.11。BR-12）
const TICKET_PRIORITY = Object.freeze({
  maintenance: "high",
  candidate: "medium",
  mount: "low",
  device: "low",
});

// 点検結果（資料25 4.15）と、誤検知として残すもの
const INSPECTION_RESULTS = Object.freeze([
  "puncture", "low_pressure", "tire_damage", "wheel_damage", "mount_loose",
  "sensor_fault", "other", "no_issue", "false_alarm",
]);
const FALSE_ALARM_RESULTS = Object.freeze(["no_issue", "false_alarm"]);

// 状態の移り変わり（資料24 10章）。印だけの変更（前＝後）は別に許す
const ALLOWED_TRANSITIONS = Object.freeze([
  ["available", "reserved"],
  ["reserved", "available"],
  ["reserved", "maintenance_required"],
  ["reserved", "in_use"],
  ["available", "in_use"],
  ["available", "maintenance_required"],
  ["in_use", "available"],
  ["in_use", "maintenance_required"],
  ["maintenance_required", "available"],
  ["maintenance_required", "inspecting"],
  ["available", "inspecting"],
  ["inspecting", "available"],
]);

// 設定値（config/system）の既定。文書がない・項目がないときに使う（資料29 4.7）
const CONFIG_DEFAULTS = Object.freeze({
  resultWaitSec: 30, // 12/18 に 90 から縮めた（ADR-053）
  reportAnswerSec: 90,
  reportExtendSec: 120,
  reservationSec: 600,
  rentalRequestSec: 300, // 【決定】ADR-070（5分）
  wifiPollSec: 3,
  wifiUnreachableSec: 9, // 【仮】T41（K-080）
  unreachableLimit: 2,
  mountMaxDevDeg: null, // 【未定】K-051。null のあいだは比べない
  mountMaxRangeDeg: null, // 【未定】K-051
  nomoveSuspectSec: 600, // 【仮】T23・T35
  sweepLimit: 200, // 【仮】T42
  contactWriteSec: 60, // 【仮】T42
});

// 履歴の「誰が」（資料25 3.12、資料24 4.5）
const ACTOR = Object.freeze({
  RIDER: Object.freeze({ kind: "rider", uid: null, name: null }),
  DEVICE: Object.freeze({ kind: "device", uid: null, name: null }),
  SYSTEM: Object.freeze({ kind: "system", uid: null, name: null }),
});
const staffActor = (who) => ({ kind: "staff", uid: who.uid, name: who.name });

module.exports = {
  STATUS, MARKS, TICKET_PRIORITY, INSPECTION_RESULTS, FALSE_ALARM_RESULTS,
  ALLOWED_TRANSITIONS, CONFIG_DEFAULTS, ACTOR, staffActor,
};
