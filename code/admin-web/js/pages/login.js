// SW-01 ログイン（資料26 4.1、資料30 5.1）
import { getBackend } from "../firebase.js";
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from "../demo.js";
import { $, setHtml, renderHeader, safeNext, param, takeLoginMessage } from "../app.js";
import { html, label } from "../format.js";
import { canEnterWeb, checkLogin } from "../rules.js";

const be = await getBackend();
const main = $("main");
renderHeader(be, null, null);

const next = safeNext(param("next")) || "tickets.html";

setHtml(main, html`
  <form class="login" id="form" novalidate>
    <h1>要メンテ車両 管理Web</h1>
    <label class="f" for="email">メールアドレス</label>
    <input id="email" type="email" autocomplete="username" required>
    <div class="field-err" id="err-email"></div>
    <label class="f" for="password">パスワード</label>
    <input id="password" type="password" autocomplete="current-password" required>
    <div class="field-err" id="err-password"></div>
    <div class="actions"><button class="b primary" id="submit" type="submit">ログイン</button></div>
    <p class="err" id="err" role="alert"></p>
    ${be.mode === "demo" ? html`
    <div class="demo-accounts">
      <p><b>デモデータで動いています。</b>次のアカウントで試せます（パスワードはすべて <code>${DEMO_PASSWORD}</code>）。</p>
      <ul>${DEMO_ACCOUNTS.map((a) => html`<li><code>${a.email}</code> … ${a.role ? label("role", a.role) : "役割なし"}</li>`)}</ul>
      <p>データはこのブラウザの中にだけあります。<button class="b" id="reset" type="button">デモデータを最初に戻す</button></p>
    </div>` : ""}
  </form>
`);
main.removeAttribute("aria-busy");

const errEl = $("#err");
const msg = takeLoginMessage();
if (msg) errEl.textContent = msg;

let submitting = false;
be.onAuth(async (user) => {
  if (!user) return;
  if (canEnterWeb(user.role)) { location.replace(next); return; }
  await be.signOut();
  errEl.textContent = "このアカウントでは管理Web を使えません";
});

$("#form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (submitting) return;
  const email = $("#email").value.trim();
  const password = $("#password").value; // パスワードは画面の外（ログ・URL・sessionStorage）に残さない
  const errs = checkLogin({ email, password });
  for (const f of ["email", "password"]) {
    $(`#err-${f}`).textContent = errs[f] || "";
    $(`#${f}`).setAttribute("aria-invalid", errs[f] ? "true" : "false");
  }
  if (Object.keys(errs).length) { $(`#${Object.keys(errs)[0]}`).focus(); return; }

  submitting = true;
  const btn = $("#submit");
  btn.disabled = true; btn.textContent = "ログインしています…";
  errEl.textContent = "";
  try {
    await be.signIn(email, password);
    // 移る先は onAuth で決める（役割を確かめてから）
  } catch (err) {
    errEl.textContent = String(err?.code) === "auth/too-many-requests"
      ? "しばらく時間をおいてから、もう一度お試しください"
      : "メールアドレスかパスワードが違います"; // どちらが違うかは出さない
  } finally {
    submitting = false;
    btn.disabled = false; btn.textContent = "ログイン";
  }
});

const reset = $("#reset");
if (reset) reset.addEventListener("click", () => { be.reset(); errEl.textContent = "デモデータを最初に戻しました"; });
