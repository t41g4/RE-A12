// 関数の呼び出しとエラーの言い換え（資料30 4.3・4.4、資料26 5.4）
// すべての操作はここの runCall() から呼ぶ

/** Firebase の返事の名前（"functions/failed-precondition" など）から "failed-precondition" を取り出す */
export function errorCode(err) {
  const c = String(err?.code ?? "");
  if (!c) return /network|fetch|offline/i.test(String(err?.message ?? "")) ? "unavailable" : "unknown";
  return c.replace(/^functions\//, "");
}

/** details.reason・details.field（資料29 4.2） */
export function errorDetails(err) {
  const d = err?.details;
  return d && typeof d === "object" ? { reason: d.reason ?? null, field: d.field ?? null } : { reason: null, field: null };
}

const REASON_FIELD_TEXT = {
  device_unknown: "登録されていない番号です",
  device_revoked: "使えなくしたデバイスです（失効）",
  device_in_use: "ほかの車両に付いているデバイスです",
  same_device: "今付いているデバイスと同じ番号です",
  mount_not_checked: "解除の前に、センサーの取り付けを確かめてください",
  station_not_found: "このステーションは選べません（ないか、表示用です）。選び直してください", // ADR-056
};
/** details.field がないときに、そばに出す項目 */
const REASON_FIELD = { mount_not_checked: "mountChecked", station_not_found: "stationId" };

/**
 * エラーを、画面に出す文と、そのあとの動きに言い換える（資料30 4.4）
 * action: "reauth"（身分証を新しくする）／"login"（SW-01 へ）／"reload"（車両を読み直す）／"field"（項目のそばに出す）／"retry"
 */
export function describeError(err) {
  const code = errorCode(err);
  const { reason, field } = errorDetails(err);
  if (reason && REASON_FIELD_TEXT[reason]) {
    return { message: REASON_FIELD_TEXT[reason], action: "field", field: field || REASON_FIELD[reason] || "newDeviceId" };
  }
  switch (code) {
    case "permission-denied":
      return { message: "この操作をする権限がありません", action: "reauth" };
    case "unauthenticated":
      return { message: "ログインし直してください", action: "login" };
    case "failed-precondition":
      return { message: "車両の状態が変わったため、登録できませんでした。最新の状態を確かめてください", action: "reload" };
    case "invalid-argument":
      return { message: "入力を確かめてください", action: "field", field };
    case "not-found":
      return { message: reason === "device_not_found" ? "デバイスが見つかりません" : "車両が見つかりません", action: "reload", field };
    case "deadline-exceeded":
    case "unavailable":
      return { message: "通信できませんでした。もう一度お試しください", action: "reload" };
    default:
      return { message: "うまくいきませんでした。時間をおいて、もう一度お試しください", action: "retry" };
  }
}

/**
 * ボタンから関数を呼ぶ（資料30 4.3）
 * 1. すぐ押せなくして「送っています…」 2. 呼ぶ 3. 失敗したらボタンを戻し、入力は消さない
 * 成功なら返事を、失敗なら describeError() の結果を { error } で返す（投げない）
 */
export async function runCall(be, button, name, input) {
  const original = button ? button.textContent : "";
  if (button) { button.disabled = true; button.textContent = "送っています…"; }
  try {
    const data = await be.call(name, input);
    return { ok: true, data };
  } catch (err) {
    console.error(`${name} が失敗しました`, err); // 中身はコンソールにだけ出す（資料30 4.4）
    return { ok: false, error: describeError(err), raw: err };
  } finally {
    if (button) { button.disabled = false; button.textContent = original; }
  }
}
