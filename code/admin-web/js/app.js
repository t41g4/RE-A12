// 画面に共通の作り：見出しの帯とナビ（資料26 5.8）、ログインと役割の確かめ（資料30 4.1）、
// トースト、読み込めないときの帯（資料30 4.2）、画面を離れるときの見張りの停止
import { getBackend } from "./firebase.js";
import { watchOpenTickets } from "./data.js";
import { html, label, fmtTime } from "./format.js";
import { canEnterWeb } from "./rules.js";

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** SafeHtml（format.js の html``）だけを入れる。エスケープしていない文字を innerHTML に入れない（資料30 4.5） */
export function setHtml(el, safe) {
  el.innerHTML = String(safe);
}

const FLASH_KEY = "re-a12-admin-web-flash";
const LOGIN_MSG_KEY = "re-a12-admin-web-login-msg";

// ---------------------------------------------------------------------------
// トースト（2.6 秒。v2.2 と同じ）と、次の画面へ1回だけ渡す知らせ
// ---------------------------------------------------------------------------

export function toast(msg) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 2600);
}

function storeGet(store, key) { try { return store.getItem(key); } catch { return null; } }
function storeSet(store, key, v) { try { if (v == null) store.removeItem(key); else store.setItem(key, v); } catch { /* 無視 */ } }

/** 次の画面で1回だけ出すトーストと注意（資料30 3章：登録できたら SW-04 へ移り知らせる） */
export function setFlash(message, note) { storeSet(sessionStorage, FLASH_KEY, JSON.stringify({ message, note })); }
export function takeFlash() {
  const s = storeGet(sessionStorage, FLASH_KEY);
  storeSet(sessionStorage, FLASH_KEY, null);
  try { return s ? JSON.parse(s) : null; } catch { return null; }
}
export function setLoginMessage(m) { storeSet(sessionStorage, LOGIN_MSG_KEY, m); }
export function takeLoginMessage() { const m = storeGet(sessionStorage, LOGIN_MSG_KEY); storeSet(sessionStorage, LOGIN_MSG_KEY, null); return m; }

/** 絞り込みの条件などを残す（読めないときは既定に戻す。資料30 3章） */
export function loadState(key, fallback) {
  try { const s = sessionStorage.getItem(key); return s ? { ...fallback, ...JSON.parse(s) } : fallback; } catch { return fallback; }
}
export function saveState(key, v) { storeSet(sessionStorage, key, JSON.stringify(v)); }

// ---------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------

export const PAGES = ["tickets.html", "vehicles.html", "detail.html", "inspect.html", "service.html"];

/** ?next= は、この管理Web の中の画面だけ受け付ける（資料30 3章） */
export function safeNext(next) {
  if (typeof next !== "string") return null;
  const m = next.match(/^([a-z]+\.html)(\?[A-Za-z0-9=&_%.-]*)?$/);
  return m && PAGES.includes(m[1]) ? next : null;
}

export function currentRelativeUrl() {
  const file = location.pathname.split("/").pop() || "tickets.html";
  return file + location.search;
}

export function goLogin(message) {
  if (message) setLoginMessage(message);
  location.replace(`login.html?next=${encodeURIComponent(currentRelativeUrl())}`);
}

export function param(name) {
  return new URLSearchParams(location.search).get(name);
}

// ---------------------------------------------------------------------------
// 見出しの帯（資料26 5.8）
// ---------------------------------------------------------------------------

const NAV = [
  { page: "tickets", href: "tickets.html", text: "対応待ち" },
  { page: "vehicles", href: "vehicles.html", text: "車両一覧" },
];

export function renderHeader(be, user, active) {
  let header = $("header.top");
  if (!header) { header = document.createElement("header"); header.className = "top"; document.body.prepend(header); }
  const demo = be.mode === "demo";
  setHtml(header, html`
    <a class="brand" href="tickets.html">要メンテ車両 管理Web</a>
    <span class="badge ${demo ? "demo" : be.mode === "emulator" ? "emu" : ""}" title="${demo ? "Firebase の設定（config.js）がないため、ブラウザの中のデモデータで動いています" : ""}">${be.modeLabel}</span>
    ${user ? html`<nav class="nav" aria-label="画面の切り替え">${NAV.map((n) => html`
      <a href="${n.href}" class="${n.page === active ? "on" : ""}" ${n.page === active ? html`aria-current="page"` : ""}>${n.text}${n.page === "tickets" ? html` <span class="count" id="navCount"></span>` : ""}</a>`)}
    </nav>` : ""}
    <span class="spacer"></span>
    ${user ? html`<span class="who"><span class="email">${user.email}</span>（${label("role", user.role)}）</span>
      <button class="b" id="logout" type="button">ログアウト</button>` : ""}
  `);
  if (user) $("#logout").addEventListener("click", async () => { await be.signOut(); location.replace("login.html"); });
}

// ---------------------------------------------------------------------------
// 読み込めないときの帯（資料30 4.2）
// ---------------------------------------------------------------------------

export function makeStaleBanner(container) {
  let lastOk = Date.now();
  let el = null;
  return {
    ok() {
      lastOk = Date.now();
      if (el) { el.remove(); el = null; }
    },
    fail(err) {
      console.error("見張りのエラー", err); // ルールで断られた・通信が切れたなど
      if (!el) { el = document.createElement("div"); el.className = "banner warn"; el.setAttribute("role", "alert"); container.prepend(el); }
      el.textContent = `最新の状態を読めていません（最後に読めた時刻：${fmtTime(lastOk)}）`;
    },
  };
}

// ---------------------------------------------------------------------------
// 画面の始め方
// ---------------------------------------------------------------------------

/**
 * ログインと役割を確かめてから、画面の処理（init）を始める。
 * init(ctx) の ctx：{ be, user, main, track(unsubscribe), stale, flash, onUserChange }
 * 役割が変わったときに描き直したい画面は ctx.onUserChange に関数を入れる
 */
export async function startPage({ page, init }) {
  const main = $("main");
  const be = await getBackend();
  const subs = [];
  const track = (u) => { if (typeof u === "function") subs.push(u); return u; };
  window.addEventListener("pagehide", () => subs.splice(0).forEach((u) => { try { u(); } catch { /* 無視 */ } }));

  let started = false;
  const ctx = { be, user: null, main, track, stale: makeStaleBanner(main), flash: null, onUserChange: null };
  be.onAuth(async (user) => {
    if (!user) { if (!started) goLogin(); else goLogin("ログインし直してください"); return; }
    if (!canEnterWeb(user.role)) {
      await be.signOut();
      setLoginMessage("このアカウントでは管理Web を使えません");
      location.replace("login.html");
      return;
    }
    renderHeader(be, user, page);
    if (started) {
      // 身分証が新しくなった（役割が変わったかもしれない）。ボタンの出し分けをやり直す（資料30 4.1）
      Object.assign(ctx.user, user);
      if (ctx.onUserChange) ctx.onUserChange();
      return;
    }
    started = true;
    ctx.user = { ...user };

    const count = makeStaleBanner(main);
    track(watchOpenTickets(be, (rows) => {
      count.ok();
      const el = $("#navCount");
      if (!el) return;
      el.textContent = String(rows.length);
      el.classList.toggle("alert", rows.some((t) => t.kind === "maintenance"));
    }, (e) => count.fail(e)));

    ctx.flash = takeFlash();
    if (ctx.flash) toast(ctx.flash.message);
    main.removeAttribute("aria-busy");
    await init(ctx);
  });
  if (be.mode === "demo") window.demo = be; // コンソールから demo.receiveResult(...) などを使えるように
}
