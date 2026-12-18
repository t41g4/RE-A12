// SW-02 車両一覧（資料26 4.2、資料30 5.2）
import { startPage, setHtml, $, $$, loadState, saveState } from "../app.js";
import { watchVehicles, watchStations } from "../data.js";
import { html, label, lastResultText, lastInspectionText, stationText, LABELS } from "../format.js";
import { filterVehicles, filterStations, stationMap, isUndetectable } from "../rules.js";
import { statusPill, markPills } from "../view.js";

const FILTER_KEY = "re-a12-admin-web-vehicles-filter";
const DEFAULT = { statuses: [], marks: [], text: "", station: "", sort: "id", desc: false };
const CLEAR = { statuses: [], marks: [], text: "", station: "" };
const STATUSES = Object.keys(LABELS.status);
const MARKS = ["candidate", "not_received", "mount_fault", "device_fault"];

const SORTS = {
  id: (v) => v.id,
  status: (v) => STATUSES.indexOf(v.status),
  station: (v) => v.stationId ?? "",
  lastResult: (v) => v.lastResult?.at ?? 0,
  lastInspection: (v) => v.lastInspection?.at ?? 0,
};

startPage({
  page: "vehicles",
  async init(ctx) {
    const { be, main, track, stale } = ctx;
    let vehicles = null;
    let stations = []; // ADR-056、T62
    let f = { ...DEFAULT, ...loadState(FILTER_KEY, DEFAULT) }; // 前の版で保存した条件に station がなくても動くように

    setHtml(main, html`
      <h1>車両一覧</h1>
      <div class="kpis" id="kpis"></div>
      <form class="filters" id="filters" role="search">
        <fieldset><legend>状態（選ばなければ全部）</legend>
          ${STATUSES.map((s) => html`<label><input type="checkbox" name="status" value="${s}"> ${label("status", s)}</label>`)}
        </fieldset>
        <fieldset><legend>印（どれかが付いている）</legend>
          ${MARKS.map((m) => html`<label><input type="checkbox" name="mark" value="${m}"> ${label("mark", m)}</label>`)}
        </fieldset>
        <div><label class="f-label" for="st" style="margin:0 0 4px">ステーション</label><select id="st" style="width:200px"></select></div>
        <div><label class="f-label" for="q" style="margin:0 0 4px">車両の番号</label><input type="search" id="q" placeholder="一部でもよい" style="width:160px"></div>
        <button class="b" type="button" id="clear">条件を外す</button>
      </form>
      <div id="list"></div>
    `);

    const syncForm = () => {
      $$("input[name=status]").forEach((x) => (x.checked = f.statuses.includes(x.value)));
      $$("input[name=mark]").forEach((x) => (x.checked = f.marks.includes(x.value)));
      if (document.activeElement !== $("#q")) $("#q").value = f.text; // 入力中は触らない
      drawStationFilter();
    };
    /** ステーションの絞り込みの欄（表示用も含めて全部。車両にだけ出てくる番号も足す） */
    function drawStationFilter() {
      const map = stationMap(stations);
      const rows = filterStations(stations, vehicles);
      setHtml($("#st"), html`<option value="">すべて</option>${rows.map((s) => html`<option value="${s.id}">${stationText(s.id, map)}</option>`)}`);
      $("#st").value = rows.some((s) => s.id === f.station) ? f.station : "";
    }
    const setFilter = (patch) => { f = { ...f, ...patch }; saveState(FILTER_KEY, f); syncForm(); draw(); };
    syncForm();
    $("#filters").addEventListener("change", () => setFilter({
      statuses: $$("input[name=status]:checked").map((x) => x.value),
      marks: $$("input[name=mark]:checked").map((x) => x.value),
      station: $("#st").value,
    }));
    $("#q").addEventListener("input", () => setFilter({ text: $("#q").value }));
    $("#filters").addEventListener("submit", (e) => e.preventDefault());
    $("#clear").addEventListener("click", () => setFilter(CLEAR));

    const href = (v) => `detail.html?vehicle=${encodeURIComponent(v.id)}&from=vehicles`;

    function drawKpis() {
      const n = (pred) => vehicles.filter(pred).length;
      const cards = [
        { key: "all", v: vehicles.length, l: "全車両", patch: { statuses: [], marks: [] } },
        ...STATUSES.map((s) => ({ key: `s:${s}`, v: n((x) => x.status === s), l: label("status", s), patch: { statuses: [s], marks: [] }, alert: s === "maintenance_required" })),
        { key: "m:candidate", v: n((x) => x.marks?.candidate), l: label("mark", "candidate"), patch: { statuses: [], marks: ["candidate"] } },
        { key: "m:not_received", v: n((x) => x.marks?.notReceived), l: label("mark", "not_received"), patch: { statuses: [], marks: ["not_received"] } },
        { key: "m:undetectable", v: n(isUndetectable), l: "検知できない状態", patch: { statuses: [], marks: ["mount_fault", "device_fault"] }, alert: true },
      ];
      const same = (p) => JSON.stringify([p.statuses, p.marks]) === JSON.stringify([f.statuses, f.marks]);
      setHtml($("#kpis"), html`${cards.map((c, i) => html`
        <button type="button" class="kpi ${c.alert && c.v ? "alert" : ""} ${same(c.patch) && c.key !== "all" ? "on" : ""}" data-i="${i}" aria-label="${c.l} ${c.v}台。押すとこの条件で絞り込む">
          <div class="v">${c.v}</div><div class="l">${c.l}</div></button>`)}`);
      $$("#kpis .kpi").forEach((b) => b.addEventListener("click", () => setFilter(cards[Number(b.dataset.i)].patch)));
    }

    function draw() {
      if (vehicles == null) return;
      drawKpis();
      const list = $("#list");
      if (!vehicles.length) { setHtml(list, html`<div class="empty">車両はまだありません</div>`); return; }
      const key = SORTS[f.sort] || SORTS.id;
      const map = stationMap(stations);
      const rows = filterVehicles(vehicles, f).sort((a, b) => {
        const x = key(a), y = key(b);
        const c = typeof x === "string" ? x.localeCompare(y) : x - y;
        return (f.desc ? -c : c) || a.id.localeCompare(b.id);
      });
      if (!rows.length) {
        setHtml(list, html`<div class="empty">条件に合う車両はありません <button class="b" type="button" id="clear2">条件を外す</button></div>`);
        $("#clear2").addEventListener("click", () => setFilter(CLEAR));
        return;
      }
      const th = (k, text, cls = "") => html`<th class="${cls}" aria-sort="${f.sort === k ? (f.desc ? "descending" : "ascending") : "none"}">
        <button type="button" class="sort" data-sort="${k}">${text}${f.sort === k ? (f.desc ? " ▼" : " ▲") : ""}</button></th>`;
      setHtml(list, html`
        <table class="list">
          <thead><tr>${th("id", "番号")}${th("status", "状態")}${th("station", "ステーション")}<th>印</th>${th("lastResult", "最後の結果")}${th("lastInspection", "最後の点検", "hide-md")}</tr></thead>
          <tbody>${rows.map((v) => html`
            <tr class="click" data-href="${href(v)}">
              <td><a class="id" href="${href(v)}">${v.id}</a>${v.dummy ? html` <span class="muted" title="表示用のダミー車両">（ダミー）</span>` : ""}</td>
              <td>${statusPill(v.status)}</td>
              <td>${stationText(v.stationId, map)}</td>
              <td>${markPills(v)}</td>
              <td>${lastResultText(v)}</td>
              <td class="hide-md">${lastInspectionText(v)}</td>
            </tr>`)}
          </tbody>
        </table>
        <div class="cards">${rows.map((v) => html`
          <a class="vcard" href="${href(v)}">
            <div class="row"><b>${v.id}</b> ${statusPill(v.status)}</div>
            <div class="row muted">ステーション：${stationText(v.stationId, map)}</div>
            ${v.markList?.length ? html`<div class="row">${markPills(v)}</div>` : ""}
            <div class="row muted">最後の結果：${lastResultText(v)}／最後の点検：${lastInspectionText(v)}</div>
          </a>`)}
        </div>
      `);
      $$("tr.click", list).forEach((tr) => tr.addEventListener("click", (e) => { if (e.target.closest("a")) return; location.href = tr.dataset.href; }));
      $$("button.sort", list).forEach((b) => b.addEventListener("click", () => {
        const k = b.dataset.sort;
        setFilter(k === f.sort ? { desc: !f.desc } : { sort: k, desc: !["id", "status", "station"].includes(k) });
      }));
    }

    track(watchVehicles(be, (rows) => { stale.ok(); vehicles = rows; drawStationFilter(); draw(); }, (e) => stale.fail(e)));
    track(watchStations(be, (rows) => { stations = rows; drawStationFilter(); draw(); }, (e) => stale.fail(e)));
  },
});
