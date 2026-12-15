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

Firebase コンソールでの操作は、請求先アカウントの権限を持つメンバーが行う。名義やアカウントの情報、プロジェクトの ID はリポジトリ・資料に書かない。2026-12-14 にこの手順で動かした（作業記録 `90_管理/T42_クラウドの実装.md` 7章）。

1. **プロジェクトを作る**：Firebase コンソールで新しいプロジェクトを作る（Google アナリティクスは不要）
2. **請求先をつなぐ**：請求先アカウントを新しいプロジェクトにつなぐ（Blaze プランになる）。あわせて請求先アカウントに**予算の知らせ**を設定する（金額は【仮】月 1,000 円など。資料24 12.1）。予算の知らせは知らせるだけで、料金を止めない
3. **Firestore を作る**
   - エディション：**Standard**（資料25 のインデックス・料金の見込みはこれが前提。Enterprise は1つの項目のインデックスを自動で作らない）
   - データベースの ID：**`(default)`** のまま（コードは名前を指定せずにつなぐ）
   - 場所：**`asia-northeast1`（東京）**（関数と同じ地域。あとから変えられない）
   - ルール：**本番モード**（デプロイで `firestore.rules` に置き換わる。テストモードはデプロイまでだれでも読み書きできる）
4. **Authentication**：メールとパスワードを有効にし、アカウントを作る（整備の担当・利用者役。仮の名前。`example.com` のメールアドレスでもよい）。管理Web 用にウェブアプリを登録し、表示される設定値（`apiKey`・`authDomain`・`projectId`・`appId`）を控える（「<script> タグ」「構成」のどれを選んでも値は同じ）
5. **手元の準備**（Mac の例。Homebrew・Node.js 22・firebase-tools・gcloud を使う）
   ```bash
   brew install node@22 && echo 'export PATH="$(brew --prefix node@22)/bin:$PATH"' >> ~/.zshrc && source ~/.zshrc
   npm i -g firebase-tools
   brew install --cask gcloud-cli
   firebase login
   gcloud auth login
   gcloud auth application-default login                 # スクリプト用（サービスアカウントの鍵は作らない。資料21 9.1）
   gcloud auth application-default set-quota-project <ID> # ないと set_role.js で quota project の誤りになることがある
   cd code/cloud
   cp .firebaserc.example .firebaserc   # 「ここを新しいプロジェクトのIDに書き換える」を ID に置き換える（"" は残す）
   (cd functions && npm install && npm test)
   firebase projects:list               # 新しいプロジェクトに (current) が付いていればよい
   ```
6. **親の鍵を作る**（Secret Manager。画面・クリップボード・ファイルに残さない）。**プロジェクトを作ったときに1回だけ行う。** あとから加わるメンバー・別の PC では行わない
   ```bash
   firebase functions:secrets:set DEVICE_MASTER_KEY        # 初めてのとき：Secret Manager を有効にして秘密を作る（値はいったん適当でよい）
   openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add DEVICE_MASTER_KEY --data-file=- --project <ID>
   # 形を値を出さずに確かめる（「形OK」と出ればよい）
   gcloud secrets versions access latest --secret=DEVICE_MASTER_KEY --project <ID> | grep -Eq '^[0-9a-f]{64}$' && echo 形OK || echo 形NG
   gcloud secrets versions list DEVICE_MASTER_KEY --project <ID>            # 古い版があれば消す
   gcloud secrets versions destroy <古い版の番号> --secret=DEVICE_MASTER_KEY --project <ID>
   ```
   - 1行目で入力を求められたときにクリップボードから貼ると、別の文章が入ることがある（12/14 に起きた）。乱数は2行目のように直接渡す
   - 鍵を作り直すと、登録済みのデバイスの鍵がすべて使えなくなる。デバイスを登録したあとは作り直さない
7. **デプロイ**：`firebase deploy --only functions,firestore`
   - 初回は5〜10分。古い部品（コンテナ）を何日残すかを聞かれたら、既定（1日）でよい（保存の料金を防ぐ）
   - 「初めて第2世代の関数を使う」などで止まったら、数分待ってもう一度
   - `firebase functions:list` で関数が15個、コンソールの「Firestore」→「インデックス」で14個が有効になるまで待つ
8. **初期の書き込みと役割**
   ```bash
   cd code/cloud
   node scripts/seed.js --project <ID> --file seed/mvp.example.json
   node scripts/set_role.js --project <ID> --email <整備の担当のメール> --role staff --name "整備A"
   node scripts/set_role.js --project <ID> --email <利用者役のメール> --role rider --name "利用者1"   # アカウントがないと no user record の誤り
   # デバイスの登録はファーム（T41）ができてから
   gcloud secrets versions access latest --secret=DEVICE_MASTER_KEY --project <ID> \
     | node scripts/provision_device.js --project <ID> --device DEV-0001 --vehicle V-0001 --path wifi
   ```
9. **管理Web をつなぐ**（T43）
   ```bash
   cd code/admin-web
   cp config.example.js config.js     # firebase: { … } に4の4つの値を入れる。項目の終わりの「,」を忘れない
   node --check config.js && echo 文法OK
   python3 -m http.server 8000        # http://localhost:8000/ を開く。止めるときは Ctrl＋C
   ```
   - 帯に「デモデータ」と出たら、`config.js` を読めていない（打ち間違い・保存の場所）。テキストエディットはスマート引用符を切っておく

