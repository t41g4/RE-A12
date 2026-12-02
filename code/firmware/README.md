# データ取得用ファーム（vibration_logger）

PoC の実験で、自転車の振動を SD カードに記録するためのファーム。ESP32 と MPU6050（GY-521）で動く。判定はせず、生データを記録して、取れたデータが受入基準を満たすかをその場で判定する。

- 仕様：資料12 データセット仕様書 2章（`10_データ・検知/12_データセット仕様書.md`）
- 旧仕様書 第59章と照らし合わせた結果：T14 作業記録（`90_管理/T14_データ取得用ファームの確認.md`）
- コードとデータの置き場所のルール：T09 作業記録、ADR-015

## フォルダ

```text
code/firmware/
├── README.md                    このファイル
├── vibration_logger/
│   └── vibration_logger.ino     ファームのソース（v4.2.0）
└── host_test/                   PC で動かす単体テスト（走行条件と run_id の検査）
    ├── run.sh
    └── test_conditions.cpp
```

## 版

| 版 | タグ | 中身 | config_id |
|---|---|---|---|
| v4.2.0 | `fw-v4.2.0`（main に取り込んだあとに付ける） | PoC の実験で使った版。2026-10-12 の原本（`vibration_logger_v4_2_0.ino`）を、中身を変えずにファイル名だけ変えて置いた | `125.000_7_2_3_1_1_fifo_burst_v4.2.0` |

- 原本の SHA-256：`b1628188f7afb6a29ed1ff5fc7a1678c5b762eeb8f5d44d806e19746dfed66f1`（`shasum -a 256 vibration_logger.ino` で同じになる）
- **PoC の途中ではソースを変えない。** コメントを直すだけでも、書き込んだものと違うファイルになる。直すときは `FIRMWARE_VERSION` を上げ、新しいタグを付ける。版が変わると `config_id` が変わり、それまでのデータと混ぜて評価できない（ADR-016）。

## 書き込み方

1. Arduino IDE でこのフォルダ（`vibration_logger/`）を開く。フォルダ名と `.ino` の名前が同じでないと開けない。
2. ボードに ESP32 の開発ボード（例：ESP32 Dev Module）を選ぶ。ボード定義は Espressif の「esp32」。
   - 【要確認】実験に使ったときのボード定義の版。taiga の Mac には 3.3.12 が入っている（2026-12-02）。ソースは 2.x と 3.x のどちらでも動くように書かれている（タイマーの部分）。
   - 追加のライブラリは要らない（Wire・SPI・SD・BLE はボード定義に入っている）。
3. 書き込む前に、ソースの先頭の2つを確かめる。
   - `SENSOR_ID`：2台目のデバイスに書くときは `SENSOR_02` などに変える（資料04 K-030）。ただし変えると原本と違うファイルになるので、変えたことを記録メモに残す。
   - `EXPERIMENT_PHASE`：**0 のまま**。基板を立てた付け方では、2 にすると全走行が傾きで不合格になる（資料23 3.5、ADR-018）。
4. シリアルモニタ（115200 bps）で、起動時に `[MPU] WHO_AM_I = 0x68`、`[SD] OK`、`[BLE] Ready` が出ることを確かめる。

## 使い方（1走行）

スマホの BLE アプリで、デバイス `ESP32_Vibration` の CMD に文字を書き込み、STATUS の通知を見る。

```text
SET:SESS=1012A        → OK:SESS=1012A
SET:STATE=S           → OK:STATE=S
SET:PRESS=50          → OK:PRESS=50
SET:SURF=FLAT         → OK:SURF=FLAT
SET:AXIS=X            → OK:AXIS=X
START:S_FLAT_001      → CALIB（動かさない）→ LOGGING（走り出してよい）
（走る）
STOP                  → ACCEPT または REJECT:<略号>
```

- 必須：走行（RIDE）は SESS・PRESS・SURF・STATE。静止（`SET:MOTION=STILL`）・押し歩き（`PUSH`）は SESS だけ。
- `ACCEPT` でなければ走り直す。略号の意味は資料12 2.6。
- `START` だけ（run_id なし）は使わない（電源を切ると番号が 1 に戻る）。

## PC 用のテスト

ソースのうち `// @@HOST_TEST_BEGIN`〜`// @@HOST_TEST_END` の区間（Arduino の機能を使わない、走行条件と run_id の検査）を取り出して、PC で確かめる。ソースは書き換えない。

```sh
cd code/firmware/host_test
sh run.sh
# 132 passed, 0 failed
```

- C++ コンパイラ（Mac なら Xcode のコマンドラインツールの `c++`）が要る。
- 取り出したファイルとテストの実行ファイルは `host_test/build/` にでき、Git には入らない（`.gitignore`）。
- FIFO の読み出し・SD への書き込み・BLE は PC では動かせないので、実機で確かめる（T17 実験0）。

## 公開リポジトリに置くときの注意

このリポジトリは公開されている（ADR-001）。秘密の値（Wi-Fi のパスワードなど）・本名・実験データをソースやコメントに書かない（T09 作業記録 4.2）。v4.2.0 には入っていないことを確かめた（2026-12-02）。BLE の UUID は仮の値で、秘密ではない。
