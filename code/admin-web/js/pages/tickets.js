// SW-03 対応待ち一覧（資料26 4.3、資料30 5.3）。ログインしたあと最初に出す
import { startPage, setHtml, $, $$, loadState, saveState } from "../app.js";
import { watchOpenTickets, watchVehicles } from "../data.js";
import { html, label, fmtTime, fmtElapsed, LABELS } from "../format.js";
import { sortTickets } from "../rules.js";
import { priorityPill, statusPill } from "../view.js";

const FILTER_KEY = "re-a12-admin-web-tickets-filter";
const KINDS = Object.keys(LABELS.ticketKind);

startPage({
  page: "tickets",
  async init(ctx) {
    const { be, main, track, stale } = ctx;
    let tickets = null;
    let vehicles = {};
    let filter = loadState(FILTER_KEY, { kinds: [] });

    setHtml(main, html`
      <h1 id="title">対応待ち</h1>
      <form class="filters" id="filters">
        <fieldset><legend>種類（選ばなければ全部）</legend>
          ${KINDS.map((k) => html`<label><input type="checkbox" name="kind" value="${k}"> ${label("ticketKind", k)}</label>`)}
        </fieldset>
      </form>
      <div id="list"></div>
    `);
    for (const cb of $$("input[name=kind]")) {
      cb.checked = filter.kinds.includes(cb.value);
      cb.addEventListener("change", () => {
        filter = { kinds: $$("input[name=kind]:checked").map((x) => x.value) };
        saveState(FILTER_KEY, filter);
        draw();
      });
    }

    const href = (t) => `detail.html?vehicle=${encodeURIComponent(t.vehicleId)}&from=tickets`;

    function draw() {
      if (tickets == null) return;
      const all = sortTickets(tickets);
      const count = (p) => all.filter((t) => t.priority === p).length;
      $("#title").textContent = `対応待ち ${all.length}件（高 ${count("high")}・中 ${count("medium")}・低 ${count("low")}）`;
      const rows = filter.kinds.length ? all.filter((t) => filter.kinds.includes(t.kind)) : all;
      const list = $("#list");
      if (!all.length) { setHtml(list, html`<div class="empty">対応待ちの保守チケットはありません</div>`); return; }
      if (!rows.length) {
        setHtml(list, html`<div class="empty">条件に合うチケットはありません <button class="b" type="button" id="clear">条件を外す</button></div>`);
        $("#clear").addEventListener("click", () => { $$("input[name=kind]").forEach((x) => (x.checked = false)); filter = { kinds: [] }; saveState(FILTER_KEY, filter); draw(); });
        return;
      }
      const vstate = (t) => (vehicles[t.vehicleId] ? statusPill(vehicles[t.vehicleId].status) : html`<span class="muted">—</span>`);
      setHtml(list, html`
        <table class="list">
          <thead><tr><th>優先度</th><th>種類</th><th>番号</th><th>車両の状態</th><th>作った時刻（経過）</th><th class="hide-md">理由・メモ</th></tr></thead>
          <tbody>${rows.map((t) => html`
            <tr class="click" data-href="${href(t)}">
              <td>${priorityPill(t.priority)}</td>
              <td>${label("ticketKind", t.kind)}${t.state === "working" ? html` <span class="muted">（${label("ticketState", "working")}）</span>` : ""}</td>
              <td><a class="id" href="${href(t)}">${t.vehicleId}</a></td>
              <td>${vstate(t)}</td>
              <td>${fmtTime(t.createdAt)}（${fmtElapsed(t.createdAt)}）</td>
              <td class="hide-md">${label("reasonCode", t.reasonCode)}</td>
            </tr>`)}
          </tbody>
        </table>
        <div class="cards">${rows.map((t) => html`
          <a class="vcard" href="${href(t)}">
            <div class="row">${priorityPill(t.priority)} <b>${label("ticketKind", t.kind)}</b></div>
            <div class="row"><b>${t.vehicleId}</b> ${vstate(t)}</div>
            <div class="row muted">${fmtTime(t.createdAt)}（${fmtElapsed(t.createdAt)}）・${label("reasonCode", t.reasonCode)}</div>
          </a>`)}
        </div>
      `);
      $$("tr.click", list).forEach((tr) => tr.addEventListener("click", (e) => { if (e.target.closest("a")) return; location.href = tr.dataset.href; }));
    }

    track(watchOpenTickets(be, (rows) => { stale.ok(); tickets = rows; draw(); }, (e) => stale.fail(e)));
    track(watchVehicles(be, (rows) => { vehicles = Object.fromEntries(rows.map((v) => [v.id, v])); draw(); }, (e) => stale.fail(e)));
    const timer = setInterval(draw, 60000); // 経過時間は1分ごとに描き直す
    track(() => clearInterval(timer));
  },
});
