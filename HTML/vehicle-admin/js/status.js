// CycleInfo の値と表示の対応（要メンテ車両自動検知システムの mirrorCycleInfo が書き込む値）
//   status:          normal / caution / maintenance_required / repairing / reserved / in_use
//   vibration_level: none / medium / severe
//   user_report:     利用者からの未対応の申告があれば true
//   lending_stopped: 貸出停止中なら true
export const STATUS = {
  normal: { label: "正常", cls: "normal", group: "normal" },
  reserved: { label: "予約中", cls: "normal", group: "normal" },
  in_use: { label: "利用中", cls: "normal", group: "normal" },
  caution: { label: "中度を検知（貸出継続）", cls: "caution", group: "caution" },
  maintenance_required: { label: "要メンテナンス（貸出停止）", cls: "maintenance", group: "maintenance" },
  repairing: { label: "点検済み・端末の解除待ち", cls: "repairing", group: "maintenance" },
};

export function statusInfo(s) {
  return STATUS[s] || { label: s || "-", cls: "unknown", group: "normal" };
}

export const VIBRATION = { none: "なし", medium: "中度", severe: "重度" };

export const STATUS_REASON = {
  sensor_fault: "センサーが異常を検知",
  "sensor_fault+user_report": "センサーの検知＋利用者申告",
  ble_relay: "貸出前の端末確認で異常を検知",
  awaiting_device_clear: "点検結果を登録済み（端末の解除待ち）",
  maintenance_cleared: "点検完了・端末の解除を確認",
  maintenance_done: "点検完了",
  force_available: "点検完了（端末の解除を待たずに復旧）",
};

// 点検で確認した実際の状態（Cloud Functions の TRUE_STATES と同じ値）
export const TRUE_STATES = [
  ["PUNCTURE", "パンク"],
  ["LOW_PRESSURE", "空気圧の低下"],
  ["TIRE_DAMAGE", "タイヤの損傷"],
  ["WHEEL_DAMAGE", "ホイールの損傷"],
  ["MOUNT_LOOSE", "センサーの緩み・取り付け不良"],
  ["SENSOR_FAULT", "センサーの故障"],
  ["OTHER", "その他の異常"],
  ["NORMAL", "異常なし"],
  ["FALSE_ALARM", "誤検知（異常なし）"],
];

export function formatTimestamp(ts) {
  if (!ts) return "-";
  const d = ts.toDate ? ts.toDate() : typeof ts === "number" ? new Date(ts) : null;
  if (!d) return String(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
