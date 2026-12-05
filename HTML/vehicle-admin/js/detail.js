import { db, auth, functions } from "./firebase.js";
import { logout, requireAuth } from "./auth.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";
import {
  doc, getDoc, onSnapshot, updateDoc, Timestamp, collection, query, where,
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";
import { httpsCallable } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-functions.js";
import { statusInfo, VIBRATION, STATUS_REASON, TRUE_STATES, formatTimestamp, esc } from "./status.js";

// 未ログインならログインページへ
requireAuth(() => { window.location.href = 'index.html'; });

// sessionStorageから車両IDを取得
const bikeId = sessionStorage.getItem('selectedBikeId');
if (!bikeId) window.location.href = 'list.html';

let bike = null;          // CycleInfo/{id}
let managed = null;       // vehicles/{id} がある＝要メンテ車両自動検知システムが管理する車両
let tickets = null;       // 未完了の保守チケット（null＝未取得、[]＝なし）
let ticketError = '';
let justRestored = false;

// 点検結果の選択肢
document.getElementById('true-state').innerHTML =
  '<option value="">選択してください</option>' + TRUE_STATES.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');

// ログインが確定してから読み込む（未確定のまま読むと権限エラーになるため）
let started = false;
onAuthStateChanged(auth, (user) => {
  if (!user || started || !bikeId) return;
  started = true;
  start();
});

async function start() {
  // Firestoreからリアルタイム取得
  onSnapshot(doc(db, 'CycleInfo', bikeId), (snapshot) => {
    if (!snapshot.exists()) {
      alert('車両データが見つかりません');
      window.location.href = 'list.html';
      return;
    }
    bike = { id: snapshot.id, ...snapshot.data() };
    render();
  });

  try {
    managed = (await getDoc(doc(db, 'vehicles', bikeId))).exists();
  } catch (e) {
    managed = false;
  }
  if (managed) {
    // 未完了のチケット（閲覧は管理者のみ）
    const q = query(collection(db, 'tickets'), where('vehicleId', '==', bikeId), where('status', 'in', ['OPEN', 'IN_PROGRESS']));
    onSnapshot(q, (snap) => {
      tickets = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      ticketError = '';
      render();
    }, (err) => {
      tickets = [];
      ticketError = err.code === 'permission-denied'
        ? 'このアカウントには管理者権限がありません。cloud/scripts/set_admin.js で admin を付与し、ログインし直してください。'
        : `保守チケットを読み込めませんでした（${err.code || err.message}）`;
      render();
    });
  }
  render();
}

const show = (id, on) => { document.getElementById(id).style.display = on ? (id === 'restore-area' ? 'flex' : 'block') : 'none'; };

// 詳細を描画
function render() {
  if (!bike) return;
  const st = statusInfo(bike.status);
  document.getElementById('d-id').textContent = bike.id;
  document.getElementById('d-status').innerHTML = `<span class="badge ${st.cls}">${esc(st.label)}</span>`;
  const stopped = bike.lending_stopped ?? (bike.status === 'maintenance_required');
  document.getElementById('d-lending').innerHTML = stopped
    ? '<span class="badge maintenance">停止中</span>' : '<span class="badge normal">貸出可能</span>';
  document.getElementById('d-reason').textContent = STATUS_REASON[bike.status_reason] || bike.status_reason || '-';
  document.getElementById('d-vibration').textContent = VIBRATION[bike.vibration_level] || bike.vibration_level || '-';
  document.getElementById('d-report').textContent = bike.user_report ? 'あり' : 'なし';
  document.getElementById('d-synced').textContent = formatTimestamp(bike.last_synced);
  document.getElementById('d-maintenance').textContent = formatTimestamp(bike.last_maintenance);

  show('restore-area', false);
  show('legacy-restore-area', false);
  show('info-area', false);
  if (justRestored) return;
  document.getElementById('restored-msg').style.display = 'none';

  if (managed === null) return;  // 判定中

  // 従来の車両（システム未導入）：これまでどおり直接戻す
  if (!managed) {
    show('legacy-restore-area', bike.status === 'maintenance_required');
    return;
  }
  if (ticketError) { info(ticketError, true); return; }
  if (tickets === null) return;

  const tire = tickets.find((t) => t.category === 'TIRE') || tickets[0];
  if (tire) {
    document.getElementById('restore-title').textContent = tire.lendingStopped ? '要メンテナンス（貸出停止中）' : '点検対象（貸出は継続中）';
    document.getElementById('restore-sub').textContent = '点検が終わったら、点検結果を登録して復旧してください';
    document.getElementById('ticket-info').innerHTML =
      `保守チケット：優先度 <b>${esc(PRIO[tire.priority] || tire.priority)}</b>・${esc(LEVEL[tire.level] || tire.level || '-')}` +
      `${tire.test ? '・<b>テスト注入</b>' : ''}${tickets.length > 1 ? `（ほか ${tickets.length - 1} 件）` : ''}`;
    show('restore-area', true);
    return;
  }
  if (bike.status === 'repairing') {
    info('点検結果は登録済みです。自転車が次に Wi-Fi に接続して端末の異常保持が解除されると、自動で「正常」に戻ります。');
  } else if (bike.status === 'caution') {
    info('中度の振動を検知しました（貸出は継続中）。直前の利用者に通知しています。利用者から申告があれば自動で貸出停止になります。');
  } else if (bike.status === 'maintenance_required') {
    info('貸出停止中ですが、未完了の保守チケットが見つかりません。要メンテ車両の管理画面（dashboard）で確認してください。', true);
  }
}

const PRIO = { LOW: '低', MEDIUM: '中', HIGH: '高', URGENT: '緊急' };
const LEVEL = { SEVERE: '重度の異常', MEDIUM: '中度の異常', SUSPECT: '要観察', USER_REPORT: '利用者申告', MOUNT_FAULT: 'センサー取り付け異常' };

function info(text, warn = false) {
  const el = document.getElementById('info-area');
  el.textContent = text;
  el.className = 'info-area' + (warn ? ' warn' : '');
  show('info-area', true);
}

// 復旧処理（システムが管理する車両）：点検結果を登録 → 端末へ解除コマンド → 端末の解除を確認して「正常」
window.restore = async function() {
  const err = document.getElementById('restore-error');
  const btn = document.getElementById('restore-btn');
  const tire = (tickets || []).find((t) => t.category === 'TIRE') || (tickets || [])[0];
  const trueState = document.getElementById('true-state').value;
  const mountChecked = document.getElementById('mount-checked').checked;
  const clipChecked = document.getElementById('clip-checked').checked;
  err.textContent = '';
  if (!tire) { err.textContent = '保守チケットが見つかりません'; return; }
  if (!trueState) { err.textContent = '点検結果を選んでください'; return; }
  if (!mountChecked || !clipChecked) { err.textContent = '確認項目に両方チェックを入れてください'; return; }

  btn.disabled = true;
  btn.textContent = '更新中...';
  try {
    const res = await httpsCallable(functions, 'resolveTicket')({
      ticketId: tire.id,
      trueState,
      falsePositive: trueState === 'NORMAL' || trueState === 'FALSE_ALARM',
      mountChecked,
      clipChecked,
      notes: document.getElementById('notes').value.trim(),
      forceAvailable: document.getElementById('force-available').checked,
    });
    const waiting = res.data && res.data.vehicleStatus === 'MAINTENANCE';
    justRestored = true;
    show('restore-area', false);
    document.getElementById('restored-title').textContent = waiting ? '点検結果を登録しました' : '復旧完了';
    document.getElementById('restored-body').textContent = waiting
      ? '自転車が次に Wi-Fi に接続すると端末の異常保持が解除され、自動で「正常」に戻ります。'
      : '貸出可能に戻しました。';
    document.getElementById('restored-msg').style.display = 'block';
  } catch (e) {
    err.textContent = e.code === 'functions/permission-denied'
      ? '管理者権限がありません（cloud/scripts/set_admin.js で admin を付与し、ログインし直してください）'
      : `復旧に失敗しました：${e.message || e.code}`;
  } finally {
    btn.disabled = false;
    btn.textContent = '点検完了・復旧する';
  }
};

// 復旧処理（従来の車両）：これまでどおり CycleInfo を直接更新する（管理者のみ・システム管理外の車両のみ）
window.restoreLegacy = async function() {
  const btn = document.getElementById('legacy-restore-btn');
  btn.disabled = true;
  btn.textContent = '更新中...';
  try {
    await updateDoc(doc(db, 'CycleInfo', bikeId), {
      status: 'normal',
      vibration_level: 'none',
      user_report: false,
      last_maintenance: Timestamp.now()
    });
    justRestored = true;
    show('legacy-restore-area', false);
    document.getElementById('restored-title').textContent = '復旧完了';
    document.getElementById('restored-body').textContent = 'ステータスを正常に更新しました';
    document.getElementById('restored-msg').style.display = 'block';
  } catch (e) {
    alert('復旧に失敗しました。管理者権限があるか確認して、もう一度お試しください。');
  } finally {
    btn.disabled = false;
    btn.textContent = '点検完了・復旧する';
  }
};

// ログアウト
window.handleLogout = async function() {
  await logout();
  window.location.href = 'index.html';
};
