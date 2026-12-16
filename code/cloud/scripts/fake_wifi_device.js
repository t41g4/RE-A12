#!/usr/bin/env node
/**
 * 仮の Wi-Fi 版デバイス（T45b）
 *
 * PC で動き、Wi-Fi 版のデバイスのまねをして、本物のクラウドの deviceSync（資料20 6章）に問い合わせる。
 * 利用開始を受け取ったら利用1回を覚え、返却を受け取ったら、選んでおいた判定に印を付けて送る。
 * ファーム（T41）ができるまで、本物のクラウドで「デバイス → クラウド → デモアプリ・管理Web」の通しを確かめるための道具。
 *
 * 鍵は、provision_device.js が表示した DEVICE_KEY_HEX を環境変数で渡す（リポジトリ・ファイルに残さない。資料21 4.4）：
 *   DEVICE_KEY_HEX=<64文字> node scripts/fake_wifi_device.js --project <ID> --device DEV-0002 [--judge M]
 *
 *   --project <ID>   宛先を https://asia-northeast1-<ID>.cloudfunctions.net/deviceSync にする
 *   --url <URL>      宛先を直接指定する（エミュレータなど。--project より優先）
 *   --device <番号>  provision_device.js で --path wifi で登録したデバイス
 *   --judge <N|W|M|A|U>  返却のときに送る判定（既定 N）。動かしている間にキーで変えられる
 *   --tilt <数>      取り付けの傾きのずれ tdev（既定 1.2）。大きくすると取り付け異常を試せる
 *
 * 動かしている間に打てるコマンド（Enter で送る）：
 *   n / w / m / a / u   次の返却で送る判定を、正常判定／要観察／中度判定／異常判定／判定できなかった にする
 *   off / on            通信を止める・戻す（Wi-Fi 版の「結果を送れない」。結果はデバイスに残り、on で送る）
 *   s                   今の状態を表示する
 *   q                   終わる（送れていない結果があれば知らせる）
 */
"use strict";

const crypto = require("crypto");

const JUDGES = ["N", "W", "M", "A", "U"];
const JUDGE_LABEL = { N: "正常判定", W: "要観察", M: "中度判定", A: "異常判定", U: "判定できなかった" };
const HEX64 = /^[0-9a-f]{64}$/;

const hmacHex = (key, msg) => crypto.createHmac("sha256", key).update(Buffer.from(msg, "utf8")).digest("hex");

/**
 * 仮のデバイス本体。通信（fetch）と時刻を外から渡せるので、テストでは本物の deviceSync の処理につなげる
 * @param {object} o
 * @param {string} o.url            deviceSync の URL
 * @param {string} o.dev            デバイスの番号
 * @param {string} o.keyHex         デバイスの鍵（16進数の64文字）
 * @param {Function} o.fetch        fetch と同じ形
 * @param {string} [o.judge]        返却のときに送る判定
 * @param {number} [o.tilt]         tdev
 * @param {() => number} [o.nowMs]  時刻（seq を作る）
 * @param {(msg:string) => void} [o.log]
 */
