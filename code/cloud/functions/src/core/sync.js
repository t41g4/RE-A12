// Wi-Fi 版の同期：cmd の決め方（資料24 7.3、資料20 6.4）
"use strict";

/**
 * @param {string|null} deviceUse  デバイスが今記録している利用1回（空なら null）
 * @param {object|null} cur        devices.cur（{ useId, phase, startDelivered }）
 * @returns {{cmd: {t:string,use:string}|null, delivered: boolean}}
 *   delivered：利用開始が初めて伝わった（use が cur.useId と同じで startDelivered が false）
 */
function decideCmd(deviceUse, cur) {
  const x = deviceUse || null;
  const c = cur && cur.useId ? cur : null;
  if (!x) {
    if (c && c.phase === "active") return { cmd: { t: "start", use: c.useId }, delivered: false };
    return { cmd: null, delivered: false }; // 返却待ち・なし
  }
  if (c && c.useId === x) {
    if (c.phase === "returning") return { cmd: { t: "return", use: x }, delivered: false };
    return { cmd: null, delivered: !c.startDelivered };
  }
  // 別の利用1回、またはなし：前の利用1回の返却を先に（資料24 5.7）
  return { cmd: { t: "return", use: x }, delivered: false };
}

module.exports = { decideCmd };
