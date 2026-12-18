// 結果を読む・分ける・扱いを決める（資料29 6章、資料24 5章）
"use strict";

const { STATUS, ACTOR } = require("./codes");
const { transition, changeMarks } = require("./transition");
const { openTicket, setTicketReason } = require("./tickets");
const { ms, addSec } = require("./work");

const DEVICE_RE = /^[A-Za-z0-9-]{1,16}$/;
const USE_RE = /^[A-Za-z0-9]{1,32}$/;
const JUDGES = ["N", "W", "M", "A", "U"]; // M：中度判定（T61、ADR-049）

// 結果の文字列のキーのうち、results の文書に写すもの（資料25 3.9）
const COPY_KEYS = ["fmt", "j", "why", "tdev", "trng", "qc", "bat", "cfg", "fw", "lost", "npos", "mc", "lmax", "dur"];

/**
 * 結果の文字列を読む（資料20 4.2）
 * @returns {{ok:true, v:object, dev:string, seq:number, use:string} | {ok:false, reason:string, dev?:string, seq?:number}}
 */
function parseResult(r) {
  let v;
  try { v = JSON.parse(r); } catch { return { ok: false, reason: "parse" }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, reason: "parse" };
  const dev = typeof v.dev === "string" && DEVICE_RE.test(v.dev) ? v.dev : null;
  const seq = Number.isSafeInteger(v.seq) && v.seq >= 0 ? v.seq : null;
  if (!dev || seq === null) return { ok: false, reason: "parse" };
  if (!Number.isInteger(v.fmt) || !JUDGES.includes(v.j)) return { ok: false, reason: "parse", dev, seq };
  const use = typeof v.use === "string" ? v.use : "";
  return { ok: true, v, dev, seq, use };
}

const resultIdOf = (p) => `${p.dev}-${p.seq}`;
/** 読めない結果の番号：<文脈のデバイスの番号>-x<印の先頭16文字>（資料29 6章） */
const unreadableIdOf = (deviceId, sig) => `${deviceId}-x${String(sig).slice(0, 16)}`;
const isUseId = (s) => typeof s === "string" && USE_RE.test(s);

/** 結果の文書（読めた結果） */
function resultDoc(w, id, item, p, ctx, extra) {
  const doc = {
    id,
    dev: p.dev,
    seq: p.seq,
    useId: p.use || null,
    vehicleId: w.b ? w.b.vehicleId : ctx.vehicleId ?? null,
    raw: item.r,
    sig: item.s,
    via: ctx.via,
    scene: ctx.scene,
    receivedAt: w.now,
    timing: extra.timing,
    handling: extra.handling,
    mixed: !!extra.mixed,
    mount: extra.mount || "unchecked",
    unreadable: null,
  };
  for (const k of COPY_KEYS) if (p.v[k] !== undefined) doc[k] = p.v[k];
  return doc;
}

/** 読めない結果として残す（状態は変えない。資料20 4.7 の2b・4） */
function storeUnreadable(w, id, item, ctx, reason, p = null) {
  const doc = {
    id,
    dev: (p && p.dev) || ctx.deviceId,
    seq: p && p.seq != null ? p.seq : null,
    useId: p && p.use ? p.use : null,
    vehicleId: ctx.vehicleId ?? null,
    raw: item.r,
    sig: item.s,
    via: ctx.via,
    scene: ctx.scene,
    receivedAt: w.now,
    timing: "unknown",
    handling: "unreadable",
    mixed: false,
    mount: "unchecked",
    unreadable: reason,
  };
  w.plan.put("results", doc);
  return doc;
}

/** 「前回の結果が届いていない」印を、この利用1回の結果で外してよいか（資料24 5.6 の終わり） */
function clearsNotReceived(o, use) {
  const m = o.marks && o.marks.notReceived;
  if (!m) return false;
  if (m.useId === use.id) return true;
  return use.returnAcceptedAt != null && m.since != null && ms(use.returnAcceptedAt) <= ms(m.since);
}

/** 取り付けの確かめ（資料24 5.8）。規定の値が空のあいだは比べない */
function mountCheck(cfg, v) {
  if (v.j === "U" && v.why === "boot") return "unchecked";
  const maxDev = cfg.mountMaxDevDeg;
  const maxRng = cfg.mountMaxRangeDeg;
  if (maxDev == null && maxRng == null) return "unchecked";
  const devBad = maxDev != null && typeof v.tdev === "number" && Math.abs(v.tdev) > maxDev;
  const rngBad = maxRng != null && typeof v.trng === "number" && v.trng > maxRng;
  if (devBad || rngBad) return "fault";
  const devOk = maxDev == null || typeof v.tdev === "number";
  const rngOk = maxRng == null || typeof v.trng === "number";
  return devOk && rngOk ? "ok" : "unchecked";
}

/**
 * 結果から付ける印（取り付け異常・デバイスの不調）とチケットを決める（資料24 5.5・5.8）
 * @returns {{marks:object, mount:string, ticketIds:string[]}}
 */
