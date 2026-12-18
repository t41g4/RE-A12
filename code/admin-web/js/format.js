// 表示の決まり（資料30 4.5、資料26 5.1〜5.3）
// - データの中の値（英語のコード。資料25 4章）を、用語集（資料02）の言葉に変えるのはこのファイルだけ
// - 画面に出す文字は html`...` で組み立て、差し込む値はすべてエスケープする（XSS を防ぐ）
// DOM を使わないので、node --test で確かめられる（test/format.test.js）

// ---------------------------------------------------------------------------
// エスケープと HTML の組み立て
// ---------------------------------------------------------------------------

/** HTML として働く文字を置き換える */
export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/** エスケープ済みの HTML（html`` が返すもの）。これだけはそのまま差し込む */
export class SafeHtml {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

function part(v) {
  if (v == null || v === false) return "";
  if (v instanceof SafeHtml) return v.s;
  if (Array.isArray(v)) return v.map(part).join("");
  return esc(v);
}

/** タグ付きテンプレート。${} の値は自動でエスケープされる（SafeHtml と、その配列はそのまま） */
export function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => { out += part(v) + strings[i + 1]; });
  return new SafeHtml(out);
}

// ---------------------------------------------------------------------------
// 値のコード → 言葉（資料25 4章）。表にない値は「不明な値」
// ---------------------------------------------------------------------------

export const UNKNOWN = "不明な値";