## Windows のとき

プロジェクトと親の鍵はもうあるので、Windows の PC で行うのは「プロジェクトに入れてもらう」「道具を入れる」「ログイン」「コードの用意」だけ（2026-12-15 に動かした）。**上の手順1〜4・6（プロジェクト・Firestore・Authentication・親の鍵）はやり直さない。** 親の鍵を作り直すと、登録済みのデバイスの鍵がすべて使えなくなる。

以下は **PowerShell** の書き方。コマンドプロンプト（`C:\...>` と出る画面）では、`Copy-Item` の代わりに `copy`、`;` でのつなぎの代わりに `&&` を使うか1行ずつ打つ。

0. **プロジェクトに入れてもらう**：プロジェクトのオーナーが Firebase コンソールの「プロジェクトの設定」→「ユーザーと権限」→「メンバーを追加」で、その人の Google アカウントを「編集者」で追加する
1. **道具を入れる**
   ```powershell
   winget install --id OpenJS.NodeJS.22 -e     # Node.js 22（22 の付かない OpenJS.NodeJS は最新版なので使わない）
   winget install --id Google.CloudSDK -e      # gcloud
   winget install --id Git.Git -e              # git と Git Bash
   ```
   ターミナルを閉じて開き直してから：
   ```powershell
   npm i -g firebase-tools
   node -v; firebase --version; gcloud --version
   ```
   - `npm warn deprecated …` と、npm の新しい版のお知らせは気にしなくてよい（npm は Node.js 22 と一緒に入った版のまま使う）
   - 「このシステムではスクリプトの実行が無効になっているため…」と出たら、`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` を1回実行する
2. **ログイン**（Mac と同じ）
   ```powershell
   firebase login
   gcloud auth login
   gcloud auth application-default login
   gcloud auth application-default set-quota-project <ID>
   ```
3. **コードの用意**
   ```powershell
   git clone https://github.com/t41g4/RE-A12.git
   cd RE-A12\code\cloud
   Copy-Item .firebaserc.example .firebaserc
   notepad .firebaserc                 # 「ここを新しいプロジェクトのIDに書き換える」を ID に置き換えて保存
   cd functions; npm install; npm test; cd ..
   firebase projects:list              # 新しいプロジェクトに (current) が付けばよい
   ```

**Mac と違うところ**

| 場面 | Windows でのやり方 | 理由 |
|---|---|---|
| `\|`（パイプ）で値を渡すコマンド（親の鍵の形の確かめ、`provision_device.js`） | スタートメニューから **Git Bash** を開き、上の手順のコマンドをそのまま使う | `grep`・`tr`・`openssl` は PowerShell にない。PowerShell のパイプは改行や文字コードを足すことがある【推測】 |
| 行の続き（行末の `\`） | PowerShell では行末を `` ` ``（バッククォート）にするか、1行にまとめる | `\` は Mac・Linux・Git Bash の書き方 |
| ファイルを写す | PowerShell は `Copy-Item`、コマンドプロンプトは `copy` | Mac の `cp` にあたる |
| 管理Web を開く | `code\admin-web` で `npx serve -l 8000` → `http://localhost:8000/` | Windows には Python が入っていないことが多い |
| `config.js` を書く | メモ帳で書き、`node --check config.js` で確かめる | メモ帳は引用符を勝手に変えない |
| サーバーを止める | Ctrl＋C | Mac と同じ |

## 今の（v2.2 の）プロジェクトのルールを全部拒否にする（資料04 K-081、ADR-048 の10）

12/14 に行った。今のプロジェクトの請求先は別のアカウントなので、止めずにルールだけを全部拒否にした。

1. 今のプロジェクトに、すべてを拒否するルールを置く
   ```bash
   cd code/cloud/old-project
   firebase deploy --only firestore:rules --project <今のプロジェクトのID>   # Storage を使っていれば firestore:rules,storage
   ```
2. ログインせずに `CycleInfo` が読めなくなったことを確かめる（既存の管理Web `HTML/` を開き、車両が出ないこと。またはコンソールのルールが `allow read, write: if false;` になっていること）
3. 止める・関数を消すかは、請求先の持ち主が決める。止めるときは：Cloud Functions を消す → Google Cloud コンソールの「お支払い」でプロジェクトの請求を無効にする → プロジェクトをシャットダウンする（30日は戻せる）

## エミュレータで動かす

```bash
cd code/cloud
firebase emulators:start --only auth,functions,firestore --project demo-re-a12
# 別の端末で（親の鍵は試験用の値でよい。functions/.secret.local に DEVICE_MASTER_KEY=<64文字> を書く。.gitignore 済み）
FIRESTORE_EMULATOR_HOST=localhost:8080 node scripts/seed.js --project demo-re-a12 --file seed/mvp.example.json
FIREBASE_AUTH_EMULATOR_HOST=localhost:9099 node scripts/set_role.js --project demo-re-a12 --email staff@example.com --role staff --name "整備A"
```

- 見回り（`sweepDeadlines`）はエミュレータでは自動で動かない【推測】。動きは `npm test` の通しのテスト（`W.sweep()`）で確かめている