function marksFromResult(w, id, p, useId) {
  const o = w.b.ops;
  const marks = {};
  const ticketIds = [];
  const v = p.v;
  const mount = mountCheck(w.cfg, v);
  if (mount === "fault" && !o.marks.mountFault) {
    const tid = openTicket(w, "mount", "mount", { resultId: id, useId });
    marks.mountFault = { since: w.now, ticketId: tid, resultId: id };
    ticketIds.push(tid);
  }
  if (v.j === "U" && !o.marks.deviceFault) {
    let reason = null;
    if (v.why === "boot") reason = "boot";
    // 走っている区間が足りないのに利用が長い：デバイスの不調の疑い（資料15 C-3.5。余裕があれば）
    else if (v.why === "nomove" && w.cfg.nomoveSuspectSec != null && typeof v.dur === "number" && v.dur >= w.cfg.nomoveSuspectSec) reason = "selfcheck";
    if (reason) {
      const tid = openTicket(w, "device", reason, { resultId: id, useId });
      marks.deviceFault = { since: w.now, ticketId: tid, reason };
      ticketIds.push(tid);
    }
  }
  return { marks, mount, ticketIds };
}

/** いつ届いたかを分ける（資料24 5.3。1 の「読めない」は呼ぶ前に分けておく） */
function timingOf(w, use, ctx) {
  const o = w.b.ops;
  if (o.lastResolvedAt && use.returnAcceptedAt && ms(use.returnAcceptedAt) <= ms(o.lastResolvedAt)) return "before_resolve";
  if (use.result === "waiting") return "on_time";
  if (ctx.via === "ble" && ctx.scene === "rental") return "in_rental";
  return "late";
}

/** 中度判定（遅れて・申し込みの中）で点検候補の印を足す。すでに点検候補ならそのまま（資料24 5.6・6.2） */
function candidateMarks(w, marks, id, refs) {
  if (w.b.ops.marks.candidate) return marks;
  const ticketId = openTicket(w, "candidate", "late_moderate", refs);
  return { ...marks, candidate: { since: w.now, ticketId, resultId: id } };
}

/** 状態を変えずに印だけ付けるときの履歴のきっかけ */
const markTrigger = (marks, fallback) =>
  marks.deviceFault ? "device_fault" : marks.mountFault ? "mount_fault" : fallback;

/**
 * 結果の扱いを決めて Plan に足す（資料29 6章の decideResult）
 * 呼ぶ前に：印が合うこと、読めること、利用1回がこのデバイスのもので返却を受け付けていることを確かめておく
 * @param {object} w   作業場（settle のあと）
 * @param {object} ctx { id, item, p（parseResult）, use, via, scene, mixed, device（文脈のデバイスの文書） }
 * @returns {object} results の文書
 */
