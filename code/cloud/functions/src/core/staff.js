// 管理Web からの操作（資料24 8章、資料29 5.10〜5.13）
"use strict";

const { STATUS, FALSE_ALARM_RESULTS, staffActor } = require("./codes");
const { transition, changeMarks } = require("./transition");
const { setWorking, closeTickets } = require("./tickets");
const { precondition, notFound } = require("../errors");

function inspectionDoc(w, who, f) {
  return {
    id: w.newId("inspections"),
    vehicleId: w.b.vehicleId,
    kind: f.kind,
    result: f.result ?? null,
    falseAlarm: f.result ? FALSE_ALARM_RESULTS.includes(f.result) : false,
    mountChecked: f.mountChecked ?? null,
    serviceType: f.serviceType ?? null,
    oldDeviceId: f.oldDeviceId ?? null,
    newDeviceId: f.newDeviceId ?? null,
    stationId: f.stationId ?? null, // 解除で戻したステーション（resolve のときだけ。ADR-056）
    memo: f.memo ?? "",
    by: { uid: who.uid, name: who.name },
    at: w.now,
    ticketIds: [],
  };
}

// --- 5.10 startInspection ---------------------------------------------------
function decideStartInspection(w, who) {
  const o = w.b.ops;
  if (o.status === STATUS.INSPECTING) return { status: "inspecting" }; // 2回目
  transition(w, {
    from: [STATUS.MAINT, STATUS.AVAILABLE], to: STATUS.INSPECTING, trigger: "inspection_started", actor: staffActor(who),
  });
  setWorking(w, ["maintenance", "candidate"]);
  return { status: "inspecting" };
}

// --- 5.11 resolveInspection -------------------------------------------------
/**
 * @param {object|null} station 戻したステーション（読んだもの。ないときは null）
 */
function decideResolve(w, who, input, station) {
  const o = w.b.ops;
  if (![STATUS.MAINT, STATUS.INSPECTING].includes(o.status)) precondition("not_allowed_state");
  // 戻したステーションは、あって表示用でないこと（資料29 5.11 の2a、ADR-056）
  if (!station || station.dummy) notFound("station_not_found");
  const ins = inspectionDoc(w, who, { kind: "resolve", result: input.result, mountChecked: true, stationId: input.stationId, memo: input.memo });
  ins.ticketIds = closeTickets(w, ["maintenance", "candidate"], "resolved", who, ins.id);
  w.plan.put("inspections", ins);
  o.stationId = input.stationId; // transition が vehicles にも写す
  transition(w, {
    from: [STATUS.MAINT, STATUS.INSPECTING], to: STATUS.AVAILABLE, trigger: "resolved", actor: staffActor(who),
    removeMarks: ["candidate", "notReceived"],
    refs: { inspectionId: ins.id, ticketId: ins.ticketIds[0] ?? null },
  });
  o.pendingAbnormal = null;
  o.lastResolvedAt = w.now;
  o.lastInspection = { inspectionId: ins.id, result: input.result, at: w.now, byName: who.name };
  w.plan.put("vehicleOps", o);
  return { status: "available" };
}

// --- 5.12 recordCandidateInspection -----------------------------------------
function decideCandidateInspection(w, who, input) {
  const o = w.b.ops;
  if (!(o.status === STATUS.AVAILABLE && o.marks.candidate)) precondition("not_allowed_state");
  const ins = inspectionDoc(w, who, { kind: "candidate", result: input.result, memo: input.memo });
  ins.ticketIds = closeTickets(w, ["candidate"], "candidate_inspected", who, ins.id);
  w.plan.put("inspections", ins);
  changeMarks(w, {
    trigger: "candidate_inspected", actor: staffActor(who), removeMarks: ["candidate"],
    refs: { inspectionId: ins.id, ticketId: ins.ticketIds[0] ?? null },
  });
  o.lastInspection = { inspectionId: ins.id, result: input.result, at: w.now, byName: who.name };
  w.plan.put("vehicleOps", o);
  return { status: o.status };
}

// --- 5.13 recordDeviceService -----------------------------------------------
/**
 * @param {object|null} nd 交換先のデバイス（読んだもの。交換のときだけ）
 */
function decideDeviceService(w, who, input, nd) {
  const { b, plan } = w;
  const o = b.ops;
  if (!(o.marks.mountFault || o.marks.deviceFault)) precondition("not_allowed_state");
  if ([STATUS.RESERVED, STATUS.IN_USE].includes(o.status)) precondition("not_allowed_state");
  const oldId = o.deviceId || null;
  let newId = null;
  if (input.serviceType === "replace") {
    newId = input.newDeviceId;
    if (!nd) precondition("device_unknown", "newDeviceId");
    if (nd.revoked) precondition("device_revoked", "newDeviceId");
    if (newId === oldId) precondition("same_device", "newDeviceId");
    if (nd.vehicleId && nd.vehicleId !== b.vehicleId) precondition("device_in_use", "newDeviceId");
    if (b.device) {
      b.device.vehicleId = null;
      b.device.cur = { useId: null, phase: null, startDelivered: false };
      plan.put("devices", b.device);
    }
    nd.vehicleId = b.vehicleId;
    nd.cur = { useId: null, phase: null, startDelivered: false };
    plan.put("devices", nd);
    o.deviceId = newId;
    o.path = nd.path;
  }
  const ins = inspectionDoc(w, who, { kind: "device_service", serviceType: input.serviceType, oldDeviceId: oldId, newDeviceId: newId, memo: input.memo });
  ins.ticketIds = closeTickets(w, ["mount", "device"], "device_serviced", who, ins.id);
  plan.put("inspections", ins);
  changeMarks(w, {
    trigger: "device_serviced", actor: staffActor(who), removeMarks: ["mountFault", "deviceFault"],
    refs: { inspectionId: ins.id, ticketId: ins.ticketIds[0] ?? null },
  });
  o.unreachableCount = 0;
  plan.put("vehicleOps", o);
  return { status: o.status };
}

module.exports = { decideStartInspection, decideResolve, decideCandidateInspection, decideDeviceService };
