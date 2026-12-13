// スクリプト共通：Admin SDK の読み込みと初期化（v2.2 の scripts/_admin.js を写して直した。資料29 9章）
// - サービスアカウントの鍵ファイル（sa.json）は使わない・作らない（資料21 9.1）。
//   各自の gcloud のログイン（Application Default Credentials）で動かす：
//     gcloud auth application-default login
// - プロジェクトは --project <ID> か、環境変数 GCLOUD_PROJECT で渡す
// - エミュレータに対して動かすときは FIRESTORE_EMULATOR_HOST=localhost:8080 FIREBASE_AUTH_EMULATOR_HOST=localhost:9099 を付ける
// - firebase-admin は code/cloud/functions に npm install したものを使う
"use strict";

const path = require("path");
const { createRequire } = require("module");

const FN_DIR = path.join(__dirname, "..", "functions");
const fnRequire = createRequire(path.join(FN_DIR, "package.json"));

function fail(msg) {
  console.error(`\nエラー: ${msg}\n`);
  process.exit(1);
}

function req(m) {
  try {
    return fnRequire(m);
  } catch (e) {
    if (e && e.code === "MODULE_NOT_FOUND") fail(`${m} が見つかりません。先に code/cloud/functions で npm install を実行してください。`);
    throw e;
  }
}

const arg = (k, d = null) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(`--${k}`);

let app = null;
function initApp() {
  if (app) return app;
  const projectId = arg("project") || process.env.GCLOUD_PROJECT || null;
  if (!projectId) fail("プロジェクトがわかりません。--project <プロジェクトID> を付けてください。");
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) fail(`プロジェクト ID "${projectId}" の形が正しくありません。`);
  process.env.GCLOUD_PROJECT = projectId;
  const { initializeApp } = req("firebase-admin/app");
  app = initializeApp({ projectId });
  const emu = process.env.FIRESTORE_EMULATOR_HOST ? `（エミュレータ ${process.env.FIRESTORE_EMULATOR_HOST}）` : "";
  console.log(`プロジェクト: ${projectId}${emu}`);
  return app;
}

function db() {
  initApp();
  return req("firebase-admin/firestore").getFirestore();
}

function auth() {
  initApp();
  return req("firebase-admin/auth").getAuth();
}

/** 標準入力をすべて読む（親の鍵をファイルに残さず受け取るため） */
async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8").trim();
}

function explain(e) {
  const m = String((e && e.message) || e);
  if (/Could not load the default credentials|invalid_grant/i.test(m)) return `ログインできません。gcloud auth application-default login を実行してください。\n  ${m}`;
  if (/PERMISSION_DENIED|permission/i.test(m)) return `権限がありません。プロジェクト ID と、自分のアカウントの権限を確かめてください。\n  ${m}`;
  if (/NOT_FOUND/i.test(m) && /database/i.test(m)) return "Firestore のデータベースがありません。Firebase コンソールで作ってください（場所は asia-northeast1）。";
  return m;
}

function run(main) {
  main().then(() => process.exit(0)).catch((e) => fail(explain(e)));
}

module.exports = { req, db, auth, arg, flag, fail, run, readStdin, FN_DIR };
