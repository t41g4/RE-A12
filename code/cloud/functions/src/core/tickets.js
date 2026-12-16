// 保守チケット（資料29 4.6、資料24 4.6、資料25 3.10）
// 1台・1種類につき、開いている（open・working）チケットは1つまで。優先度は種類で決まる。
"use strict";

const { TICKET_PRIORITY } = require("./codes");

const isOpen = (t) => t.state === "open" || t.state === "working";
const openOf = (w, kind) => w.b.tickets.find((t) => t.kind === kind && isOpen(t)) || null;

/**
 * 開いているものがなければ作る。あれば reasonCode だけ直す
 * @returns {string} チケットの番号
 */
function openTicket(w, kind, reasonCode, refs = {}) {
  if (!TICKET_PRIORITY[kind]) throw new Error(`知らないチケットの種類 ${kind}`);
  const cur = openOf(w, kind);
  if (cur) {
    if (cur.reasonCode !== reasonCode) {
      cur.reasonCode = reasonCode;
      w.plan.put("tickets", cur);
    }
    return cur.id;
  }
  const t = {
    id: w.newId("tickets"),
    vehicleId: w.b.vehicleId,
    kind,
    priority: TICKET_PRIORITY[kind],
    state: "open",
    reasonCode,
    createdAt: w.now,
    suspectedSince: null, // 点検候補から要メンテに移ったとき、点検候補になった時刻（transition が書く。資料24 4.6、ADR-049 の16）
    workingAt: null,
    closedAt: null,
    closedBy: null,
    closeReason: null,
    refs: {
      resultId: refs.resultId ?? null,
      useId: refs.useId ?? null,
      inspectionId: refs.inspectionId ?? null,
    },
  };
  w.b.tickets.push(t);
  w.plan.put("tickets", t);
  return t.id;
}

/** 開いているチケットの理由の要約だけを直す（なければ何もしない） */
function setTicketReason(w, kind, reasonCode) {
  const cur = openOf(w, kind);
  if (cur && cur.reasonCode !== reasonCode) {
    cur.reasonCode = reasonCode;
    w.plan.put("tickets", cur);
  }
  return cur ? cur.id : null;
}

/** 開いている（open）要メンテ車両・点検候補のチケットを working に（点検中にしたとき） */
function setWorking(w, kinds) {
  for (const t of w.b.tickets) {
    if (kinds.includes(t.kind) && t.state === "open") {
      t.state = "working";
      t.workingAt = w.now;
      w.plan.put("tickets", t);
    }
  }
}

/**
 * 開いている・点検中のチケットを閉じる
 * @param {object|null} by  閉じた人 { uid, name }。仕組みが閉じたときは null
 * @returns {string[]} 閉じたチケットの番号
 */
function closeTickets(w, kinds, closeReason, by, inspectionId = null) {
  const ids = [];
  for (const t of w.b.tickets) {
    if (kinds.includes(t.kind) && isOpen(t)) {
      t.state = "closed";
      t.closedAt = w.now;
      t.closedBy = by ? { uid: by.uid ?? null, name: by.name ?? null } : null;
      t.closeReason = closeReason;
      if (inspectionId) t.refs = { ...t.refs, inspectionId };
      w.plan.put("tickets", t);
      ids.push(t.id);
    }
  }
  return ids;
}

module.exports = { openTicket, setTicketReason, setWorking, closeTickets, openOf, isOpen };
