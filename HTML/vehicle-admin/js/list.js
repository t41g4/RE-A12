import { db } from "./firebase.js";
import { logout, requireAuth } from "./auth.js";
import { collection, onSnapshot } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";
import { statusInfo, VIBRATION, formatTimestamp, esc } from "./status.js";

let allBikes = [];
let currentFilter = 'all';

// 未ログインならログインページへ
requireAuth(() => { window.location.href = 'index.html'; });

// Firestoreからリアルタイム取得（CycleInfo は要メンテ車両自動検知システムが自動で更新する）
onSnapshot(collection(db, 'CycleInfo'), (snapshot) => {
  allBikes = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  allBikes.sort((a, b) => a.id.localeCompare(b.id));
  renderTable(getFilteredBikes());
  updateSummary();
}, (err) => {
  document.getElementById('bike-table').innerHTML = `<tr><td colspan="6" class="loading">読み込めませんでした（${esc(err.code || err.message)}）</td></tr>`;
});

const groupOf = (b) => statusInfo(b.status).group;

// サマリー更新
function updateSummary() {
  const count = (g) => allBikes.filter(b => groupOf(b) === g).length;
  document.getElementById('total-count').textContent = allBikes.length;
  document.getElementById('maintenance-count').textContent = count('maintenance');
  document.getElementById('caution-count').textContent = count('caution');
  document.getElementById('normal-count').textContent = count('normal');
}

// フィルター（maintenance / caution / normal）
function getFilteredBikes() {
  if (currentFilter === 'all') return allBikes;
  return allBikes.filter(b => groupOf(b) === currentFilter);
}

window.filterBikes = function(filter, btn) {
  currentFilter = filter;
  document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderTable(getFilteredBikes());
};

// テーブル描画
function renderTable(data) {
  const tbody = document.getElementById('bike-table');
  tbody.innerHTML = '';

  if (data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="loading">該当する車両がありません</td></tr>';
    return;
  }

  data.forEach(bike => {
    const st = statusInfo(bike.status);
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${esc(bike.id)}</td>
      <td><span class="badge ${st.cls}">${esc(st.label)}</span></td>
      <td>${esc(VIBRATION[bike.vibration_level] || bike.vibration_level || '-')}</td>
      <td>${bike.user_report ? '<span class="badge maintenance">あり</span>' : 'なし'}</td>
      <td>${formatTimestamp(bike.last_synced)}</td>
      <td>${formatTimestamp(bike.last_maintenance)}</td>
    `;
    tr.onclick = () => {
      // 詳細ページへ車両IDを渡す
      sessionStorage.setItem('selectedBikeId', bike.id);
      window.location.href = 'detail.html';
    };
    tbody.appendChild(tr);
  });
}

// ログアウト
window.handleLogout = async function() {
  await logout();
  window.location.href = 'index.html';
};
