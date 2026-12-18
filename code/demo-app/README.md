# デモアプリ（code/demo-app）

要メンテ車両 自動検知システムの、利用者向けのデモアプリ（iPhone）。T44（#45）で作った。設計は資料38 画面設計書（`50_デモアプリ/38_画面設計書.md`）、呼ぶ関数は資料20 7章、読むデータは資料25 3.1・3.2・3.6・3.8。

HELLO CYCLING のアプリの流れを参考にした独自のデモで、運営会社とは関係ない。ロゴ・アプリ名・アイコン・写真は使わない（資料38 1章 No.1）。

- SwiftUI、iOS 17 以降、Xcode 15 以降
- **Firebase の設定（`GoogleService-Info.plist`）がなければ、アプリの中の偽のクラウド（デモデータ）で動く**。あれば Firebase（またはエミュレータ）につなぐ（管理Web の T43 と同じ考え方。ADR-047）
- BLE 版の車両とのやり取り（資料20 5章）は、デモデータでは偽のデバイス、Firebase では CoreBluetooth で行う

## 1. Xcode のプロジェクトを作る

1. Xcode → Create New Project → iOS → App
2. Product Name は自由（例 `DemoApp`）、Interface `SwiftUI`、Language `Swift`、Storage `None`
3. 自動で作られた `<名前>App.swift` と `ContentView.swift` を消す（Move to Trash）
4. リポジトリの `code/demo-app/DemoApp` フォルダを入れる：左の一覧のプロジェクト名を右クリック →「Add Files to "<名前>"…」→ フォルダを選び、次のようにする
   - Action：**Reference files in place**（写しを作らない。こうすると `git pull` だけで直しが Xcode に届く。写しを作ると、リポジトリを新しくしても Xcode の中は古いまま）
   - Groups：Create folders
   - Targets：**アプリのターゲットにチェック**
   - 入れたら TARGETS → Build Phases → **Compile Sources に `.swift` が12個あるか**、**Copy Bundle Resources に `station-ST-01.jpg` などと `return-complete.png` があるか**確かめる。ターゲットに入っていないとビルドは通るが中身が空のアプリになり、iPhone に入れるときに「not a valid bundle」「main executable could not be determined」で止まる
5. TARGETS →
   - General → Minimum Deployments：iOS 17.0
   - Info → + で次の2つを足す（値は日本語の説明文）
     - Privacy - Location When In Use Usage Description：返却するステーションにいるかを確かめるために使います
     - Privacy - Bluetooth Always Usage Description：車両の自動チェックの装置とやり取りするために使います
     - 値を空のままにしない（警告が出て、許可を求めたときにアプリが落ちることがある）
   - Signing & Capabilities → Team に自分の Apple ID
6. ファイルを直したあとは Shift + Cmd + K（クリーン）をしてからビルドする
7. 実機に入れる手順は、実験用アプリ `VibrationLogger` の README と同じ（デベロッパモード、7日で入れ直し）

## 2. デモデータで動かす

- ログイン：`rider@demo`／パスワード `demo`（`norole@demo` は役割がないアカウントとして断られる）
- ステーション（デモ駅前・デモ公園・デモ商店街・デモ大学前と、表示用のデモ図書館）は、**はじめて現在地がわかったときに、その周りに置き直す**。デモ商店街・デモ大学前は T62 で足した（管理Web の解除で戻す先に選べる。ADR-056）。デモ駅前は現在地のすぐそばなので、どこでも返却の位置の確かめが通る
- 借りられる実車は **V-0001** の1台だけ。V-9001〜はダミー（「選択」を押すと「デモ用の表示です」）
- データはアプリを閉じると消える（メモリだけ）

### デモの設定（メニュー → デモの設定。デモデータでも Firebase でも出る）

| 設定 | 何が起きるか |
|---|---|
| 返却の位置の確かめを飛ばす | その場にいなくても、返却予約のステーションに返す（予約がなければ借りたステーション）。屋内で試すときや、車両を別のステーションへ移して見せるとき（ADR-057） |

### デモの操作（メニュー → デモの操作）

