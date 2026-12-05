# 振動ロガー iPhone アプリ（実験用）

対象: vibration_logger v4.2.0（125 Hz / ±8 g / DLPF 44 Hz）、Xcode 15 以降、iOS 17 以降の実機。
BLE は実機のみ（シミュレータ不可）。

## 1. プロジェクトを作る
1. Xcode → Create New Project → iOS → App。
2. Product Name `VibrationLogger` / Interface `SwiftUI` / Language `Swift` / Storage `None`。
3. 自動生成の `VibrationLoggerApp.swift` と `ContentView.swift` を Move to Trash。
4. この .swift 11個を左のフォルダへドラッグ（Copy items if needed と Add to targets にチェック）。
   README.md / *.txt は入れない。

## 2. 設定（青い VibrationLogger → TARGETS → VibrationLogger）
- General → Minimum Deployments: iOS 17.0
- Info → + で次の2つを追加（値は日本語の説明文）
  - Privacy - Bluetooth Always Usage Description
  - Privacy - Location When In Use Usage Description
  （Info-plist-additions.txt に文面）
- Signing & Capabilities → Automatically manage signing、Team に自分の Apple ID。
  Bundle Identifier が重複したら末尾に数字を足す。

## 3. 実機に入れる
1. iPhone を USB 接続 → 「信頼」。
2. iPhone: 設定 → プライバシーとセキュリティ → デベロッパモード オン（再起動）。
3. Xcode 上部で iPhone を選び、Shift+Cmd+K（Clean）→ ▶。
4. 初回のみ 設定 → 一般 → VPNとデバイス管理 → 自分の Apple ID → 信頼。
5. 無料の Apple ID は 7 日で期限切れ。切れたら ▶ で入れ直す。
6. デベロッパモードを切ると、入れた自作アプリは起動できない。実験が終わるまでオンのまま。

## 4. ロガー（ESP32）側の準備
- 通知が有効にならない（The attribute could not be found）ときは `firmware-ble2902-patch.txt` の2か所を直して書き込む。
- 接続: ESP32 の電源を入れてアプリの走行タブを開くだけ（`ESP32_Vibration` を自動で探す）。
  iPhone の Bluetooth 一覧には出ない（正常）。他のアプリ（nRF Connect 等）は閉じておく。
- 接続後に切れたときは、アプリが2秒おきに最大5回、自動で再接続する。

## 5. 機能
- 条件タブ: タイトル(SESS) / 車両 / 路面 / 空気圧 / 区分 / 距離ほか。
  「日付・路面・区分からタイトルを自動入力」で `1107FLATS` の形を作る。プリセット保存・履歴から呼び出し。
- 走行タブ: START（CLEAR → SET 全項目 → START:RUN_00001）/ STOP、状態・経過・推定サンプル数、
  通過マーカー、GPS（動き出し・停止・距離）、結果と受入基準の照合。
- 履歴タブ: 判定・理由・条件・CSV 共有・「この条件で次を走る」。

## 6. 命名の使い分け
- run_id: 1走行ごとの名前（RUN_00001…、アプリが自動採番、英数字 _ - で20文字以内）。ファイル名になる。
- タイトル(session_id): 同じ実験のまとまりの名前（英数字 _ - . で10文字以内）。meta に入る。
- 日本語の説明は「メモ」へ（ロガーには送らない、端末内のみ）。

## 7. 制約・注意
- 走行中のサンプル数・FIFOあふれ・SD欠落はロガーが送らない。判定は STOP 後の ACCEPT/REJECT と要約で分かる。
  走行中の件数は 125 Hz × 経過秒の推定値。
- マーカー時刻は LOGGING 通知の受信を 0 秒とし、Bluetooth の遅れは補正しない。
- GPS のしきい値（動き出し ≥1.0 m/s、停止 <0.5 m/s）は T_move 確定までの暫定値。
- ラベル整合の目安範囲（N 300–400 / L 200–250 / M 100–150 / S 0–50 kPa）はファームと同じ表。
  「正常 200–400 kPa」へ統合する方針に合わせるには、ファームの LABEL_RANGES を直したうえで、
  アプリの LabelRanges（LoggerProtocol.swift）も同じ値にそろえること。
- ファームの SURF は FLAT / STEP / BLOCK のみ。新区分「荒れた舗装路」を使うにはファームの KEYS も要変更。
- 未コンパイル・未実機テストの部分があるため、エラーが出たら文面を送ること。