function decideResult(w, ctx) {
  const { b, now, cfg, plan } = w;
  const o = b.ops;
  const { id, item, p, use } = ctx;
  const j = p.v.j;
  const timing = timingOf(w, use, ctx);
  let handling = "record_only";
  let mount = "unchecked";
  const refs = { useId: use.id, resultId: id };

  if (timing === "before_resolve") {
    // 記録だけ（直した車両をまた止めないため。資料04 K-074）
  } else if (timing === "on_time" && !(o.status === STATUS.IN_USE && o.cur.useId === use.id)) {
    // 起きないはず（結果を待つ間は利用中のまま）。記録だけにする
  } else {
    const fx = marksFromResult(w, id, p, use.id);
    mount = fx.mount;
    const remove = clearsNotReceived(o, use) ? ["notReceived"] : [];

    if (timing === "on_time") {
      use.result = "received";
      use.resultReceivedAt = now;
      plan.put("uses", use);
      handling = "applied";
      if (j === "A") {
        // 異常判定：申告を出さずに要メンテ（BR-02。点検候補の印があれば BR-04①。ADR-049）
        const ticketId = openTicket(w, "maintenance", o.marks.candidate ? "abnormal_repeat" : "abnormal", refs);
        transition(w, {
          from: STATUS.IN_USE, to: STATUS.MAINT, trigger: "result_abnormal", actor: ACTOR.DEVICE,
          maintReason: { kind: "abnormal", resultId: id, answer: null, at: now },
          addMarks: fx.marks, removeMarks: remove, refs: { ...refs, ticketId },
        });
      } else if (j === "M") {
        // 中度判定：点検候補にして（貸出は続ける）、返却時の申告を出す（BR-03①②、BR-04②。ADR-049）
        let add = fx.marks;
        let ticketId;
        if (o.marks.candidate) {
          ticketId = setTicketReason(w, "candidate", "moderate_waiting") || openTicket(w, "candidate", "moderate_waiting", refs);
        } else {
          ticketId = openTicket(w, "candidate", "moderate_waiting", refs);
          add = { ...add, candidate: { since: now, ticketId, resultId: id } };
        }
        transition(w, {
          from: STATUS.IN_USE, to: STATUS.AVAILABLE, trigger: "result_moderate", actor: ACTOR.DEVICE,
          addMarks: add, removeMarks: remove, refs: { ...refs, ticketId },
        });
        use.report = "open";
        use.reportReason = "moderate";
        use.reportDeadline = addSec(now, cfg.reportAnswerSec);
        use.reportExtended = false;
        plan.put("answers", {
          id: `${use.id}_report`, kind: "report", vehicleId: b.vehicleId, useId: use.id, requestId: null,
          resultId: id, reason: "moderate", answer: null, shownAt: now, answeredAt: null,
        });
      } else {
        transition(w, {
          from: STATUS.IN_USE, to: STATUS.AVAILABLE,
          trigger: j === "U" ? "result_undetermined" : "result_normal", actor: ACTOR.DEVICE,
          addMarks: fx.marks, removeMarks: remove, refs,
        });
      }
    } else if (timing === "in_rental") {
      handling = "rental_check";
      const q = ctx.request;
      if (j === "A" && q && q.status === "open") {
        q.abnormalResultId = id;
        plan.put("rentalRequests", q);
      }
      // 中度判定なら、確認は出さず点検候補の印だけ（資料24 6.2、ADR-049）
      const add = j === "M" ? candidateMarks(w, fx.marks, id, refs) : fx.marks;
      changeMarks(w, { trigger: markTrigger(fx.marks, "result_late"), actor: ACTOR.DEVICE, addMarks: add, removeMarks: remove, refs });
    } else {
      // late（資料24 5.6）
      const requestOpen = !!(b.request && b.request.status === "open");
      if (j === "A") {
        if (o.status === STATUS.AVAILABLE && !requestOpen) {
          handling = "late_applied";
          const ticketId = openTicket(w, "maintenance", "late_abnormal", refs);
          transition(w, {
            from: STATUS.AVAILABLE, to: STATUS.MAINT, trigger: "result_late", actor: ACTOR.DEVICE,
            maintReason: { kind: "late_abnormal", resultId: id, answer: null, at: now },
            addMarks: fx.marks, removeMarks: remove, refs: { ...refs, ticketId },
          });
        } else if (o.status === STATUS.RESERVED || o.status === STATUS.AVAILABLE) {
          // 予約中・貸出の申し込み中：確認待ちの異常判定にして、貸出前の確認（abnormal）に乗せる
          handling = "late_applied";
          if (!o.pendingAbnormal) o.pendingAbnormal = { resultId: id, since: now, cause: "late" };
          plan.put("vehicleOps", o);
          changeMarks(w, { trigger: markTrigger(fx.marks, "result_late"), actor: ACTOR.DEVICE, addMarks: fx.marks, removeMarks: remove, refs });
        } else if (o.status === STATUS.IN_USE) {
          handling = "late_applied";
          let add = fx.marks;
          if (!o.marks.candidate) {
            const ticketId = openTicket(w, "candidate", "late_abnormal", refs);
            add = { ...add, candidate: { since: now, ticketId, resultId: id } };
          }
          changeMarks(w, { trigger: "result_late", actor: ACTOR.DEVICE, addMarks: add, removeMarks: remove, refs });
        } else {
          // 要メンテ・点検中：すでに貸出除外されているので記録だけ
          changeMarks(w, { trigger: markTrigger(fx.marks, "result_late"), actor: ACTOR.DEVICE, addMarks: fx.marks, removeMarks: remove, refs });
        }
      } else if (j === "M" && (o.status === STATUS.AVAILABLE || o.status === STATUS.RESERVED || o.status === STATUS.IN_USE)) {
        // 遅れて届いた中度判定：点検候補の印を付けるだけ（資料24 5.6、ADR-049）。要メンテ・点検中は下の記録だけ
        handling = "late_applied";
        changeMarks(w, { trigger: "result_late", actor: ACTOR.DEVICE, addMarks: candidateMarks(w, fx.marks, id, refs), removeMarks: remove, refs });
      } else {
        handling = "late_applied";
        changeMarks(w, { trigger: markTrigger(fx.marks, "result_late"), actor: ACTOR.DEVICE, addMarks: fx.marks, removeMarks: remove, refs });
      }
    }
  }

  // デバイスの最後の知らせ（ファーム・設定値の版）と、Wi-Fi 版の今の利用1回（資料29 5.4 の7、6章の9）
  const dev = ctx.device;
  if (dev) {
    let touched = false;
    if (typeof p.v.fw === "string" && dev.fw !== p.v.fw) { dev.fw = p.v.fw; touched = true; }
    if (typeof p.v.cfg === "string" && dev.cfg !== p.v.cfg) { dev.cfg = p.v.cfg; touched = true; }
    if (dev.cur && dev.cur.useId === use.id) { dev.cur = { useId: null, phase: null, startDelivered: false }; touched = true; }
    if (touched) plan.put("devices", dev);
  }

  o.lastResult = { resultId: id, j, at: now, tdev: p.v.tdev ?? null, trng: p.v.trng ?? null, timing };
  plan.put("vehicleOps", o);
  const doc = resultDoc(w, id, item, p, ctx, { timing, handling, mixed: ctx.mixed, mount });
  plan.put("results", doc);
  return doc;
}

module.exports = {
  parseResult, resultIdOf, unreadableIdOf, isUseId, storeUnreadable, decideResult,
  mountCheck, clearsNotReceived, timingOf, DEVICE_RE, USE_RE,
};
