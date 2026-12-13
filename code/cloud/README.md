# クラウド（code/cloud）

要メンテ車両 自動検知システムのクラウド（Firebase：Cloud Functions・Firestore）。T42（#43）で作った。
設計は資料24 基本設計書（クラウド・API）・資料25 テーブル定義書・資料29 詳細設計書（`30_クラウド・API/`）、やり取りの形は資料20、守りは資料21。

- Node.js 22・JavaScript（ビルドなし）。Cloud Functions 第2世代、地域は東京（`asia-northeast1`）
- 判断（Firestore に触れない純粋関数）と読み書きを分けている（資料29 3章）。判断は `functions/src/core/`、読み書きは `functions/src/io/`、関数の入口は `functions/src/handlers/`
- 既存の実装 v2.2 は参照だけ。写したのはテスト用の偽の Firestore とスクリプトの作りだけ（ADR-041、資料29 9章）

## ファイル

```text
firebase.json  firestore.rules  firestore.indexes.json   デプロイの設定・ルール（資料25 6章）・インデックス（資料25 5章）
.firebaserc.example     プロジェクト ID の見本（.firebaserc は公開リポジトリに置かない）
functions/
  index.js              公開する15個の関数（役割の確かめとエラーの形の変換だけ）
  src/core/             判断（期限を当てる settle、状態の移り変わり、チケット、結果の扱い、貸出、申告、整備、同期の cmd、入力の形）
  src/io/               Firestore の読み書き（車両のまとまりを読む、Plan を書く、設定値）
  src/handlers/         関数の中身（rider：利用者の9つ、staff：整備の4つ、deviceSync、sweep）
  src/crypto.js         鍵・印・合言葉（資料21 4・5章）
  test/core/            判断の単体テスト（資料29 8.1）
  test/flow/            偽の Firestore で関数を順に呼ぶテスト（資料29 8.2 の E2〜E10）
  test/emulator/        ルールのテスト（E1。Firestore のエミュレータが要る）
  test/vectors/crypto.json  鍵・印の見本の値（デバイス T41 と共有）
scripts/                役割を付ける・デバイスの登録と失効・初期の書き込み
seed/mvp.example.json   ステーション・車両の見本（架空）
old-project/            今の（v2.2 の）プロジェクトを止める前に置く、全部拒否のルール
```

## テスト

```bash
cd code/cloud/functions
npm install
npm test                 # 判断の単体テスト＋偽の Firestore の通しのテスト（エミュレータ不要）
npm run test:emulator    # ルールのテスト（firebase-tools と Java が要る：npm i -g firebase-tools）
```

## 関数

| 関数 | 呼ぶ人 | 入力 | 資料 |
|---|---|---|---|
| `reserve` | rider | `{ vehicleId }` | 資料29 5.1 |
| `cancelReservation` | rider | `{ reservationId }` | 5.2 |
| `requestRental` | rider | `{ vehicleId, reservationId? }` | 5.3 |
| `relayResults` | rider | `{ scene: "rental", requestId \| scene: "return", useId, results: [{ r, s }], nonce }` | 5.4 |
| `reportDeviceUnreachable` | rider | `{ scene, requestId \| useId }` | 5.5 |
| `confirmRental` | rider | `{ requestId, answer?: "ok"\|"puncture"\|"none", nonce? }` | 5.6 |
| `startReturn` | rider | `{ useId, method: "normal"\|"form", stationId, reason?, nonce? }` | 5.7 |
| `startReportAnswer` | rider | `{ useId }` | 5.8 |
| `answerReport` | rider | `{ useId, answer: "felt"\|"not_felt" }` | 5.9 |
| `startInspection` | staff・admin | `{ vehicleId }` | 5.10 |
| `resolveInspection` | staff・admin | `{ vehicleId, result, mountChecked: true, memo }` | 5.11 |
| `recordCandidateInspection` | staff・admin | `{ vehicleId, result, memo }` | 5.12 |
| `recordDeviceService` | staff・admin | `{ vehicleId, serviceType, newDeviceId?, memo }` | 5.13 |
| `deviceSync` | Wi-Fi 版のデバイス（HTTP の POST） | 資料20 6.2 | 5.14 |
| `sweepDeadlines` | 1分ごと | — | 5.15 |