function createFakeDevice(o) {
  const keyHex = String(o.keyHex || "").trim().toLowerCase();
  if (!HEX64.test(keyHex)) throw new Error("デバイスの鍵は16進数の64文字にしてください（provision_device.js の DEVICE_KEY_HEX）");
  const key = Buffer.from(keyHex, "hex");
  const token = hmacHex(key, "wifitoken"); // 資料21 4.3（クラウドの crypto.wifiToken と同じ）
  const nowMs = o.nowMs || Date.now;
  const log = o.log || (() => {});
  const st = {
    judge: o.judge || "N",
    tilt: o.tilt ?? 1.2,
    use: "",          // 今記録している利用1回
    pending: [],      // 送れていない結果（古い順）
    online: true,
    lastSeq: 0,
    next: 3,          // 次に問い合わせるまでの秒数（クラウドの答えで変わる）
    lastStatus: null,
  };
  if (!JUDGES.includes(st.judge)) throw new Error(`判定は ${JUDGES.join("・")} のどれかにしてください`);

  /** 結果を作って、送る列に積む（資料20 4.2） */
  function makeResult(useId) {
    // seq は再起動しても重ならないよう、時刻（ミリ秒）から作り、前より大きくする
    st.lastSeq = Math.max(st.lastSeq + 1, nowMs());
    const j = st.judge;
    const v = {
      fmt: 1, dev: o.dev, seq: st.lastSeq, use: useId, j,
      ...(j === "U" ? { why: "nomove" } : {}),
      tdev: st.tilt, trng: 0.8,
      qc: { drop: 0, clip: 0, g: 9.81, stuck: 0, nmove: j === "U" ? 0 : 24, savef: 0 },
      bat: null, cfg: "C-fake", fw: "0.0.0-fake-wifi", lost: 0,
      npos: j === "A" ? 9 : j === "M" ? 4 : j === "W" ? 1 : 0,
      mc: j === "A" ? 5 : j === "M" ? 2 : j === "W" ? 1 : 0,
      lmax: j === "A" ? -3.2 : j === "M" ? -8.5 : -14.8,
      dur: 600,
    };
    const r = JSON.stringify(v);
    const id = `${o.dev}-${v.seq}`;
    st.pending.push({ id, r, s: hmacHex(key, `res|${r}`) }); // 資料21 5章（crypto.resultSig と同じ）
    log(`結果を作った：${id}（${JUDGE_LABEL[j]}、利用1回 ${useId}）`);
  }

  /** 1回問い合わせる（資料20 6.2〜6.4）。返却を受け取ったら、すぐもう1回送る（6.4 の3） */
  async function syncOnce() {
    if (!st.online) return { skipped: true };
    const body = {
      fmt: 1, dev: o.dev, fw: "0.0.0-fake-wifi", cfg: "C-fake", boot: "ok", use: st.use,
      pend: st.pending.length, results: st.pending.slice(0, 2).map(({ r, s }) => ({ r, s })),
    };
    const res = await o.fetch(o.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    st.lastStatus = res.status;
    if (res.status !== 200) {
      log(`問い合わせが断られた：HTTP ${res.status}${res.status === 401 ? "（デバイスの番号・鍵・Wi-Fi 版で登録したかを確かめる）" : ""}`);
      return { status: res.status };
    }
    const a = await res.json();
    if (Array.isArray(a.acked) && a.acked.length) {
      st.pending = st.pending.filter((p) => !a.acked.includes(p.id));
      log(`クラウドが受け取った：${a.acked.join(", ")}`);
    }
    if (Number.isFinite(a.next) && a.next > 0) st.next = a.next;
    const cmd = a.cmd;
    let again = false;
    if (cmd && cmd.t === "start" && cmd.use !== st.use) {
      // 返却を知らないまま次の利用開始が来たら、前の利用1回の結果を先に作る（資料20 6.4 の4）
      if (st.use) makeResult(st.use);
      st.use = cmd.use;
      log(`利用開始を受け取った：${cmd.use}（測り始めたことにする）`);
    } else if (cmd && cmd.t === "return") {
      log(`返却を受け取った：${cmd.use}`);
      makeResult(cmd.use);
      if (st.use === cmd.use) st.use = "";
      again = true;
    }
    if (again) return syncOnce();
    return { status: 200, cmd };
  }

  return {
    syncOnce,
    state: st,
    setJudge(j) {
      if (!JUDGES.includes(j)) throw new Error(`判定は ${JUDGES.join("・")} のどれかにしてください`);
      st.judge = j;
    },
    setOnline(v) { st.online = !!v; },
  };
}

// ---------------------------------------------------------------------------
// コマンドとして動かすとき
// ---------------------------------------------------------------------------
async function main() {
  const { arg, fail } = require("./_admin");
  const dev = arg("device");
  const project = arg("project") || process.env.GCLOUD_PROJECT || null;
  const url = arg("url") || (project ? `https://asia-northeast1-${project}.cloudfunctions.net/deviceSync` : null);
  const judge = (arg("judge") || "N").toUpperCase();
  const tilt = arg("tilt") !== null ? Number(arg("tilt")) : 1.2;
  if (!dev || !url) fail("使い方: DEVICE_KEY_HEX=<64文字> node scripts/fake_wifi_device.js --project <ID> --device DEV-0002 [--judge N|W|M|A|U] [--tilt 1.2] [--url <URL>]");
  if (!process.env.DEVICE_KEY_HEX) fail("環境変数 DEVICE_KEY_HEX がありません（provision_device.js --path wifi が表示した値）");
  if (!Number.isFinite(tilt)) fail("--tilt は数にしてください");
  if (typeof fetch !== "function") fail("Node.js 18 以降で動かしてください（fetch を使う）");

  const ts = () => new Date().toLocaleTimeString("ja-JP", { hour12: false });
  const say = (m) => console.log(`[${ts()}] ${m}`);
  let d;
  try {
    d = createFakeDevice({ url, dev, keyHex: process.env.DEVICE_KEY_HEX, fetch, judge, tilt, log: say });
  } catch (e) { fail(e.message); }

  const show = () => say(`状態：判定 ${JUDGE_LABEL[d.state.judge]}／利用1回 ${d.state.use || "なし"}／送れていない結果 ${d.state.pending.length}件／通信 ${d.state.online ? "あり" : "止めている"}`);
  say(`仮の Wi-Fi 版デバイス ${dev} を始めた。宛先 ${url}`);
  say("コマンド：n w m a u（次の返却の判定）／off on（通信）／s（状態）／q（終わる）");
  show();

  let stop = false;
  const rl = require("readline").createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const c = line.trim().toLowerCase();
    if (!c) return;
    if (["n", "w", "m", "a", "u"].includes(c)) { d.setJudge(c.toUpperCase()); say(`次の返却で送る判定：${JUDGE_LABEL[d.state.judge]}`); }
    else if (c === "off") { d.setOnline(false); say("通信を止めた（結果はデバイスに残る）"); }
    else if (c === "on") { d.setOnline(true); say("通信を戻した"); }
    else if (c === "s") show();
    else if (c === "q") { stop = true; rl.close(); }
    else say(`知らないコマンド：${c}`);
  });
  rl.on("close", () => { stop = true; });

  while (!stop) {
    try { await d.syncOnce(); } catch (e) { say(`問い合わせに失敗した（続ける）：${e.message}`); }
    const waitMs = d.state.next * 1000;
    for (let t = 0; t < waitMs && !stop; t += 200) await new Promise((r) => setTimeout(r, 200));
  }
  if (d.state.pending.length) say(`送れていない結果が ${d.state.pending.length}件あります（このスクリプトを終えると消えます）`);
  say("終わった");
  process.exit(0);
}

module.exports = { createFakeDevice, JUDGES };

if (require.main === module) main();