export const LABELS = {
  // 4.1 状態
  status: {
    available: "貸出できる",
    reserved: "予約中",
    in_use: "利用中",
    maintenance_required: "要メンテ",
    inspecting: "点検中",
  },
  // 4.2 印
  mark: {
    candidate: "点検候補",
    mount_fault: "取り付け異常",
    device_fault: "デバイスの不調",
    not_received: "前回の結果が届いていない",
  },
  // 4.3 デバイスの不調の理由
  deviceFault: {
    boot: "起動時の故障",
    unreachable: "貸出のときに2回続けてやり取りできない",
    selfcheck: "自己診断",
  },
  // 4.4 要メンテの理由
  maintReason: {
    abnormal: "異常判定",
    moderate_felt: "中度判定", // 申告の答え（異常を感じた）は maintReasonText が足す（ADR-049）
    precheck_puncture: "利用者が「パンクしている」と答えた（貸出前の確認・予約中の申し出）", // 予約中の申し出もこのコードで記録される（資料26 4.4、ADR-056）
    late_abnormal: "遅れて届いた異常判定",
    not_received_felt: "結果が2回続けて届かなかった", // 申告の答えは maintReasonText が足す（ADR-054）
  },
  // 4.6 答え
  answer: {
    felt: "異常を感じた",
    not_felt: "異常は感じなかった",
    no_answer: "答えなかった",
    ok: "問題なさそう",
    puncture: "パンクしている",
    none: "答えなかった（答えずに進んだ）",
  },
  // 4.5 貸出前の確認の理由
  confirmReason: {
    abnormal: "異常判定",
    unreachable: "デバイスとやり取りできない",
    not_received: "前回の結果が届いていない",
  },
  // 結果の判定（資料20 4.2 の j）
  judge: {
    N: "正常判定",
    W: "要観察",
    M: "中度判定",
    A: "異常判定",
    U: "判定できなかった",
  },
  // 判定できなかった理由（資料20 4.2 の why）
  why: {
    boot: "起動時の故障",
    nomove: "走っている区間が足りない",
  },
  // 4.9 いつ届いたか
  timing: {
    on_time: "時間どおり",
    in_rental: "貸出の申し込みの中で",
    late: "遅れて",
    before_resolve: "解除より前の利用",
    unknown: "利用1回がわからない",
  },
  // 4.11 保守チケットの種類
  ticketKind: {
    maintenance: "要メンテ車両",
    candidate: "点検候補",
    mount: "取り付け異常",
    device: "デバイスの不調",
  },
  // 4.11 優先度
  priority: { high: "高", medium: "中", low: "低" },
  // チケットの対応の状態（資料25 3.10）
  ticketState: { open: "開いている", working: "点検中", closed: "閉じた" },
  // 4.12 理由の要約
  reasonCode: {
    abnormal: "異常判定",
    abnormal_repeat: "点検候補がまた異常判定",
    moderate_waiting: "中度判定・申告の答えを待っている",
    moderate_felt: "中度判定・申告：異常を感じた",
    moderate_not_felt: "中度判定・申告：異常は感じなかった",
    moderate_no_answer: "中度判定・申告：答えなかった",
    late_moderate: "遅れて届いた中度判定",
    precheck_puncture: "利用者が「パンクしている」と答えた（貸出前の確認・予約中の申し出）", // 予約中の申し出もこのコードで記録される（資料26 4.4、ADR-056）
    precheck_abnormal: "貸出前の確認で異常判定",
    late_abnormal: "遅れて届いた異常判定",
    not_received_felt: "結果が2回続けて届かなかった・申告：異常を感じた",
    mount: "取り付けのずれ・変わり幅が大きい",
    boot: "起動時の故障",
    unreachable: "2回続けてやり取りできなかった",
    selfcheck: "自己診断",
  },
  // 4.13 チケットを閉じた理由
  closeReason: {
    resolved: "解除",
    candidate_inspected: "点検候補の点検",
    device_serviced: "デバイスの整備",
    moved_to_maintenance: "要メンテ車両に移った",
  },
  // 4.14 履歴のきっかけ
  trigger: {
    reserved: "予約",
    reservation_cancelled: "予約の取り消し",
    reservation_expired: "予約の期限切れ",
    rental_confirmed: "貸出の確定",
    precheck_puncture: "利用者が「パンクしている」と答えた（貸出前の確認・予約中の申し出）", // 予約中の申し出もこのコードで記録される（資料26 4.4、ADR-056）
    result_normal: "結果（正常判定・要観察）",
    result_moderate: "結果（中度判定）",
    result_abnormal: "結果（異常判定）",
    result_undetermined: "結果（判定できなかった）",
    result_late: "遅れて届いた結果",
    result_wait_expired: "結果を待つ時間が過ぎた",
    report_felt: "申告で「異常を感じた」",
    mount_fault: "取り付け異常の印を付けた",
    device_fault: "デバイスの不調の印を付けた",
    inspection_started: "点検中にした",
    resolved: "解除",
    candidate_inspected: "点検候補の点検",
    device_serviced: "デバイスの整備",
  },
  // 4.15 点検結果（画面に並べる順）
  inspection: {
    puncture: "パンク",
    low_pressure: "空気圧の低下",
    tire_damage: "タイヤの損傷",
    wheel_damage: "ホイールの損傷",
    mount_loose: "センサーの緩み・取り付け不良",
    sensor_fault: "センサーの故障",
    other: "その他の異常",
    no_issue: "異常なし",
    false_alarm: "誤検知",
  },
  // 点検の記録の種類（資料25 3.13 kind）
  inspectionKind: {
    resolve: "解除",
    candidate: "点検候補の点検",
    device_service: "デバイスの整備",
  },
  // 整備の種類
  serviceType: { reattach: "取り付け直し", replace: "交換" },
  // 通信の道
  path: { wifi: "Wi-Fi 版", ble: "BLE 版" },
  // 役割（資料27）
  role: { viewer: "閲覧者", staff: "整備の担当", admin: "管理者", rider: "利用者" },
  // 履歴の「誰が」（資料25 3.12 actor.kind）
  actor: { rider: "利用者", staff: "整備の担当", device: "デバイス", system: "仕組み" },
  // 申告・確認の種類（資料25 3.11 kind）
  answerKind: { report: "返却時の申告", precheck: "貸出前の確認" },
};

/** コードを言葉に変える。表にない値・空は「不明な値」（null / undefined は "—"） */
export function label(group, code) {
  if (code == null || code === "") return "—";
  const t = LABELS[group];
  if (!t) throw new Error(`知らない表: ${group}`);
  return Object.prototype.hasOwnProperty.call(t, code) ? t[code] : UNKNOWN;
}

/** 状態・印などの色のクラス名（css/style.css。資料30 4.5） */
export const TONE = {
  status: {
    available: "ok",
    reserved: "low",
    in_use: "low",
    maintenance_required: "urgent",
    inspecting: "high",
  },
  mark: {
    candidate: "medium",
    not_received: "sub",
    mount_fault: "purple",
    device_fault: "purple",
  },
  priority: { high: "urgent", medium: "medium", low: "low" },
  judge: { N: "ok", W: "medium", A: "urgent", U: "sub" },
};

