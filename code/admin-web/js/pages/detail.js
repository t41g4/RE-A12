// SW-04 車両の詳細（資料26 4.4、資料30 5.4）
import { startPage, setHtml, $, param, toast } from "../app.js";
import { watchVehicle, watchVehicleTickets, watchDevice, watchHistory, watchStations, HISTORY_PAGE } from "../data.js";
import { html, label, fmtTime, fmtDeg, fmtBattery, maintReasonText, stationText } from "../format.js";
import { actionsFor, canOperate, sortTickets, stationMap } from "../rules.js";
import { runCall } from "../call.js";
import { statusPill, markPills, judgePill, ticketLine, notFound } from "../view.js";

startPage({
  page: null,
  async init(ctx) {
    const { be, main, track, stale } = ctx;
    const id = param("vehicle");
    const from = param("from") === "vehicles" ? "vehicles" : "tickets";
    const backHref = from === "vehicles" ? "vehicles.html" : "tickets.html";
    const backText = from === "vehicles" ? "← 車両一覧へ戻る" : "← 対応待ち一覧へ戻る";

    if (!id) { setHtml(main, notFound("車両が見つかりません（車両の番号がありません）")); return; }

    let v;          // 車両（undefined＝まだ読んでいない、null＝ない）
    let tickets = [];
    let dev = null;
    let hist = null;
    let limit = HISTORY_PAGE;
    let stations = {}; // { 番号: 行 }（ADR-056、T62）
    let unDev = null, unHist = null, devId;

    setHtml(main, html`
      <a class="back" href="${backHref}">${backText}</a>
      <div id="body"></div>
      <dialog id="dlg" aria-labelledby="dlg-title">
        <h2 id="dlg-title">点検中にする</h2>
        <p id="dlg-text"></p>
        <p class="field-err" id="dlg-err" role="alert"></p>
        <div class="actions"><button class="b" type="button" id="dlg-no">いいえ</button><button class="b primary" type="button" id="dlg-yes">はい</button></div>
      </dialog>
    `);
    const body = $("#body");
    const dlg = $("#dlg");

    // ---- 点検中にする（確認の小窓。資料30 5.4 の3）----
    $("#dlg-no").addEventListener("click", () => dlg.close());
    $("#dlg-yes").addEventListener("click", async () => {
      $("#dlg-err").textContent = "";
      const r = await runCall(be, $("#dlg-yes"), "startInspection", { vehicleId: id });
      if (r.ok) { dlg.close(); toast("点検中にしました"); return; }
      await handleError(r.error, (m) => ($("#dlg-err").textContent = m));
    });

    async function handleError(e, show) {
      show(e.message);
      if (e.action === "reauth") {
        const role = await be.refreshRole().catch(() => null);
        ctx.user.role = role;
        draw();
      } else if (e.action === "login") {
        location.replace(`login.html?next=${encodeURIComponent(`detail.html?vehicle=${id}`)}`);
      }
      // reload：見張りで最新の状態が届いているので、描き直しは draw() に任せる
    }

    function draw() {
      if (v === undefined) return;
      if (v === null) { setHtml(body, notFound("車両が見つかりません", backHref, backText.replace("← ", ""))); return; }
      const role = ctx.user.role;
      const can = actionsFor(role, v);
      const reason = v.status === "maintenance_required" || v.status === "inspecting" ? maintReasonText(v) : null;
      const latest = hist?.results?.[0] || null; // いちばん新しい結果（自己診断・電池・設定値の版）
      const lr = v.lastResult;

      setHtml(body, html`
        <div class="vhead">
          <h1>${v.id}</h1>${statusPill(v.status)} ${markPills(v, { empty: "" })}
          ${v.dummy ? html`<span class="muted">（表示用のダミー車両）</span>` : ""}
        </div>
        <p class="muted">ステーション：<b>${stationText(v.stationId, stations)}</b>${v.status === "inspecting" ? "（点検中は、拠点へ運ぶ前のステーションのまま出る）" : ""}</p>
        ${reason ? html`<p class="reason"><b>要メンテの理由：</b>${reason}</p>` : ""}
        ${v.pendingAbnormal ? html`<p class="banner info">${v.pendingAbnormal.cause === "report" ? "返却時の申告で「異常を感じた」と答えがありました" : "遅れて届いた異常判定があります"}（貸出前に確かめる。${fmtTime(v.pendingAbnormal.since)}）</p>` : ""}
        ${["reserved", "in_use"].includes(v.status) ? html`<p class="note">${label("status", v.status)}の車両は、利用者がいるため点検の操作はできません。返却を待ってください。</p>` : ""}
        ${canOperate(role) && (can.startInspection || can.inspect || can.serviceDevice) ? html`
        <div class="actions">
          ${can.startInspection && v.status !== "inspecting" ? html`<button class="b warn" type="button" id="start">点検中にする</button>` : ""}
          ${can.inspect ? html`<a class="b primary" href="inspect.html?vehicle=${encodeURIComponent(v.id)}">点検結果を登録する</a>` : ""}
          ${can.serviceDevice ? html`<a class="b" href="service.html?vehicle=${encodeURIComponent(v.id)}">デバイスの整備を登録する</a>` : ""}
        </div>` : ""}

        <div class="cols">
          <div>
            <section class="card">
              <h2>保守チケット（開いているもの）</h2>
              ${tickets.length ? html`<ul class="plain">${sortTickets(tickets).map(ticketLine)}</ul>` : html`<p class="muted">ありません</p>`}
            </section>
            <section class="card">
              <h2>履歴（新しい順）</h2>
              ${hist == null ? html`<p class="muted">読み込んでいます…</p>`
                : hist.items.length ? html`<ol class="history">${hist.items.map(historyItem)}</ol>` : html`<p class="muted">まだありません</p>`}
              ${hist?.hasMore ? html`<div class="actions"><button class="b" type="button" id="more">もっと見る</button></div>` : ""}
            </section>
          </div>
          <section class="card">
            <h2>デバイス</h2>
            <dl class="kv">
              <dt>デバイスの番号</dt><dd>${v.deviceId ?? "—"}</dd>
              <dt>通信の道</dt><dd>${v.path ? label("path", v.path) : "—"}</dd>
              <dt>取り付けの傾き</dt><dd>${lr ? html`基準とのずれ ${fmtDeg(lr.tdev)}・走行中の変わり幅 ${fmtDeg(lr.trng)} <span class="muted">（${fmtTime(lr.at)} の結果）</span>` : "—"}</dd>
              <dt>自己診断</dt><dd>${selfCheck(latest, dev)}</dd>
              <dt>電池の残量</dt><dd>${latest ? fmtBattery(latest.bat) : "—"}</dd>
              <dt>設定値の版</dt><dd>${dev?.cfg ?? latest?.cfg ?? "—"}</dd>
              ${canOperate(role) ? html`<dt>ファームの版</dt><dd>${dev?.fw ?? latest?.fw ?? "—"}</dd>` : ""}
              <dt>最後にやり取り</dt><dd>${fmtTime(v.lastContactAt)} <span class="muted">（最大60秒ほど古い）</span></dd>
              <dt>貸出のときにやり取りできなかった回数</dt><dd>${v.unreachableCount ?? 0} 回 <span class="muted">（2回で整備を頼む）</span></dd>
            </dl>
            ${role === "viewer" ? html`<p class="note">閲覧者には、デバイスの登録情報の一部を出しません。</p>` : ""}
          </section>
        </div>
      `);

      const start = $("#start");
      if (start) start.addEventListener("click", () => {
        $("#dlg-text").textContent = `${v.id} を点検中にします（拠点へ運ぶとき）。予約・貸出は受け付けなくなります。`;
        $("#dlg-err").textContent = "";
        dlg.showModal();
      });
      const more = $("#more");
      if (more) more.addEventListener("click", () => { limit += HISTORY_PAGE; subscribeHistory(); });
    }

    function selfCheck(r, d) {
      const parts = [];
      if (d?.boot) parts.push(`起動時の確認 ${d.boot === "ok" ? "OK" : d.boot}`);
      if (r?.qc) {
        const q = r.qc;
        parts.push(`取りこぼし ${q.drop ?? "—"}・振り切れ ${q.clip ?? "—"}%・重力 ${q.g ?? "—"} m/s²・値が固まった回数 ${q.stuck ?? "—"}・走っている区間 ${q.nmove ?? "—"}・保存の失敗 ${q.savef ?? "—"}`);
      }
      if (r?.j === "U") parts.push(`判定できなかった（${label("why", r.why)}）`);
      return parts.length ? parts.join(" ／ ") : "—";
    }

    function historyItem(h) {
      const d = h.doc;
      let what;
      if (h.kind === "event") {
        const move = d.from !== d.to ? html`：状態 ${label("status", d.from)} → ${label("status", d.to)}` : "";
        const add = (d.marksAdded || []).map((m) => label("mark", m));
        const rem = (d.marksRemoved || []).map((m) => label("mark", m));
        what = html`<b>${label("trigger", d.trigger)}</b>${move}
          ${add.length ? html`<br><span class="muted">印を付けた：${add.join("・")}</span>` : ""}
          ${rem.length ? html`<br><span class="muted">印を外した：${rem.join("・")}</span>` : ""}
          ${d.actor?.kind === "staff" ? html`<br><span class="muted">操作した人：${d.actor.name ?? "名前なし"}</span>` : ""}`;
      } else if (h.kind === "result") {
        what = html`<b>結果</b> ${judgePill(d.j)} <span class="muted">${label("timing", d.timing)}・傾きのずれ ${fmtDeg(d.tdev)}・変わり幅 ${fmtDeg(d.trng)}${d.mount === "fault" ? "・取り付け異常" : ""}</span>`;
      } else if (h.kind === "answer") {
        what = html`<b>${label("answerKind", d.kind)}の${d.kind === "report" ? "回答" : "答え"}</b>
          ${d.answer ? html`「${label("answer", d.answer)}」` : html`<span class="muted">答えを待っている</span>`}
          ${d.kind === "precheck" ? html` <span class="muted">（理由：${label("confirmReason", d.reason)}）</span>` : ""}
          ${d.recordOnly ? html` <span class="muted">（記録だけ）</span>` : ""}`;
      } else {
        const res = d.kind === "device_service"
          ? html`${label("serviceType", d.serviceType)}${d.serviceType === "replace" ? html`（${d.oldDeviceId ?? "—"} → ${d.newDeviceId ?? "—"}）` : ""}`
          : html`点検結果「${label("inspection", d.result)}」${d.falseAlarm ? html` <span class="pill t-medium">誤検知として記録</span>` : ""}${d.stationId ? html`<br><span class="muted">戻したステーション：${stationText(d.stationId, stations)}</span>` : ""}`;
        what = html`<b>${label("inspectionKind", d.kind)}</b>：${res}
          <br><span class="muted">登録した人：${d.by?.name ?? "名前なし"}</span>
          ${d.memo ? html`<div class="memo">${d.memo}</div>` : ""}`;
      }
      return html`<li><span class="when">${fmtTime(h.at)}</span><span class="what">${what}</span></li>`;
    }

    function subscribeHistory() {
      if (unHist) unHist();
      unHist = watchHistory(be, id, limit, (h) => { stale.ok(); hist = h; draw(); }, (e) => stale.fail(e));
    }

    function subscribeDevice() {
      const want = canOperate(ctx.user.role) ? v?.deviceId ?? null : null; // 閲覧者は devices を読まない（資料30 4.2）
      if (want === devId) return;
      devId = want;
      if (unDev) { unDev(); unDev = null; }
      dev = null;
      if (want) unDev = watchDevice(be, want, (d) => { dev = d; draw(); }, (e) => stale.fail(e));
    }

    track(watchVehicle(be, id, (doc) => { stale.ok(); v = doc; subscribeDevice(); draw(); }, (e) => stale.fail(e)));
    track(watchVehicleTickets(be, id, (rows) => { tickets = rows; draw(); }, (e) => stale.fail(e)));
    track(watchStations(be, (rows) => { stations = stationMap(rows); draw(); }, (e) => stale.fail(e)));
    subscribeHistory();
    track(() => { if (unHist) unHist(); if (unDev) unDev(); });
    ctx.onUserChange = () => { subscribeDevice(); draw(); };

    if (ctx.flash?.note) {
      const n = document.createElement("p");
      n.className = "banner info";
      n.textContent = ctx.flash.note;
      main.insertBefore(n, body);
    }
  },
});
