# 管理Web（code/admin-web）

要メンテ車両 管理Web。T43（#44）で作った。設計は資料26 画面設計書・資料27 権限設計書・資料30 詳細設計書（`40_管理Web/`）、読むデータは資料25 テーブル定義書、呼ぶ関数は資料29 5.10〜5.13。

- 素の HTML と JavaScript（ES モジュール）。ビルドの道具は使わない（資料30 1章。T43 で決めた）
- Firebase の JS SDK は CDN から読む。版は `js/firebase.js` の `FIREBASE_SDK_VERSION`（12.19.0。既存の管理Web と同じ）
- `config.js` がなければ**デモデータ**で動く。あれば Firebase（またはエミュレータ）につなぐ

## 動かし方（デモデータ）

```bash
cd code/admin-web
python3 -m http.server 8000
# ブラウザで http://localhost:8000/ を開く
```

- ES モジュールを使うので、HTML をファイルのまま（`file://`）開くと動かない。上のように簡単なサーバーで開く
- デモでは `config.js` がないので、ブラウザのコンソールに `config.js` の 404 が出る。これは正しい動き
- ログイン画面に、デモのアカウントが出る（パスワードはすべて `demo`）

| アカウント | 役割 | 確かめられること |
|---|---|---|
| `staff@demo`・`staff2@demo` | 整備の担当 | すべての操作 |
| `admin@demo` | 管理者 | 整備の担当と同じ（To-Be） |
| `viewer@demo` | 閲覧者 | 操作のボタンが出ない・登録の画面に入れない（To-Be） |
| `rider@demo`・`norole@demo` | 利用者・役割なし | 管理Web に入れない |

- デモのデータはこのブラウザの `localStorage` にある。タブを2つ開くと、片方の操作がもう片方にすぐ届く（同時に操作したときを試せる）
- 最初に戻すときは、ログイン画面の「デモデータを最初に戻す」
- ステーションは `code/cloud/seed/mvp.example.json` と同じ5か所（ST-03 デモ図書館は表示用）。点検中の `V-9004`（ST-02）で、解除のときに戻したステーションを選べる（T62、ADR-056）。T62 より前に開いたブラウザのデモデータにもステーションは足されるが、車両の位置は古いまま。そろえたいときは「デモデータを最初に戻す」
- ブラウザのコンソールで `demo.receiveResult("V-9006", "A")` と打つと、その車両に「異常判定の結果が届いた」ことにできる（`"M"` なら中度判定。T61）（読み込み直さずに一覧と詳細が変わるかを見る。資料30 W-M3）

## 動かし方（Firebase・エミュレータ）

1. `config.example.js` を `config.js` に写し、値を入れる（`config.js` は `.gitignore` に入れてあり、公開リポジトリに置かない）
2. エミュレータにつなぐときは `emulator` の行を生かす。`projectId` を `demo-` で始まる名前にすると、本物のプロジェクトなしで試せる
3. 役割はカスタムクレーム `role`（`staff`・`viewer`・`admin`）。付け方は `code/cloud/scripts/set_role.js`（T42）

- 関数（`startInspection` など）は T42 で `code/cloud/` に作った。エミュレータで試すときは、`code/cloud` で `firebase emulators:start --only auth,functions,firestore --project demo-re-a12` を動かす（`code/cloud/README.md`）
- 本番の公開（Firebase Hosting）では `config.js` を必ず置く（置かないとデモデータで動いてしまう。見出しの帯に「デモデータ」と出るのでわかる）

## 関数に渡す値（T42 との約束）

資料20 8章・資料29 5.10〜5.13 の入力を、次の名前で渡す（T43 で決めた。資料25 の `inspections` の項目名に合わせた）。

| 関数 | 入力 |
|---|---|
| `startInspection` | `{ vehicleId }` |
| `resolveInspection` | `{ vehicleId, result, mountChecked, memo }`（`mountChecked` は `true` だけ送る） |
| `recordCandidateInspection` | `{ vehicleId, result, memo }` |
| `recordDeviceService` | `{ vehicleId, serviceType, newDeviceId?, memo }`（`newDeviceId` は交換のときだけ） |

- `result` は資料25 4.15 の9つのコード、`serviceType` は `reattach`／`replace`
- `memo` は前後の空白を除いて送る（500文字まで）。空でも送る
- エラーは `HttpsError` の名前と `details.reason`・`details.field`（資料29 4.2）で受け、画面の文に言い換える（`js/call.js`）

## ファイル

```text
login.html  tickets.html  vehicles.html  detail.html  inspect.html  service.html   SW-01〜06
index.html             tickets.html へ移る
config.example.js      Firebase の設定の見本
css/style.css          見せ方（v2.2 の管理画面の色と見せ方をまねた）
js/
  firebase.js          Firebase とのつなぎ・デモとの切り替え
  demo.js              デモデータと、関数のまね（資料29 5.10〜5.13）
  app.js               見出しの帯・ログインの確かめ・トーストなど、画面に共通の作り
  data.js              見張り（Firestore の onSnapshot）
  call.js              関数の呼び出しとエラーの言い換え
  rules.js             ボタンを出す条件・入力チェック・並び
  format.js            コード → 言葉、時刻、エスケープ（html``）
  view.js              バッジなどの部品
  pages/*.js           画面ごとの処理
test/logic.test.js     DOM を使わない部分のテスト
```

- 画面に文字を出すときは、必ず `format.js` の `html`` ` で組み立てる（差し込む値は自動でエスケープされる）。`innerHTML` に文字をそのまま入れない

## テスト

```bash
cd code/admin-web
npm test      # node --test。Node.js 18 以上。入れる部品はない
```

- 決まり（ボタンの出し分け・入力チェック・並び・エラーの言い換え・時刻）と、デモの関数のまねを確かめる
- 画面の確かめは手で行う（資料30 10章の W-M1〜W-M12）。T43 では、デモデータでヘッドレスブラウザを使って W-M1〜W-M11 を確かめた（T43 作業記録）