| 操作 | 何が起きるか |
|---|---|
| 通信の道 | V-0001 を BLE 版（スマホで中継。偽のデバイス）か Wi-Fi 版（デバイスが直接送る）にする |
| 次の返却で、デバイスが出す判定 | 正常／中度判定（空気がはっきり抜けた疑い）／異常判定（重度パンクの疑い） |
| 次の返却で、結果が届かない | BLE 版：返却のときにつながらない。Wi-Fi 版：送れない。結果はデバイスに残り、次の貸出で届く |
| 待ち時間を短くする | 結果を待つ 30秒→10秒、申告の締め切り 90秒→30秒、延長 120秒→30秒 |
| 「前回の結果が届いていない」印を付ける | 予約すると予約中の通知が出る |
| 点検して解除したことにする | 要メンテになった V-0001 を貸出できるに戻す（管理Web の代わり） |

### T44 の完了の条件の見せ方（異常を検知したときの利用者への通知）

1. 判定を「中度判定」にし、V-0001 を予約 → 解錠 → 返却：**返却完了の画面に返却時の申告**が出る（SA-14・SA-15）。「あった」で要メンテ車両、「なかった」で点検候補のまま。判定を「異常判定」にすると、申告は出ずに要メンテ車両になる（T61、ADR-049）
2. 「結果が届かない」をオンにして返却 → もう一度予約 → 解錠：**貸出前の確認（この車両はパンクしているかもしれません）**が出る（SA-10）
3. 「前回の結果が届いていない」印を付けて予約：**予約中の通知**が出る（SA-06）
4. 予約中のカードの「キャンセル」→「トラブルで利用開始できない」→「タイヤがパンクしている」：点検に回る（資料38 1章 No.8）
5. 「前回の結果が届いていない」印を付け、「結果が届かない」をオンにして予約 → 解錠 → 返却：結果が2回続けて届かなかったので、**返却完了の画面に返却時の申告**が出る。「あった」で要メンテ車両、「なかった」で印のまま（ADR-054）

## 3. Firebase（本物・エミュレータ）につなぐ

クラウドの準備（`code/cloud/README.md` の「新しい Firebase プロジェクトを作って動かす」）が済んでいること。

1. **利用者役のアカウント**：Firebase のコンソール → Authentication でアカウントを作り（仮の名前・`example.com` のメールでよい）、役割を付ける
   ```bash
   cd code/cloud
   node scripts/set_role.js --project <ID> --email <利用者役のメール> --role rider --name "利用者1"
   ```
2. **ステーションの位置をデモの場所に直す**：見本の位置は仮の値（緯度35.0・経度135.0）なので、このままでは地図の遠くに出て、返却の位置の確かめ（100 m 以内）も通らない
   ```bash
   cp seed/mvp.example.json seed/mvp.local.json   # *.local.json は公開しない（.gitignore 済み）
   # mvp.local.json の stations の lat・lng を、デモをする場所の座標に直す（地図アプリで長押しすると出る）。
   # デモ駅前（ST-01）は、デモで返却する場所から 100 m 以内にする
   node scripts/seed.js --project <ID> --file seed/mvp.local.json
   ```
3. **iOS アプリを登録する**：Firebase のコンソール → プロジェクトの設定 → 「アプリを追加」→ iOS。**Apple バンドル ID** は Xcode の TARGETS → General → Bundle Identifier と同じ値にする。`GoogleService-Info.plist` をダウンロードする（コンソールの残りの手順は飛ばしてよい）
4. **`GoogleService-Info.plist` を Xcode に入れる**：**リポジトリの外**（Xcode のプロジェクトのフォルダ。デスクトップなど）に置き、Xcode の左の一覧にドラッグして「Copy items if needed」とターゲットにチェックする（公開リポジトリに置かない。`.gitignore` 済み）
5. **Firebase の部品を足す**：Xcode → File → Add Package Dependencies → `https://github.com/firebase/firebase-ios-sdk` → `FirebaseAuth`・`FirebaseFirestore`・`FirebaseFunctions` を選び、ターゲットに入れる
6. クリーンして実行する。ログインの画面に「デモデータで動いています」が**出なければ** Firebase につながっている。1 のアカウントでログインする（メニューの「接続先」も Firebase になる）

- SDK と `GoogleService-Info.plist` の両方があるときだけ Firebase を使う。どちらかがなければデモデータで動く（`BackendFactory`）
- エミュレータにつなぐときは `FirebaseBackend.swift` の `FirebaseSettings.useEmulator` を `true` にし、`emulatorHost` を Mac の IP にする（実機から `localhost` は届かない）
- 位置はクラウドに送らない（N-E5）。ステーションにいるかはアプリが確かめる
- 料金（`settlement.yen`）は、クラウドが出すまではアプリが資料38 4.15 の式で出す
- **デバイスがまだ付いていない**（ファームは T41）ので、本物のクラウドでは、借りるたびに貸出前の確認（装置とつながりませんでした）が出て、返却はすぐ完了になる。異常判定の流れ（申告など）は、デモデータで見せる

