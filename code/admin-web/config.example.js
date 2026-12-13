// Firebase の設定の見本（資料30 1章・9章）
// 使うときは、このファイルを config.js という名前で写して値を入れる。
// config.js は公開リポジトリに置かない（.gitignore に入れてある。T43 で決めた）。
// config.js がないときは、デモデータで動く（見出しの帯に「デモデータ」と出る）。
// 本番の公開（Firebase Hosting）では config.js を必ず置く。

window.ADMIN_WEB_CONFIG = {
  // Firebase コンソール > プロジェクトの設定 > マイアプリ（ウェブ）の値
  firebase: {
    apiKey: "YOUR_API_KEY",
    authDomain: "YOUR_PROJECT.firebaseapp.com",
    projectId: "YOUR_PROJECT",
    appId: "YOUR_APP_ID",
  },
  // Cloud Functions の地域（資料29 2章）
  region: "asia-northeast1",

  // エミュレータにつなぐときだけ書く（本番では消す）。
  // projectId を "demo-" で始まる名前（例 "demo-re-a12"）にすると、本物のプロジェクトなしで試せる。
  // emulator: { host: "127.0.0.1", authPort: 9099, firestorePort: 8080, functionsPort: 5001 },
};