- 時刻は ISO 8601 の文字列で返す（例 `2026-12-14T01:00:00.000Z`）
- エラーは `HttpsError` の名前と `details.reason`・`details.field`（資料29 4.2）

## 新しい Firebase プロジェクトを作って動かす（資料24 12.1、ADR-046 の5）

Firebase コンソールでの操作は、請求先アカウントの権限を持つメンバーが行う（【要確認】だれが行うか）。名義やアカウントの情報はリポジトリ・資料に書かない。

1. **プロジェクトを作る**：Firebase コンソールで新しいプロジェクトを作る（Google アナリティクスは不要）
2. **請求先をつなぐ**：今のプロジェクトの請求先アカウントを、新しいプロジェクトにつなぐ（Blaze プランになる）。あわせて請求先アカウントに**予算の知らせ**を設定する（金額は【仮】月 1,000 円など。資料24 12.1）
3. **Firestore を作る**：場所は `asia-northeast1`（あとから変えられない）。本番モードで作る（ルールはデプロイで置き換わる）
4. **Authentication**：メールとパスワードを有効にし、アカウントを作る（整備の担当・利用者役。仮の名前）
5. **手元の準備**
   ```bash
   npm i -g firebase-tools
   firebase login
   gcloud auth login && gcloud auth application-default login   # スクリプト用（サービスアカウントの鍵は作らない。資料21 9.1）
   cd code/cloud
   cp .firebaserc.example .firebaserc   # 中の ID を新しいプロジェクトの ID に書き換える
   (cd functions && npm install)
   ```
6. **親の鍵を作る**（Secret Manager。手元のファイルに残さない）
   ```bash
   openssl rand -hex 32 | firebase functions:secrets:set DEVICE_MASTER_KEY --data-file=-   # 「-」で標準入力から読む【要確認：firebase-tools の版】
   ```
7. **デプロイ**：`firebase deploy --only functions,firestore`
8. **初期の書き込みと役割**
   ```bash
   cd code/cloud
   node scripts/seed.js --project <ID> --file seed/mvp.example.json
   node scripts/set_role.js --project <ID> --email <整備の担当のメール> --role staff --name "整備A"
   node scripts/set_role.js --project <ID> --email <利用者役のメール> --role rider --name "利用者1"
   gcloud secrets versions access latest --secret=DEVICE_MASTER_KEY --project <ID> \
     | node scripts/provision_device.js --project <ID> --device DEV-0001 --vehicle V-0001 --path wifi
   ```
9. **管理Web をつなぐ**：`code/admin-web/config.example.js` を `config.js` に写し、新しいプロジェクトの Web 設定を入れる（T43）

## 今の（v2.2 の）プロジェクトを止める（資料04 K-081）

新しいプロジェクトで関数が動いたのを確かめてから行う。

1. 今のプロジェクトに、すべてを拒否するルールを置く
   ```bash
   cd code/cloud/old-project
   firebase deploy --only firestore:rules,storage --project <今のプロジェクトのID>
   ```
2. ログインせずに `CycleInfo` が読めなくなったことを確かめる（既存の管理Web `HTML/` を開き、車両が出ないこと）
3. 今のプロジェクトの Cloud Functions を消し、請求先とのつながりを外す（Google Cloud コンソールの「お支払い」→ プロジェクトの請求を無効にする）。そのあと、プロジェクトをシャットダウンする（30日は戻せる）
4. 終わったら、資料04 K-068・K-081 を閉じる

## エミュレータで動かす

```bash
cd code/cloud
firebase emulators:start --only auth,functions,firestore --project demo-re-a12
# 別の端末で（親の鍵は試験用の値でよい。functions/.secret.local に DEVICE_MASTER_KEY=<64文字> を書く。.gitignore 済み）
FIRESTORE_EMULATOR_HOST=localhost:8080 node scripts/seed.js --project demo-re-a12 --file seed/mvp.example.json
FIREBASE_AUTH_EMULATOR_HOST=localhost:9099 node scripts/set_role.js --project demo-re-a12 --email staff@example.com --role staff --name "整備A"
```

- 見回り（`sweepDeadlines`）はエミュレータでは自動で動かない【推測】。動きは `npm test` の通しのテスト（`W.sweep()`）で確かめている
