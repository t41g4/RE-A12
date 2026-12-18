// 管理Web の関数（資料29 5.10〜5.13、資料24 8章）
// 入力の名前・エラーは管理Web のデモの関数（code/admin-web/js/demo.js）とそろえた（T43、ADR-047）
"use strict";

const { validate } = require("../core/validate");
const S = require("../core/staff");
const { readDoc } = require("../io/firestore");
const { runTx, settledWork, finish } = require("./common");

async function startInspection(deps, who, data) {
  const input = validate.startInspection(data);
  return runTx(deps, async (tx, k) => {
    const w = await settledWork(tx, deps, k, input.vehicleId, {});
    return finish(tx, deps, w, S.decideStartInspection(w, who));
  });
}

async function resolveInspection(deps, who, data) {
  const input = validate.resolveInspection(data);
  return runTx(deps, async (tx, k) => {
    const w = await settledWork(tx, deps, k, input.vehicleId, {});
    const station = await readDoc(tx, deps.db, "stations", input.stationId); // ADR-056
    return finish(tx, deps, w, S.decideResolve(w, who, input, station));
  });
}

async function recordCandidateInspection(deps, who, data) {
  const input = validate.recordCandidateInspection(data);
  return runTx(deps, async (tx, k) => {
    const w = await settledWork(tx, deps, k, input.vehicleId, {});
    return finish(tx, deps, w, S.decideCandidateInspection(w, who, input));
  });
}

async function recordDeviceService(deps, who, data) {
  const input = validate.recordDeviceService(data);
  return runTx(deps, async (tx, k) => {
    const w = await settledWork(tx, deps, k, input.vehicleId, { device: true });
    let nd = null;
    if (input.serviceType === "replace") {
      // 今と同じ番号なら、読んだ文書をそのまま使う（同じ文書を2つの物にしない）
      nd = w.b.device && w.b.device.id === input.newDeviceId ? w.b.device : await readDoc(tx, deps.db, "devices", input.newDeviceId);
    }
    return finish(tx, deps, w, S.decideDeviceService(w, who, input, nd));
  });
}

module.exports = { startInspection, resolveInspection, recordCandidateInspection, recordDeviceService };