### うまくいかないとき

| 症状 | 原因と直し方 |
|---|---|
| ログインの画面に「デモデータで動いています」が出る | `GoogleService-Info.plist` がターゲットに入っていない／Firebase の部品（5）が足りない |
| 「このアカウントでは使えません」 | アカウントに役割 `rider` が付いていない（1 の `set_role.js` を実行する。2026-12-15 に起きた）。付けたら、アプリでログインし直すだけでよい |
| 「メールアドレスかパスワードが違います」 | 打ち間違い／`GoogleService-Info.plist` の `PROJECT_ID` が、アカウントを作ったプロジェクトと違う |
| 地図にピンが出ない・遠くに出る | 2 の位置の入れ直しがまだ／別のプロジェクトに書き込んだ |
| 「ステーションの近くで返却してください」 | デモ駅前の座標が、返却する場所から 100 m より遠い |
| `node scripts/…` で `Cannot find module` | `code/cloud` で実行していない（`code` で実行すると `code/scripts` を探す）。`firebase-admin/app が見つかりません` は `code/cloud/functions` で `npm install` がまだ |

## 4. BLE 版のデバイスとのやり取り（本物）

- サービスと特性の UUID は【未定】（T35・T41）。`DeviceLink.swift` の `BLEConfig` に仮の値を入れてある。ファームで決まったら差し替える
- 値は解釈も組み直しもせずに運ぶ（資料20 5.3 の2）。印付きの値は「応答ありの書き込み」で送る
- 実機で確かめること（資料04 K-065）：ペアリングの画面を出さずに読み書きできるか、100〜110 バイトの値を書けるか、512 バイトまでの結果を読めるか、アプリを裏に回したときにどこまで動くか

## 5. ファイル

| ファイル | 中身 |
|---|---|
| `DemoApp.swift` | 入口、全画面の切り替え、SA-01 ログイン |
| `AppSession.swift` | 画面の移り変わり、貸出・返却の手順（資料20 10章）、位置情報 |
| `Backend.swift` | クラウドとのつなぎ口（IF-L1・IF-A01〜A11）、画面が読むデータ |
| `DemoBackend.swift` | デモデータ（偽のクラウド）とデモの操作 |
| `FirebaseBackend.swift` | Firebase（SDK があるときだけビルドされる） |
| `DeviceLink.swift` | デバイスとのやり取り（IF-B1〜B5）。本物（CoreBluetooth）と偽のデバイス |
| `Models.swift` | データの形、料金の式、時刻 |
| `Theme.swift` | 見た目（色・ボタン・「DEMO」の印） |
| `Views/HomeView.swift` | SA-02 マップ、SA-07 予約中、SA-05・06・08 ポップアップ |
| `Views/ReserveViews.swift` | SA-03 ステーションの詳細、SA-04 予約の確認、SA-17 車両番号で借りる |
| `Views/RideViews.swift` | SA-09〜SA-15（貸出の準備中・貸出前の確認・利用中・返却・フォーム・精算・申告） |
| `Views/MenuViews.swift` | SA-16 メニュー、デモの操作 |
| `StationPhotos/station-<番号>.jpg` | ステーションのシートの上に出す画像（デモ用の絵）。写真に差し替えるときは同じ名前で置く |
| `../tools/make_station_photos.py` | デモ用の絵を作る（`pip install cairocffi pillow`、`python3 code/demo-app/tools/make_station_photos.py code/demo-app/DemoApp/StationPhotos`） |
| `Illustrations/return-complete.png` | 返却完了の画面（SA-14）の絵。自作（HELLO CYCLING の絵は使わない） |
| `../tools/make_return_illustration.py` | 返却完了の絵を作る（`python3 code/demo-app/tools/make_return_illustration.py code/demo-app/DemoApp/Illustrations/return-complete.png`） |

## 6. まだのこと

- **Mac でビルドしていない**（T44 で書いた環境に Swift がない。文法の確かめだけした）。ビルドで出たエラーを直す
- SA-11〜SA-15（利用中・返却・フォーム・精算・申告）の見た目は推測。HELLO CYCLING の画面を撮ったら合わせる（資料38 1章 No.5）
- 録った走行データの再生を始める操作の場所（資料04 K-014）は未定のため、入れていない
- 自動テストはない（資料18：画面は手で確かめる）
