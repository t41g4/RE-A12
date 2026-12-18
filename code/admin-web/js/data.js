// データの読み込み（資料30 4.2）。見張り（Firestore の onSnapshot）で、変わったらすぐ描き直す
// コレクションの名前と項目は資料25。管理Web は vehicles（利用者用）を読まない

export const OPEN_TICKET_LIMIT = 200; // 【仮】資料30 4.2
export const HISTORY_PAGE = 20;

/** 全車両（SW-02）。MVP は全部読んで画面の側で絞る（資料26 5.6） */
export function watchVehicles(be, cb, onError) {
  return be.watchQuery("vehicleOps", {}, cb, onError);
}

/** 開いている保守チケット（見出しの帯・SW-03） */
export function watchOpenTickets(be, cb, onError) {
  return be.watchQuery("tickets", { where: [["state", "in", ["open", "working"]]], limit: OPEN_TICKET_LIMIT }, cb, onError);
}

/** ステーション（解除で戻したステーションを選ぶ・一覧と詳細に名前を出す。ADR-056）。役割があれば読める（資料25 5章） */
export function watchStations(be, cb, onError) {
  return be.watchQuery("stations", {}, cb, onError);
}

export function watchVehicle(be, vehicleId, cb, onError) {
  return be.watchDoc("vehicleOps", vehicleId, cb, onError);
}

export function watchVehicleTickets(be, vehicleId, cb, onError) {
  return be.watchQuery("tickets", { where: [["vehicleId", "==", vehicleId], ["state", "in", ["open", "working"]]] }, cb, onError);
}

/** デバイスの登録情報。閲覧者はルールで読めないので呼ばない（資料30 4.2） */
export function watchDevice(be, deviceId, cb, onError) {
  return be.watchDoc("devices", deviceId, cb, onError);
}

const HISTORY_SOURCES = [
  { col: "events", at: "at", kind: "event" },
  { col: "results", at: "receivedAt", kind: "result" },
  { col: "answers", at: "shownAt", kind: "answer" },
  { col: "inspections", at: "at", kind: "inspection" },
];

/**
 * 1台の履歴（SW-04）。状態の履歴・結果・申告の回答・点検結果を、新しい順に混ぜて返す。
 * それぞれ新しい順に limit 件ずつ見張り、混ぜてから limit 件に切る。
 * 「もっと見る」は limit を増やして見張り直す（資料30 5.4 の5）。
 * cb には { items, results } を渡す（results はデバイスの欄に最後の結果の値を出すため）
 */
export function watchHistory(be, vehicleId, limit, cb, onError) {
  const got = {};
  const emit = () => {
    if (HISTORY_SOURCES.some((s) => !got[s.col])) return; // 全部そろってから出す
    const items = mergeHistory(got, limit);
    const hasMore = HISTORY_SOURCES.some((s) => got[s.col].length >= limit) || items.length < countAll(got);
    cb({ items, hasMore, results: got.results });
  };
  const unsubs = HISTORY_SOURCES.map((s) => be.watchQuery(
    s.col,
    { where: [["vehicleId", "==", vehicleId]], orderBy: [s.at, "desc"], limit },
    (rows) => { got[s.col] = rows; emit(); },
    onError,
  ));
  return () => unsubs.forEach((u) => u && u());
}

function countAll(got) {
  return HISTORY_SOURCES.reduce((n, s) => n + got[s.col].length, 0);
}

/** 4つの履歴を時刻の新しい順に混ぜる（同じ時刻なら 状態の履歴 → 結果 → 回答 → 点検 の順に後ろ） */
export function mergeHistory(got, limit) {
  const all = [];
  HISTORY_SOURCES.forEach((s, rank) => {
    for (const d of got[s.col] || []) all.push({ kind: s.kind, at: d[s.at] ?? 0, rank, doc: d });
  });
  all.sort((a, b) => b.at - a.at || b.rank - a.rank);
  return all.slice(0, limit);
}
