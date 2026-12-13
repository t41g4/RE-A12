// SW-06 デバイスの整備の登録（資料26 4.6、資料30 5.6）
import { startPage, setHtml, $, param, setFlash } from "../app.js";
import { watchVehicle } from "../data.js";
import { html, label, undetectableText, fmtDeg } from "../format.js";
import { canOperate, canServiceDevice, checkDeviceService, normalizeMemo, MEMO_MAX } from "../rules.js";
import { runCall } from "../call.js";
import { notFound } from "../view.js";

startPage({
  page: null,
  async init(ctx) {
    const { be, main, track, stale } = ctx;
    const id = param("vehicle");
    if (!id) { setHtml(main, notFound("車両が見つかりません（車両の番号がありません）")); return; }
    const detailHref = `detail.html?vehicle=${encodeURIComponent(id)}`;

    let v;
    let built = false;
    let sending = false;
    let done = false;

    const guard = (message) => setHtml(main, html`<div class="empty"><p>${message}</p><p><a href="${detailHref}">車両の詳細へ</a></p></div>`);

    function build() {
      setHtml(main, html`
        <a class="back" href="${detailHref}">← 車両の詳細へ戻る</a>
        <div id="changed"></div>
        <form class="form card" id="form" novalidate>
          <h1>${v.id} のデバイスの整備を登録</h1>
          <p id="now"></p>
          <fieldset style="border:0;padding:0;margin:0">
            <legend class="f-label">整備の種類</legend>
            <div class="radios" style="grid-template-columns:repeat(2,minmax(0,1fr));max-width:420px">
              <label><input type="radio" name="serviceType" value="reattach"> ${label("serviceType", "reattach")}</label>
              <label><input type="radio" name="serviceType" value="replace"> ${label("serviceType", "replace")}</label>
            </div>
          </fieldset>
          <div class="field-err" id="err-serviceType"></div>
          <div id="newWrap" hidden>
            <label class="f" for="newDeviceId">新しいデバイスの番号（交換のときは必須）</label>
            <input type="text" id="newDeviceId" autocomplete="off" spellcheck="false" style="max-width:260px" placeholder="例 DEV-0002">
            <div class="field-err" id="err-newDeviceId"></div>
          </div>
          <label class="f" for="memo">メモ（任意）</label>
          <textarea id="memo"></textarea>
          <div class="counter" id="counter"></div>
          <div class="field-err" id="err-memo"></div>
          <p class="hint">取り付け直し・交換をしたら、基準の向きを測って書き込み直してください（MVP は手で行う）。</p>
          <p class="err field-err" id="err" role="alert"></p>
          <div class="actions">
            <a class="b" href="${detailHref}">やめる</a>
            <button class="b primary" type="submit" id="submit" disabled>登録する</button>
          </div>
          <p class="flow">登録すると、取り付け異常・デバイスの不調の印が外れ、その保守チケットを閉じます。貸出のときにやり取りできなかった回数は 0 に戻ります。車両の状態は変わりません。</p>
        </form>
      `);
      built = true;
      $("#form").addEventListener("input", update);
      $("#form").addEventListener("change", update);
      $("#form").addEventListener("submit", submit);
    }

    const values = () => ({
      serviceType: document.querySelector("input[name=serviceType]:checked")?.value ?? null,
      newDeviceId: $("#newDeviceId").value.trim(),
      currentDeviceId: v?.deviceId ?? null,
      memo: $("#memo").value,
    });

    function update(e) {
      if (!built) return;
      const val = values();
      $("#newWrap").hidden = val.serviceType !== "replace"; // 交換のときだけ出す（資料30 5.6 の2）
      const errs = checkDeviceService(val);
      $("#counter").textContent = `${normalizeMemo(val.memo).length} / ${MEMO_MAX} 文字`;
      $("#err-memo").textContent = errs.memo || "";
      // 番号の誤りは、入れ始めてから出す。関数の返事（登録されていない番号など）は、番号を直すまで残す
      if (errs.newDeviceId && val.newDeviceId) $("#err-newDeviceId").textContent = errs.newDeviceId;
      else if (!val.newDeviceId || (e && e.target && e.target.id === "newDeviceId")) $("#err-newDeviceId").textContent = "";
      $("#newDeviceId").setAttribute("aria-invalid", val.newDeviceId && errs.newDeviceId ? "true" : "false");
      if (val.serviceType) $("#err-serviceType").textContent = "";
      $("#submit").disabled = sending || !canServiceDevice(ctx.user.role, v) || Object.keys(errs).length > 0;
    }

    function showNow() {
      const u = undetectableText(v) || "—";
      const lr = v.lastResult;
      setHtml($("#now"), html`印：<b>${u}</b>${v.marks?.mountFault && lr ? html`（傾きのずれ ${fmtDeg(lr.tdev)}・変わり幅 ${fmtDeg(lr.trng)}）` : ""} ／ デバイス：<b>${v.deviceId ?? "—"}</b>${v.path ? html`（${label("path", v.path)}）` : ""} ／ 今の状態：${label("status", v.status)}`);
    }

    async function submit(e) {
      e.preventDefault();
      if (sending) return;
      const val = values();
      const errs = checkDeviceService(val);
      for (const f of ["serviceType", "newDeviceId", "memo"]) $(`#err-${f}`).textContent = errs[f] || "";
      const first = Object.keys(errs)[0];
      if (first) { (first === "serviceType" ? document.querySelector("input[name=serviceType]") : $(`#${first}`)).focus(); return; }
      const input = { vehicleId: id, serviceType: val.serviceType, memo: normalizeMemo(val.memo) };
      if (val.serviceType === "replace") input.newDeviceId = val.newDeviceId;
      sending = true;
      $("#err").textContent = "";
      const r = await runCall(be, $("#submit"), "recordDeviceService", input);
      sending = false;
      if (r.ok) {
        done = true;
        setFlash("デバイスの整備を登録しました", "基準の向きを書き込み直してください（MVP は手で行う）");
        location.href = detailHref;
        return;
      }
      update();
      const er = r.error;
      if (er.action === "field" && er.field && $(`#err-${er.field}`)) { $(`#err-${er.field}`).textContent = er.message; $(`#${er.field}`)?.focus(); }
      else $("#err").textContent = er.message;
      if (er.action === "reauth") { ctx.user.role = await be.refreshRole().catch(() => null); if (!canOperate(ctx.user.role)) guard("この操作をする権限がありません"); }
      if (er.action === "login") location.replace(`login.html?next=${encodeURIComponent(`service.html?vehicle=${id}`)}`);
    }

    function onVehicle(doc) {
      if (done) return;
      const before = v ? JSON.stringify([v.status, v.markList, v.deviceId]) : null;
      v = doc;
      if (!canOperate(ctx.user.role)) { guard("この操作をする権限がありません"); built = false; return; }
      if (!v) { setHtml(main, notFound("車両が見つかりません")); built = false; return; }
      const ok = canServiceDevice(ctx.user.role, v);
      if (!built) {
        if (!ok) { guard(`この車両は今、この操作ができません（今の状態：${label("status", v.status)}、取り付け異常・デバイスの不調の印：${undetectableText(v) ? "あり" : "なし"}）`); return; }
        build();
      } else if (before !== JSON.stringify([v.status, v.markList, v.deviceId])) {
        setHtml($("#changed"), html`<div class="banner warn" role="alert">車両の状態が変わりました。${ok ? "内容を確かめてから登録してください。" : html`この操作はできなくなりました。<a href="${detailHref}">車両の詳細へ</a>`}</div>`);
      }
      showNow();
      update();
    }

    track(watchVehicle(be, id, (doc) => { stale.ok(); onVehicle(doc); }, (e) => stale.fail(e)));
    ctx.onUserChange = () => onVehicle(v);
  },
});