export function tone(group, code) {
  return (TONE[group] && TONE[group][code]) || "sub";
}

// ---------------------------------------------------------------------------
// 時刻と経過時間（資料26 5.3）。時刻はミリ秒の数（Firestore の時刻は data.js で変える）
// ---------------------------------------------------------------------------

const JST_OFFSET_MS = 9 * 3600 * 1000;

function jstParts(ms) {
  const d = new Date(ms + JST_OFFSET_MS); // UTC の関数で読むと日本時間になる
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}

/** 日本時間で「12/13 20:01」。年が今と違うときだけ「2025/12/13 20:01」 */
export function fmtTime(ms, now = Date.now()) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const p = jstParts(ms);
  const pad = (n) => String(n).padStart(2, "0");
  const base = `${p.mo}/${p.d} ${pad(p.h)}:${pad(p.mi)}`;
  return p.y === jstParts(now).y ? base : `${p.y}/${base}`;
}

/** 経過時間を「13分」「1時間33分」「2日」に丸める（1分未満は「1分未満」） */
export function fmtElapsed(ms, now = Date.now()) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const min = Math.floor(Math.max(0, now - ms) / 60000);
  if (min < 1) return "1分未満";
  if (min < 60) return `${min}分`;
  if (min < 24 * 60) {
    const h = Math.floor(min / 60), m = min % 60;
    return m ? `${h}時間${m}分` : `${h}時間`;
  }
  return `${Math.floor(min / (24 * 60))}日`;
}

/** 角度は整数の「°」（資料26 5.3） */
export function fmtDeg(v) {
  return v == null || !Number.isFinite(Number(v)) ? "—" : `${Math.round(Number(v))}°`;
}

/** 電池の残量。null は「不明」（MVP。FR-D6） */
export function fmtBattery(v) {
  return v == null ? "不明" : `${Math.round(Number(v))}%`;
}

// ---------------------------------------------------------------------------
// まとめた言い方
// ---------------------------------------------------------------------------

/** 車両の印のコードの並び（markList が正。なければ marks から作る） */
export function markCodes(v) {
  if (Array.isArray(v?.markList)) return v.markList;
  const m = v?.marks || {};
  const map = { candidate: "candidate", mountFault: "mount_fault", deviceFault: "device_fault", notReceived: "not_received" };
  return Object.keys(map).filter((k) => m[k]).map((k) => map[k]);
}

/** 「検知できない状態」の理由（取り付け異常・デバイスの不調）。当てはまらなければ null（資料26 4.2・5.2） */
export function undetectableText(v) {
  const m = v?.marks || {};
  const parts = [];
  if (m.mountFault) parts.push(LABELS.mark.mount_fault);
  if (m.deviceFault) {
    const r = m.deviceFault.reason;
    parts.push(r ? `${LABELS.mark.device_fault}：${label("deviceFault", r)}` : LABELS.mark.device_fault);
  }
  return parts.length ? parts.join("／") : null;
}

/** 要メンテの理由の文（資料26 4.4 の見出し）。要メンテでないとき null */
export function maintReasonText(v) {
  const r = v?.maintReason;
  if (!r) return null;
  let s = label("maintReason", r.kind);
  if (r.at != null) s += `（${fmtTime(r.at)}）`;
  if (r.answer) s += `・返却時の申告「${label("answer", r.answer)}」`;
  return s;
}

/** 最後の結果の要約（SW-02） */
export function lastResultText(v) {
  const r = v?.lastResult;
  if (!r) return "—";
  return `${label("judge", r.j)} ${fmtTime(r.at)}`;
}

/** 最後の点検の要約（SW-02） */
export function lastInspectionText(v) {
  const r = v?.lastInspection;
  if (!r) return "—";
  return `${fmtTime(r.at)} ${r.result ? label("inspection", r.result) : "デバイスの整備"}`;
}

/**
 * ステーションの表示（SW-02・SW-04・SW-05・履歴。ADR-056、T62）
 * stations は { 番号: { name, dummy } }。名前がわからなければ番号だけ、番号もなければ「—」
 */
export function stationText(id, stations) {
  if (!id) return "—";
  const s = stations?.[id];
  if (!s) return id;
  return `${id} ${s.name ?? ""}${s.dummy ? "（表示用）" : ""}`.trim();
}
