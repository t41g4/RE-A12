// SW-05 点検結果の登録（資料26 4.5、資料30 5.5）
// モード：解除（要メンテ・点検中）／点検候補の点検（貸出できる＋点検候補）
import { startPage, setHtml, $, $$, param, setFlash } from "../app.js";
import { watchVehicle, watchStations } from "../data.js";
import { html, label, maintReasonText, stationText } from "../format.js";
import { inspectMode, canOperate, checkInspection, normalizeMemo, returnStations, defaultReturnStation, stationMap, INSPECTION_RESULTS, NEEDS_REPAIR_RESULTS, MEMO_MAX } from "../rules.js";
import { runCall } from "../call.js";
import { notFound } from "../view.js";

const MODE = {
  resolve: { title: "点検結果を登録（解除）", button: "登録して解除する", fn: "resolveInspection", done: "解除しました。貸出できる状態に戻りました" },
  candidate: { title: "点検結果を登録（点検候補の点検）", button: "登録する", fn: "recordCandidateInspection", done: "点検候補の印を外しました" },
};

startPage({
  page: null,
  async init(ctx) {
    const { be, main, track, stale } = ctx;
    const id = param("vehicle");
    if (!id) { setHtml(main, notFound("車両が見つかりません（車両の番号がありません）")); return; }
    const detailHref = `detail.html?vehicle=${encodeURIComponent(id)}`;

    let v;
    let mode = null;
    let built = false;
    let sending = false;
    let done = false; // 登録できたあとは、見張りの知らせで描き直さない
    let stations = null; // ステーション（null＝まだ読んでいない。ADR-056）
    let stationTouched = false; // 人が選び直したら、見張りの知らせで選び直さない

    function guard(message) {
      setHtml(main, html`<div class="empty"><p>${message}</p><p><a href="${detailHref}">車両の詳細へ</a></p></div>`);
    }

    function build() {
      setHtml(main, html`
        <a class="back" href="${detailHref}">← 車両の詳細へ戻る</a>
        <div id="changed"></div>
        <form class="form card" id="form" novalidate>
          <h1 id="title"></h1>
          <p id="now"></p>
          <fieldset class="radios-wrap" style="border:0;padding:0;margin:0">
            <legend class="f-label">点検結果（1つ選ぶ）</legend>
            <div class="radios">${INSPECTION_RESULTS.map((r) => html`
              <label><input type="radio" name="result" value="${r}"> ${label("inspection", r)}</label>`)}
            </div>
          </fieldset>
          <div class="field-err" id="err-result"></div>
          <div id="repairHint" class="hint" hidden>その場で直せなかったときは、登録せずに車両の詳細で「点検中にする」を選んでください。</div>
          <div id="mountWrap">
            <div class="check"><input type="checkbox" id="mountChecked">
              <label for="mountChecked"><b>センサーの取り付けを確かめた</b>
                <small>解除のときは必須。傾き・緩みを見る。取り付けが原因の誤検知を、閾値の問題として扱わないため</small></label></div>
            <div class="field-err" id="err-mountChecked"></div>
            <label class="f" for="stationId">戻したステーション</label>
            <select id="stationId"></select>
            <small class="muted" id="stationHint"></small>
            <div class="field-err" id="err-stationId"></div>
          </div>
          <label class="f" for="memo">メモ（任意）</label>
          <textarea id="memo" maxlength="${MEMO_MAX + 100}"></textarea>
          <div class="counter" id="counter"></div>
          <div class="field-err" id="err-memo"></div>
          <p class="err field-err" id="err" role="alert"></p>
          <div class="actions">
            <a class="b" href="${detailHref}">やめる</a>
            <button class="b primary" type="submit" id="submit" disabled></button>
          </div>
          <p class="flow" id="flow"></p>
        </form>
      `);
      built = true;
      $("#form").addEventListener("input", update);
      $("#form").addEventListener("change", update);
      $("#form").addEventListener("submit", submit);
    }

    function values() {
      return {
        mode,
        result: $("input[name=result]:checked")?.value ?? null,
        mountChecked: $("#mountChecked").checked,
        stationId: $("#stationId").value,
        memo: $("#memo").value,
      };
    }

    /** 入力が変わるたびに、ボタンを押せるかを決め直す（資料30 5.5 の3） */
    function update() {
      if (!built) return;
      const val = values();
      const errs = checkInspection(val);
      const len = normalizeMemo(val.memo).length;
      $("#counter").textContent = `${len} / ${MEMO_MAX} 文字`;
      $("#err-memo").textContent = errs.memo || "";
      $("#memo").setAttribute("aria-invalid", errs.memo ? "true" : "false");
      $("#repairHint").hidden = !(mode === "candidate" && NEEDS_REPAIR_RESULTS.includes(val.result));
      $("#submit").disabled = sending || !mode || Object.keys(errs).length > 0;
      if (val.result) $("#err-result").textContent = "";
      if (val.mountChecked) $("#err-mountChecked").textContent = "";
      if (val.stationId) $("#err-stationId").textContent = "";
    }

    /**
     * 戻したステーションの選ぶ欄（資料26 4.5、ADR-056）。表示用でないものだけ。
     * 最初は今のステーション（現地で直したときはそのまま押せる）。今のステーションが選べないときは空にして選んでもらう
     */
    function drawStations() {
      if (!built || !v) return;
      const sel = $("#stationId");
      const keep = stationTouched ? sel.value : null;
      const choices = returnStations(stations);
      const map = stationMap(stations);
      const want = keep ?? defaultReturnStation(v, choices);
      setHtml(sel, html`
        <option value="" ${want ? "" : "selected"}>${stations == null ? "読み込んでいます…" : "選んでください"}</option>
        ${choices.map((s) => html`<option value="${s.id}" ${s.id === want ? "selected" : ""}>${stationText(s.id, map)}</option>`)}`);
      sel.value = choices.some((s) => s.id === want) ? want : "";
      $("#stationHint").textContent = `今のステーション：${stationText(v.stationId, map)}。拠点で直してほかのステーションへ戻したときは、戻した先を選んでください。`;
      update();
    }

    function applyMode() {
      const m = MODE[mode];
      const reason = maintReasonText(v);
      $("#title").textContent = `${v.id} の${m ? m.title : "点検結果を登録"}`;
      setHtml($("#now"), html`今の状態：<b>${label("status", v.status)}</b>${reason ? html` ／ 要メンテの理由：${reason}` : ""}${v.marks?.candidate ? html` ／ 印：${label("mark", "candidate")}` : ""}`);
      $("#mountWrap").hidden = mode !== "resolve"; // 点検候補の点検では出さない（IF-W04 にない。車両は動いていないのでステーションも選ばない）
      $("#submit").textContent = m ? m.button : "登録できません";
      $("#flow").textContent = {
        resolve: "登録すると、すぐ貸出できる状態に戻り、車両のステーションが選んだステーションになります。デバイスの記録が消えるのは待ちません。点検候補・前回の結果が届いていないの印も外れます。取り付け異常・デバイスの不調の印は残ります（デバイスの整備で外す）。",
        candidate: "登録すると、点検候補の印が外れます。車両の状態は貸出できるのままです。",
      }[mode] ?? "";
      $("#flow").hidden = !mode;
      drawStations();
    }

    async function submit(e) {
      e.preventDefault();
      if (sending) return;
      const val = values();
      const errs = checkInspection(val);
      for (const f of ["result", "mountChecked", "stationId", "memo"]) $(`#err-${f}`).textContent = errs[f] || "";
      const first = Object.keys(errs)[0];
      if (first) { (first === "result" ? $("input[name=result]") : $(`#${first}`)).focus(); return; }
      const m = MODE[mode];
      const input = { vehicleId: id, result: val.result, memo: normalizeMemo(val.memo) };
      if (mode === "resolve") Object.assign(input, { mountChecked: true, stationId: val.stationId });
      sending = true;
      $("#err").textContent = "";
      const r = await runCall(be, $("#submit"), m.fn, input);
      sending = false;
      if (r.ok) { done = true; setFlash(m.done); location.href = detailHref; return; }
      const er = r.error;
      if (er.action === "field" && er.field && $(`#err-${er.field}`)) $(`#err-${er.field}`).textContent = er.message;
      else $("#err").textContent = er.message;
      if (er.action === "reauth") { ctx.user.role = await be.refreshRole().catch(() => null); if (!canOperate(ctx.user.role)) guard("この操作をする権限がありません"); }
      if (er.action === "login") location.replace(`login.html?next=${encodeURIComponent(`inspect.html?vehicle=${id}`)}`);
      update(); // 入力は消さない（資料30 4.3 の5）
    }

    function onVehicle(doc) {
      if (done) return;
      const before = v ? `${v.status}|${Boolean(v.marks?.candidate)}` : null;
      v = doc;
      if (!canOperate(ctx.user.role)) { guard("この操作をする権限がありません"); built = false; return; }
      if (!v) { setHtml(main, notFound("車両が見つかりません")); built = false; return; }
      mode = inspectMode(v);
      if (!built) {
        if (!mode) { guard(`この車両は今、この操作ができません（今の状態：${label("status", v.status)}）`); return; }
        build();
        $("#stationId").addEventListener("change", () => { stationTouched = true; });
        applyMode();
        return;
      }
      if (before !== `${v.status}|${Boolean(v.marks?.candidate)}`) {
        // 開いている間にほかの人が先に操作したなど（資料30 5.5 の5）。入力は残す
        setHtml($("#changed"), html`<div class="banner warn" role="alert">車両の状態が変わりました（今の状態：${label("status", v.status)}）。${mode ? "内容を確かめてから登録してください。" : html`この操作はできなくなりました。<a href="${detailHref}">車両の詳細へ</a>`}</div>`);
      }
      applyMode();
    }

    track(watchVehicle(be, id, (doc) => { stale.ok(); onVehicle(doc); }, (e) => stale.fail(e)));
    track(watchStations(be, (rows) => { stations = rows; if (!done) drawStations(); }, (e) => stale.fail(e)));
    ctx.onUserChange = () => onVehicle(v);
  },
});
