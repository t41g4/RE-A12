/* =====================================================================
 *  シェアサイクル 要メンテ車両検知システム  振動データロガー
 *  PROJECT_SPEC.md 第4版 準拠版 + 走行条件見直し（第5版で反映予定）
 *
 *  対象  : ESP32 + MPU6050 + microSD
 *  役割  : 第55章 Priority 1「取得系の是正」の実装
 *          第11.2章の受入基準を満たす生データを取得する
 *
 *  ---------------------------------------------------------------
 *  v4.2.0 の変更点（本版）                               2026-10-12
 *  ---------------------------------------------------------------
 *  [H] 実測データの確認（2026-10-11 課題メモ）に基づく修正
 *   H-1 加速度レンジ ±4 g → ±8 g（AFS_SEL = 2）            第10.2.2章
 *       → 既存の全走行で clip_rate が受入基準 0.01% を超過していた。
 *         換算係数とヘッダの表記は AFS_SEL から自動で決まる（食い違い防止）。
 *         config_id が変わるため v4.1.0 以前のデータと混在させない（第44.7章）
 *   H-2 走行条件を SET:キー=値 で受け取り、START で確定       第44.2.2章
 *       → 本体CSVヘッダ・仮メタ・確定メタの3か所へ記録する。
 *         必須項目が欠けていれば START を受け付けない。
 *         START 成功時に受信バッファを消去する（前回値を持ち越さない）
 *   H-3 ラベル整合チェック（警告のみ、記録は止めない）        第6章
 *       → tire_state と pressure_kpa が目安範囲外なら label_check = CHECK
 *   H-4 run_id の重複確認を4フォルダへ拡大                   第43.2.3章
 *       → /data /fifo /event /meta のどれか1つでも既存なら _dupN を付与する。
 *         既存走行のファイルへの追記混在と、メタの上書きを防ぐ。
 *         run_id の文字を英数字・_・- に限定する（フォルダ外への書き込み防止）
 *   H-5 SD 書き込み欠落の検出                                 第11.5章
 *       → write() の戻り値を全件確認し、STOP 後に実ファイルサイズを
 *         期待バイト数と照合する。不一致は accept_sd = FAIL。
 *         File::flush() は戻り値を返さない（ESP32 core の FS.h で void）ため、
 *         flush の失敗はサイズ照合で検出する
 *   H-6 START 時に仮メタ（status = RUNNING）を作成し、STOP で確定する
 *       → 電源断などで STOP まで到達しなかった走行を判別できる
 *   H-7 通過マーカー（押しボタン）と走行時間判定を削除（G-4 / G-5 を撤回）
 *       → ボタンは実機に未実装で、全走行が accept_markers = FAIL だった。
 *         両端カットは解析側で行う（T_move 確定までは固定秒数で切る）。
 *         event ファイルは FIFO_OVERFLOW / I2C_ERROR の記録用に残す
 *   H-8 SD 上の全ファイルの改行コードを LF に統一（println を使わない）
 *   H-9 BLE コマンドの扱いを明確化
 *       → 前後の空白・改行を除去、39 byte 超は ERROR:TOO_LONG、
 *         未知のコマンドは ERROR:BAD_CMD、取りこぼしは ERROR:CMD_DROP
 *
 *  ---------------------------------------------------------------
 *  v4.1.0 までの変更点（要約）
 *  ---------------------------------------------------------------
 *   A-1〜A-3  SD 書き込みを取得タスクから分離、FIFO リセットとの競合排除
 *   B-1〜B-5  第4版への追従（t_us_nominal、config_id、読み戻し値の記録）
 *   C-1〜C-6  キャリブ無効時に値を捏造しない、|g| 警告、n_dropped=unknown
 *   D-1〜D-3  BLE2902、SD 4 MHz フォールバック、snprintf 切り詰め対策
 *   E-1〜E-3  sample_index を取得側で採番、fs_effective の分子、FIFOログ溢れ
 *   F-1〜F-5  STOP 時の FIFO 最終回収、t_end_us の定義、長さゼロ走行の排除
 *   G-1〜G-3  FIFO オーバーフロー検出の二重化、I2C 失敗の計数、BLE 短文化
 *   G-6〜G-7  実験フェーズの切り替え、ファイルが開けなければ測定しない
 *   （G-4 / G-5 は v4.2.0 で削除）
 *
 *  ---------------------------------------------------------------
 *  BLE 特性
 *  ---------------------------------------------------------------
 *      CMD     (Write)        SET:<キー>=<値>   走行条件を1項目ずつ送る（待機中のみ）
 *                             CLEAR             送信済みの走行条件を全消去
 *                             START[:<run_id>]  条件を確定して測定開始
 *                                               run_id 省略時は RUN_00001 から自動採番
 *                             STOP              測定終了・メタデータ確定
 *      STATUS  (Read/Notify)  20 byte 以内の短文（下記）
 *      DETAIL  (Read)         記録中は "RUNNING <run_id>"、終了後は走行要約（長文）
 *
 *  STATUS
 *      IDLE / CALIB / CALIB:DUP（run_id を _dupN に付け替えた）
 *      LOGGING / LOGGING:CALIB_NG / LOGGING:G_WARN / LOGGING:LABEL_CHK
 *      ACCEPT / REJECT:<略号>
 *      OK:<キー>=<値> / OK:CLEARED / BUSY
 *      ERROR:BAD_CMD / ERROR:BAD_KEY / ERROR:BAD_VAL / ERROR:NEED_<キー>
 *      ERROR:BAD_RUNID / ERROR:RUNID_FULL / ERROR:TOO_LONG / ERROR:CMD_DROP
 *      ERROR:SD_OPEN / ERROR:SD_META
 *
 *  REJECT の略号
 *      OVF=fifo_overflow  I2C=i2c_error  DROP=sample_dropped
 *      FS=fs_out_of_range READ=read_interval_exceeded CLIP=clip_rate_exceeded
 *      ROWS=rows_mismatch FLOG=fifolog_dropped SD=sd_write_failed
 *      TILT=tilt_out_of_range
 *
 *  ---------------------------------------------------------------
 *  走行条件のキー（H-2）     通信キー → メタ・ヘッダでの名前（第44.2.2章）
 *  ---------------------------------------------------------------
 *      MOTION  motion_state        STILL / PUSH / RIDE（省略時 RIDE）
 *      ORDER   run_order           整数 1〜999
 *      SESS    session_id          英数字と _ - .（10文字以内、以下同じ）
 *      SORD    session_order       整数 1〜99
 *      VEH     vehicle_id          英数字と _ - .
 *      RIDER   rider_id            英数字と _ - .
 *      TIRE    tire_id             英数字と _ - .
 *      TRUN    tire_run_count      整数 0〜999
 *      TCOND   tire_condition      OK / WORN / DMG
 *      STATE   tire_state          N / L / M / S
 *      PRESS   pressure_kpa        整数 0〜700（走行直前の実測値）
 *      SURF    surface_type        FLAT / STEP / BLOCK
 *      POS     sensor_position     SADDLE / FRAME
 *      MOUNT   mount_reference_id  英数字と _ - .
 *      AXIS    axis                X / Y / Z（鉛直に最も近い向きのセンサー軸）
 *      DIST    distance_m          0〜999（小数1桁まで）
 *      WEIGHT  rider_weight_kg     20〜200（小数1桁まで）
 *      TEMP    temperature         -20〜50（小数1桁まで）
 *      WX      weather             SUNNY / CLOUDY / RAIN
 *      NOTE    notes               英数字と _ - .（例: WET, STOPPED）
 *
 *      必須   RIDE（省略時）  : SESS, PRESS, SURF, STATE
 *             STILL / PUSH    : SESS のみ
 *      キーと選択肢の英字は大文字・小文字を区別しない（記録は大文字）
 *
 *  ---------------------------------------------------------------
 *  走行手順
 *  ---------------------------------------------------------------
 *      1. 待機中に SET で走行条件を送る（応答 OK:<キー>=<値> で値を確認）
 *      2. 静止した状態で START:<run_id> を送る
 *         必須項目が欠けていれば ERROR:NEED_<キー> が返り、開始しない
 *      3. STATUS が "LOGGING" で始まるまで車体を動かさない（静止1秒）
 *      4. 走行する（発進・停止の区間は解析側で切り落とす）
 *      5. 停止して STOP を送る
 *      6. STATUS が ACCEPT でなければ再走行する
 *
 *  ---------------------------------------------------------------
 *  出力ファイル                                         第43.2.1章
 *  ---------------------------------------------------------------
 *      /data/<run_id>.csv         生データ            第44.1章
 *      /fifo/<run_id>_fifo.csv    FIFO読み出しログ    第44.1章
 *      /event/<run_id>_event.csv  イベントログ        FIFO_OVERFLOW / I2C_ERROR
 *      /meta/<run_id>_meta.csv    走行メタデータ      第44.2章
 *                                 START 時に status=RUNNING、STOP で FINISHED
 *      改行コードはすべて LF（H-8）
 *
 *  Arduino IDE では、スケッチのフォルダ名を .ino のファイル名と一致させること。
 * ===================================================================== */

#include <Wire.h>
#include <SPI.h>
#include <SD.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <stdarg.h>
#include "esp_timer.h"

#if __has_include(<BLE2902.h>)
  #include <BLE2902.h>          // D-1: CCCD（通知のオン/オフ設定）に必要
  #define HAVE_BLE2902 1
#endif

/* =====================================================================
 *  バージョンと識別                                    第59.7章
 *  実験2の実施中にこれを変更してはならない。
 *  変更した場合、それ以前のデータは config_id が異なるものとして
 *  扱われ、混在が禁止される（第44.7.2章）。
 * ===================================================================== */

#define FIRMWARE_VERSION  "v4.2.0"
#define SENSOR_ID         "SENSOR_01"     // 個体を入れ替えたら必ず変更する

/* =====================================================================
 *  実験フェーズ（G-6）
 *    0 : 実験0（取得系の検証）   tilt を受入基準に含めない
 *    1 : 実験1（T_move の決定）  同上（静止・押し歩きの記録）
 *    2 : 実験2（本実験）         tilt を受入基準に含める（第12.5.2章）
 *  値はヘッダとメタデータに記録される。
 * ===================================================================== */

#define EXPERIMENT_PHASE   0

#if EXPERIMENT_PHASE >= 2
  #define TILT_IS_ACCEPTANCE  1
#else
  #define TILT_IS_ACCEPTANCE  0
#endif

/* =====================================================================
 *  設定値（すべて仕様書の章番号と対応）
 * ===================================================================== */

// --- ピン ---
#define LED_PIN        2
#define SD_CS          5
#define I2C_SDA        21
#define I2C_SCL        22

// --- センサ設定（第10章） ---------------------------------------------
// fs = 1000 Hz / (1 + SMPLRT_DIV)。DLPF有効時のゲート出力レートが 1 kHz。
//   SMPLRT_DIV = 7  ->  125.000 Hz  N=125, Δf=1.000 Hz  ← 採用（第10.1章）
#define SMPLRT_DIV_VAL   7
#define FS_NOMINAL_HZ    125.0f

#define AFS_SEL          2        // ±8 g          第10.2.2章（H-1）
#define DLPF_CFG         3        // 44 Hz         第10.3章
#define CLKSEL           1        // Gyro X PLL    第10.5章
#define FS_SEL           1        // ±500 dps      ジャイロ（姿勢推定用）
#define INT_ENABLE_VAL   0x10     // FIFO_OFLOW_EN G-1

#define I2C_CLOCK_HZ     400000UL // 第10.7章

// --- 換算係数（H-1：AFS_SEL から自動で決める） ------------------------
// ±8 g でも飽和する場合は AFS_SEL = 3（±16 g）へ。この1行の変更で足りる。
#if   AFS_SEL == 0
  #define ACCEL_LSB_PER_G  16384.0f
  #define AFS_RANGE_STR    "+-2g"
#elif AFS_SEL == 1
  #define ACCEL_LSB_PER_G  8192.0f
  #define AFS_RANGE_STR    "+-4g"
#elif AFS_SEL == 2
  #define ACCEL_LSB_PER_G  4096.0f
  #define AFS_RANGE_STR    "+-8g"
#elif AFS_SEL == 3
  #define ACCEL_LSB_PER_G  2048.0f
  #define AFS_RANGE_STR    "+-16g"
#else
  #error "AFS_SEL は 0〜3 のいずれか"
#endif

#define GRAVITY          9.80665f
#define GYRO_LSB_PER_DPS 65.5f    // ±500 dps
#define DEG2RAD          0.0174532925f

// --- 飽和判定（第10.2.3章 clip_rate、生LSB判定） ----------------------
#define CLIP_THRESHOLD   32700

// --- FIFO（第11.2.1章） ------------------------------------------------
// FIFO 1024 byte / 12 byte = 85 サンプル = 680 ms 相当（125 Hz時）
// 受入基準は「容量の50%（= 340 ms）以内」。100 ms は 3.4 倍の余裕。
#define FIFO_SIZE_BYTES        1024      // G-1: この値に達したら溢れとみなす
#define FIFO_READ_PERIOD_MS    100UL
#define FIFO_READ_PERIOD_US    (FIFO_READ_PERIOD_MS * 1000UL)
#define FIFO_CAPACITY_SAMPLES  85
#define READ_INTERVAL_LIMIT_MS 340       // 容量50%相当（受入基準）

// --- 静止キャリブレーション（第12.2.1章） ------------------------------
#define CALIB_DURATION_MS  1000          // 静止1秒間の3軸平均
#define CALIB_MIN_SAMPLES  32            // これ未満は無効（値を捏造しない）
#define CALIB_G_TOL        0.05f         // |g_vec| の許容偏差 ±5%
#define TILT_LIMIT_DEG     15.0f         // 第12.1章

// --- バッファ ---------------------------------------------------------
#define SAMPLE_QUEUE_LEN   2048          // 125 Hz で約16秒分の余裕（第59.1.1章）
// E-3: 10件/秒なので 256 で 25.6 秒分。qSamples(16.4秒分)より先に溢れないこと。
#define FIFOLOG_QUEUE_LEN  256
#define EVENT_QUEUE_LEN    32            // 異常イベント（稀）
#define CMD_QUEUE_LEN      16            // H-9: SET を連続で送っても溢れない深さ
#define WRITE_BUF_SIZE     4096          // SDへの一括書き込み単位
#define WRITE_FLUSH_BYTES  3000          // これを超えたら書き出す
#define FIFO_BUF_SIZE      1024
#define FIFO_FLUSH_BYTES   700
#define EVENT_BUF_SIZE     1024
#define EVENT_FLUSH_BYTES  700
#define HDR_BUF_SIZE       3072          // 本体CSVのヘッダ（走行条件を含む）
#define META_BUF_SIZE      6144          // メタデータ全体を組み立ててから1回で書く

// --- BLE --------------------------------------------------------------
#define STATUS_MAX_LEN     20            // notify の実効長（MTU 23 − 3）
#define CMD_TEXT_LEN       40            // 受け付けるコマンドは 39 byte まで
#define CMD_TOO_LONG       "\x01TOO_LONG" // 長すぎたコマンドの目印（利用者は送れない）

// --- MPU6050 レジスタ -------------------------------------------------
#define MPU_ADDR            0x68
#define REG_SMPLRT_DIV      0x19
#define REG_CONFIG          0x1A
#define REG_GYRO_CONFIG     0x1B
#define REG_ACCEL_CONFIG    0x1C
#define REG_FIFO_EN         0x23
#define REG_INT_ENABLE      0x38
#define REG_INT_STATUS      0x3A
#define REG_SIGNAL_PATH_RST 0x68
#define REG_USER_CTRL       0x6A
#define REG_PWR_MGMT_1      0x6B
#define REG_FIFO_COUNT_H    0x72
#define REG_FIFO_R_W        0x74
#define REG_WHO_AM_I        0x75

#define INT_STATUS_FIFO_OFLOW 0x10

// --- BLE UUID ---------------------------------------------------------
#define SERVICE_UUID        "12345678-1234-1234-1234-123456789abc"
#define CHAR_CMD_UUID       "abcdefab-1234-5678-1234-abcdefabcdef"
#define CHAR_STATUS_UUID    "abcdefab-1234-5678-1234-abcdefabcd00"
#define CHAR_DETAIL_UUID    "abcdefab-1234-5678-1234-abcdefabcd01"   // G-3

/* =====================================================================
 *  型定義
 *  Arduino IDE は関数の試作宣言を「最初の関数定義の直前」に自動挿入する。
 *  そのため、関数の引数に使う型はすべて最初の関数定義より前に置く。
 * ===================================================================== */

// @@HOST_TEST_BEGIN（この区間は Arduino API を使わない。PC 上で単体テストする）

// --- 走行条件（H-2） ---------------------------------------------------
#define COND_MAX_LEN   10                // 値の最大文字数（SET:MOUNT=xxxxxxxxxx が 20 byte）
#define COND_VAL_LEN   (COND_MAX_LEN + 1)
#define RUNID_MAX_LEN  20                // _dupNN を付けても gRunId[32] に収まる

// メタへの出力順。MOTION 以外は仕様書 第44.2.2章の並び順と一致させている。
enum KeyId : uint8_t {
  K_MOTION = 0,
  K_ORDER, K_SESS, K_SORD, K_VEH, K_RIDER, K_TIRE, K_TRUN, K_TCOND,
  K_STATE, K_PRESS, K_SURF, K_POS, K_MOUNT, K_AXIS, K_DIST, K_WEIGHT,
  K_TEMP, K_WX, K_NOTE,
  K_COUNT
};

enum ValType : uint8_t {
  VT_TOKEN,      // 英数字と _ - .
  VT_INT,        // 0 以上の整数
  VT_DEC1,       // 小数1桁までの数値（下限が負なら負号を許す）
  VT_ENUM        // 選択肢のいずれか（"A|B|C"）
};

struct KeyDef {
  const char *key;       // 通信キー（大文字、6文字以内）
  const char *meta;      // メタ・ヘッダでの名前（第44.2.2章）
  ValType     type;
  const char *choices;   // VT_ENUM の選択肢
  int16_t     lo, hi;    // VT_INT / VT_DEC1 の範囲（両端を含む）
};

static const KeyDef KEYS[] = {
  /* K_MOTION */ { "MOTION", "motion_state",       VT_ENUM,  "STILL|PUSH|RIDE",    0,   0 },
  /* K_ORDER  */ { "ORDER",  "run_order",          VT_INT,   nullptr,              1, 999 },
  /* K_SESS   */ { "SESS",   "session_id",         VT_TOKEN, nullptr,              0,   0 },
  /* K_SORD   */ { "SORD",   "session_order",      VT_INT,   nullptr,              1,  99 },
  /* K_VEH    */ { "VEH",    "vehicle_id",         VT_TOKEN, nullptr,              0,   0 },
  /* K_RIDER  */ { "RIDER",  "rider_id",           VT_TOKEN, nullptr,              0,   0 },
  /* K_TIRE   */ { "TIRE",   "tire_id",            VT_TOKEN, nullptr,              0,   0 },
  /* K_TRUN   */ { "TRUN",   "tire_run_count",     VT_INT,   nullptr,              0, 999 },
  /* K_TCOND  */ { "TCOND",  "tire_condition",     VT_ENUM,  "OK|WORN|DMG",        0,   0 },
  /* K_STATE  */ { "STATE",  "tire_state",         VT_ENUM,  "N|L|M|S",            0,   0 },
  /* K_PRESS  */ { "PRESS",  "pressure_kpa",       VT_INT,   nullptr,              0, 700 },
  /* K_SURF   */ { "SURF",   "surface_type",       VT_ENUM,  "FLAT|STEP|BLOCK",    0,   0 },
  /* K_POS    */ { "POS",    "sensor_position",    VT_ENUM,  "SADDLE|FRAME",       0,   0 },
  /* K_MOUNT  */ { "MOUNT",  "mount_reference_id", VT_TOKEN, nullptr,              0,   0 },
  /* K_AXIS   */ { "AXIS",   "axis",               VT_ENUM,  "X|Y|Z",              0,   0 },
  /* K_DIST   */ { "DIST",   "distance_m",         VT_DEC1,  nullptr,              0, 999 },
  /* K_WEIGHT */ { "WEIGHT", "rider_weight_kg",    VT_DEC1,  nullptr,             20, 200 },
  /* K_TEMP   */ { "TEMP",   "temperature",        VT_DEC1,  nullptr,            -20,  50 },
  /* K_WX     */ { "WX",     "weather",            VT_ENUM,  "SUNNY|CLOUDY|RAIN",  0,   0 },
  /* K_NOTE   */ { "NOTE",   "notes",              VT_TOKEN, nullptr,              0,   0 },
};
static_assert(sizeof(KEYS) / sizeof(KEYS[0]) == K_COUNT, "KEYS と KeyId の数が一致しない");

struct CondSet {
  char val[K_COUNT][COND_VAL_LEN];       // 正規化済みの値
  bool has[K_COUNT];                     // 受信済みか
};

enum SetResult : uint8_t { SET_OK = 0, SET_BAD_KEY, SET_BAD_VAL };

// --- ラベル整合チェック（H-3、第6章の目安範囲） ------------------------
// 軽度・中度の範囲は暫定値（第58章 No.9・10）。外れても警告のみ。
enum LabelCheck : uint8_t { LABEL_NA = 0, LABEL_OK, LABEL_CHECK };

struct LabelRange { char state; int16_t lo, hi; };
static const LabelRange LABEL_RANGES[] = {
  { 'N', 300, 400 },     // 正常
  { 'L', 200, 250 },     // 軽度
  { 'M', 100, 150 },     // 中度
  { 'S',   0,  50 },     // 重度
};

// @@HOST_TEST_END

// --- 取得・書き込み ----------------------------------------------------

// 生LSB値のまま渡す（float変換は書き込みタスク側で行う）
// E-1: idx は「取得タスクが受け取った時点」で確定させる。
struct RawSample {
  uint32_t idx;              // 取得時点で確定する通し番号（欠損時も飛ばさない）
  int16_t ax, ay, az;
  int16_t gx, gy, gz;
};

// A-1: FIFO読み出しログも取得タスクからは書かず、キューで渡す
struct FifoLog {
  uint32_t read_id;
  uint64_t ts_us;
  uint16_t n_read;
  uint16_t fifo_bytes;
};

// イベントログ（異常）。取得タスクからは書かず、キューで渡す
enum EventType : uint8_t {
  // 1 は旧 MARK（v4.2.0 で削除）。欠番のまま残す
  EV_FIFO_OVERFLOW = 2,      // FIFO オーバーフロー（G-1）
  EV_I2C_ERROR     = 3       // I2C 読み出し失敗（G-2）
};

struct Event {
  uint64_t ts_us;            // esp_timer_get_time()（t_start_us と同じ時計）
  uint32_t acq_index;        // 発生時点の取得済みサンプル数
  uint8_t  type;             // EventType
};

struct Command { char text[CMD_TEXT_LEN]; };

enum LoggerState : uint8_t {
  ST_IDLE = 0,      // 待機
  ST_CALIB,         // 静止キャリブレーション中
  ST_LOGGING,       // 記録中
  ST_FINALIZE       // 終了処理中
};

// 1走行のファイル（第43.2.1章）
enum RunFile : uint8_t { RF_DATA = 0, RF_FIFO, RF_EVENT, RF_META, RF_COUNT };

// H-5: SD 書き込みの検証用
struct SdFileStat {
  uint32_t expected;         // 書こうとしたバイト数（ヘッダを含む）
  uint32_t written;          // write() が書けたと返したバイト数
  uint32_t fail;             // write() が要求より少なく返した回数
  uint32_t actual;           // STOP 後に読み直した実ファイルサイズ
  bool     sizeKnown;        // 実ファイルサイズを読めたか
};

// テキストを組み立ててから1回で書くためのバッファ
struct TextBuf {
  char  *p;
  size_t cap;
  size_t len;
  bool   ovf;                // 収まらなかった（中身は不完全）
};

// 走行統計（第11.2章の受入指標）
struct RunStats {
  uint64_t t_start_us;             // FIFOリセット時刻 = サンプル0の時刻
  uint64_t t_end_us;               // 最終FIFO読み出し時刻
  uint32_t n_acquired;             // 取得タスクが受け取った総数（E-2 の分子）
  uint32_t n_samples;              // キューへ投入できたサンプル数
  uint32_t n_rows_written;         // CSVバッファへ整形した行数（C-4）
  uint32_t last_sample_index;      // CSV最終行の sample_index（E-1 の検算用）
  uint32_t fifo_overflow_count;    // FIFOオーバーフロー回数
  uint32_t n_i2c_error;            // I2C 読み出し失敗（G-2）
  uint32_t n_dropped_queue;        // キュー溢れによる欠損
  uint32_t n_fifolog_dropped;      // FIFOログのキュー溢れ（E-3）
  uint32_t n_event_dropped;        // イベントログのキュー溢れ
  uint32_t n_format_fail;          // 整形失敗（D-3、通常は0）
  uint32_t n_clip;                 // レンジ端に到達したサンプル数
  uint32_t read_count;             // FIFO読み出し回数
  uint32_t read_interval_max_ms;   // FIFO読み出し間隔の最大値
  uint32_t max_fifo_samples;       // 1回の読み出しで得た最大サンプル数
};

// 静止時重力ベクトル（第12.2章）
struct Gravity {
  float gx, gy, gz;                // m/s²
  float norm;                      // |g|
  float tilt_deg;                  // Z軸と鉛直方向のなす角
  uint32_t n;                      // 平均に使ったサンプル数
  bool valid;
  bool norm_warn;                  // C-2: |g| が ±5% を外れた
};

// レジスタ読み戻し値（B-5、第10.8章）
struct RegDump {
  uint8_t who, pwr, cfg, div, acc, gyr, ien;
  bool ok;
};

/* =====================================================================
 *  グローバル
 * ===================================================================== */

volatile LoggerState gState     = ST_IDLE;
volatile bool        gFifoBusy  = false;   // A-2: FIFO操作中はサンプラを止める

// タスク間通信
static QueueHandle_t     qSamples  = nullptr;
static QueueHandle_t     qFifoLog  = nullptr;
static QueueHandle_t     qEvents   = nullptr;
static QueueHandle_t     qCommands = nullptr;
static SemaphoreHandle_t semTimer  = nullptr;
static SemaphoreHandle_t mtxFile   = nullptr;   // A-3: ファイル/バッファ保護

// ファイル
static File fData, fFifo, fEvent;
static char gRunId[32]    = "";
static char gRunIdReq[32] = "";            // H-4: 要求された run_id（付け替え前）
static bool gRunIdDup     = false;         // H-4: _dupN に付け替えたか
static char gConfigId[96] = "";

// 走行条件（H-2）。どちらもメインループ（loop タスク）からのみ触る
static CondSet    gCond;                   // SET で受信中（START 成功で消去）
static CondSet    gRunCond;                // START で確定した値（走行中は固定）
static LabelCheck gLabel = LABEL_NA;       // H-3
static volatile uint32_t gCmdDropped = 0;  // H-9: コマンドキュー溢れ

// H-5: SD 書き込みの検証
static SdFileStat gSdStat[RF_EVENT + 1];   // data / fifo / event
static bool       gSdChecked = false;      // STOP 後のサイズ照合を実施したか

static RunStats gStats;
static Gravity  gGravity;
static int64_t  gCalibSum[3];
static uint32_t gCalibN;
static uint64_t gCalibStartUs;
static volatile bool gCalibI2cError = false;     // G-2: キャリブ中の I2C 失敗
static RegDump  gRegs;

static BLECharacteristic *pStatusChar = nullptr;   // G-3: 短い状態（notify）
static BLECharacteristic *pDetailChar = nullptr;   // G-3: 走行要約（read）

// 書き込みバッファ（mtxFile の保護下でのみ触る）
static char     gWriteBuf[WRITE_BUF_SIZE];
static size_t   gWriteLen = 0;
static char     gFifoBuf[FIFO_BUF_SIZE];
static size_t   gFifoLen = 0;
static char     gEventBuf[EVENT_BUF_SIZE];
static size_t   gEventLen = 0;
static uint32_t gEventId  = 0;
static char     gHdrBuf[HDR_BUF_SIZE];
static char     gMetaBuf[META_BUF_SIZE];
// E-1: 採番は取得タスク（drainFifo）が行う。書込タスクは触らない。
static uint32_t gAcqIndex = 0;
static uint64_t gLastFlushUs = 0;
static uint64_t gLastReadUs  = 0;

// --- 前方宣言（.ino の自動プロトタイプに依存しない） -------------------
static bool       eqNoCase(const char *a, const char *b);
static char      *trimInPlace(char *s);
static void       condClear(CondSet &c);
static bool       condNormalize(const KeyDef &kd, const char *v, char *out, size_t cap);
static SetResult  condApplySet(CondSet &c, const char *arg, int *idOut);
static int        condMissing(const CondSet &c);
static LabelCheck condLabelCheck(const CondSet &c);
static const char *labelStr(LabelCheck l);
static bool       runIdValid(const char *id);

static void     tbInit(TextBuf &t, char *p, size_t cap);
static void     tbPrintf(TextBuf &t, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static bool     mpuInit();
static bool     mpuFifoReset(uint64_t *tReset);
static void     drainFifo();
static void     taskSampler(void *arg);
static void     taskWriter(void *arg);
static void     sdWrite(File &f, SdFileStat &s, const char *p, size_t n);
static void     flushWriteBuf(bool sync);
static void     drainQueuesToBuf();
static void     runPath(char *out, size_t cap, RunFile kind, const char *id);
static bool     runIdExists(const char *id);
static bool     resolveRunId(char *runId, size_t cap, bool *dup);
static bool     openRunFiles();
static void     closeRunFiles();
static void     verifySdFiles();
static bool     metaCommit(const TextBuf &t);
static void     metaIdentity(TextBuf &t);
static void     metaSettings(TextBuf &t);
static void     metaConditions(TextBuf &t);
static bool     writeProvisionalMeta();
static void     writeMetadata();
static bool     startRun(const char *runId);
static void     finishCalibration();
static void     stopLogging();
static void     cmdSet(const char *arg);
static void     cmdClear();
static void     cmdStart(const char *arg);
static void     handleCommand(const char *text);
static void     timerSetup();
static void     bleStatus(const char *s);
static void     noteI2cError(LoggerState st, const char *where);

/* =====================================================================
 *  走行条件の検査（H-2 / H-3 / H-4）
 *  ここから @@HOST_TEST_END までは Arduino API を使わない。
 * ===================================================================== */

// @@HOST_TEST_BEGIN

static bool isAsciiDigit(char c) { return c >= '0' && c <= '9'; }
static bool isAsciiAlpha(char c) { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'); }
static char toAsciiUpper(char c) { return (c >= 'a' && c <= 'z') ? (char)(c - 'a' + 'A') : c; }
static bool isTokenChar(char c)  { return isAsciiDigit(c) || isAsciiAlpha(c) || c == '_' || c == '-' || c == '.'; }

static bool eqNoCase(const char *a, const char *b) {
  while (*a && *b) {
    if (toAsciiUpper(*a) != toAsciiUpper(*b)) return false;
    a++; b++;
  }
  return *a == *b;
}

// 前後の空白・改行を除去する（その場で書き換え、先頭位置を返す）
static char *trimInPlace(char *s) {
  while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') s++;
  size_t n = strlen(s);
  while (n > 0 && (s[n - 1] == ' ' || s[n - 1] == '\t' || s[n - 1] == '\r' || s[n - 1] == '\n')) {
    s[--n] = '\0';
  }
  return s;
}

static void condClear(CondSet &c) { memset(&c, 0, sizeof(c)); }

static int condFindKey(const char *key, size_t len) {
  for (int i = 0; i < K_COUNT; i++) {
    const char *k = KEYS[i].key;
    if (strlen(k) != len) continue;
    size_t j = 0;
    while (j < len && toAsciiUpper(key[j]) == k[j]) j++;
    if (j == len) return i;
  }
  return -1;
}

// 値を検査して正規化し、out へ書く。不正なら false（out は不定）。
// CSV を壊さないため、カンマ・空白・日本語などはすべて拒否する。
static bool condNormalize(const KeyDef &kd, const char *v, char *out, size_t cap) {
  const size_t n = strlen(v);
  if (n == 0 || n > COND_MAX_LEN || cap < COND_VAL_LEN) return false;

  switch (kd.type) {
    case VT_TOKEN: {
      for (size_t i = 0; i < n; i++) if (!isTokenChar(v[i])) return false;
      memcpy(out, v, n);
      out[n] = '\0';
      return true;
    }
    case VT_ENUM: {
      char up[COND_VAL_LEN];
      for (size_t i = 0; i < n; i++) {
        if (!isAsciiAlpha(v[i])) return false;
        up[i] = toAsciiUpper(v[i]);
      }
      up[n] = '\0';
      const char *p = kd.choices;
      while (p && *p) {
        const char *bar = strchr(p, '|');
        const size_t len = bar ? (size_t)(bar - p) : strlen(p);
        if (len == n && strncmp(p, up, n) == 0) {
          memcpy(out, up, n + 1);
          return true;
        }
        p = bar ? bar + 1 : nullptr;
      }
      return false;
    }
    case VT_INT: {
      if (n > 5) return false;
      long x = 0;
      for (size_t i = 0; i < n; i++) {
        if (!isAsciiDigit(v[i])) return false;
        x = x * 10 + (v[i] - '0');
      }
      if (x < kd.lo || x > kd.hi) return false;
      snprintf(out, cap, "%ld", x);              // 先頭の 0 を除く（"050" → "50"）
      return true;
    }
    case VT_DEC1: {
      // 負号（下限が負のときのみ）、整数部 1〜4 桁、小数部 0〜1 桁。
      // 浮動小数点を使わず 0.1 単位の整数で扱う（丸め誤差を入れない）。
      size_t i = 0;
      bool neg = false;
      if (v[0] == '-') {
        if (kd.lo >= 0) return false;
        neg = true;
        i = 1;
      }
      long ip = 0;
      size_t nd = 0;
      while (i < n && isAsciiDigit(v[i])) { ip = ip * 10 + (v[i] - '0'); i++; nd++; }
      if (nd == 0 || nd > 4) return false;
      int frac = -1;
      if (i < n) {
        if (v[i] != '.' || i + 2 != n || !isAsciiDigit(v[i + 1])) return false;
        frac = v[i + 1] - '0';
      }
      long tenths = ip * 10 + (frac < 0 ? 0 : frac);
      if (neg) tenths = -tenths;
      if (tenths < (long)kd.lo * 10 || tenths > (long)kd.hi * 10) return false;
      const long a = (tenths < 0) ? -tenths : tenths;
      const char *sign = (tenths < 0) ? "-" : "";   // "-0" は "0" になる
      if (frac < 0) snprintf(out, cap, "%s%ld", sign, a / 10);
      else          snprintf(out, cap, "%s%ld.%ld", sign, a / 10, a % 10);
      return true;
    }
  }
  return false;
}

// arg = "KEY=VALUE"。成功すれば c を更新する。*idOut にはキー番号（判明した場合）。
// 失敗した場合、c は変更しない（それまでの値が残る）。
static SetResult condApplySet(CondSet &c, const char *arg, int *idOut) {
  if (!arg) return SET_BAD_KEY;
  const char *eq = strchr(arg, '=');
  const size_t klen = eq ? (size_t)(eq - arg) : strlen(arg);
  const int id = condFindKey(arg, klen);
  if (id < 0) return SET_BAD_KEY;
  if (idOut) *idOut = id;
  if (!eq) return SET_BAD_VAL;
  char norm[COND_VAL_LEN];
  if (!condNormalize(KEYS[id], eq + 1, norm, sizeof(norm))) return SET_BAD_VAL;
  memcpy(c.val[id], norm, sizeof(norm));
  c.has[id] = true;
  return SET_OK;
}

static bool condIsRide(const CondSet &c) {
  return !c.has[K_MOTION] || strcmp(c.val[K_MOTION], "RIDE") == 0;
}

// START に必要な項目のうち、最初に欠けているもの。揃っていれば -1。
//   RIDE（省略時）: SESS, PRESS, SURF, STATE   STILL / PUSH: SESS のみ
static int condMissing(const CondSet &c) {
  if (!c.has[K_SESS]) return K_SESS;
  if (condIsRide(c)) {
    if (!c.has[K_PRESS]) return K_PRESS;
    if (!c.has[K_SURF])  return K_SURF;
    if (!c.has[K_STATE]) return K_STATE;
  }
  return -1;
}

static LabelCheck condLabelCheck(const CondSet &c) {
  if (!c.has[K_STATE] || !c.has[K_PRESS]) return LABEL_NA;
  const long p = strtol(c.val[K_PRESS], nullptr, 10);
  for (size_t i = 0; i < sizeof(LABEL_RANGES) / sizeof(LABEL_RANGES[0]); i++) {
    const LabelRange &r = LABEL_RANGES[i];
    if (c.val[K_STATE][0] == r.state) {
      return (p >= r.lo && p <= r.hi) ? LABEL_OK : LABEL_CHECK;
    }
  }
  return LABEL_NA;
}

static const char *labelStr(LabelCheck l) {
  return (l == LABEL_OK) ? "OK" : (l == LABEL_CHECK) ? "CHECK" : "NA";
}

// run_id は英数字と _ - のみ、1〜20 文字（"/" や "." でフォルダ外へ出さない）
static bool runIdValid(const char *id) {
  const size_t n = strlen(id);
  if (n == 0 || n > RUNID_MAX_LEN) return false;
  for (size_t i = 0; i < n; i++) {
    const char c = id[i];
    if (!(isAsciiDigit(c) || isAsciiAlpha(c) || c == '_' || c == '-')) return false;
  }
  return true;
}

// @@HOST_TEST_END

/* =====================================================================
 *  テキスト組み立て
 * ===================================================================== */

static void tbInit(TextBuf &t, char *p, size_t cap) {
  t.p = p; t.cap = cap; t.len = 0; t.ovf = false;
  if (cap > 0) p[0] = '\0';
}

static void tbPrintf(TextBuf &t, const char *fmt, ...) {
  if (t.ovf) return;
  va_list ap;
  va_start(ap, fmt);
  const size_t space = t.cap - t.len;
  const int n = vsnprintf(&t.p[t.len], space, fmt, ap);
  va_end(ap);
  if (n < 0 || (size_t)n >= space) {        // 切り詰められた
    t.ovf = true;
    t.p[t.len] = '\0';
    return;
  }
  t.len += (size_t)n;
}

/* =====================================================================
 *  I2C 低レベル
 * ===================================================================== */

static bool mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission() == 0;
}

static bool mpuRead(uint8_t reg, uint8_t *buf, size_t len) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  size_t got = Wire.requestFrom((uint8_t)MPU_ADDR, (uint8_t)len);
  if (got != len) return false;
  for (size_t i = 0; i < len; i++) buf[i] = Wire.read();
  return true;
}

// 初期化・読み戻し専用。失敗時の 0 は読み戻し検証で不一致として検出される。
// 取得中の読み出しには使わないこと（G-2：失敗が 0 に化けて検出できない）。
static uint8_t mpuRead8(uint8_t reg) {
  uint8_t v = 0;
  mpuRead(reg, &v, 1);
  return v;
}

/* =====================================================================
 *  MPU6050 初期化（第10章）
 *  すべてのレジスタを明示的に設定し、書き込み後に読み戻して検証する。
 *  ライブラリ既定値に依存しないことが本関数の目的（第10.8章）。
 * ===================================================================== */

static bool mpuInit() {
  memset(&gRegs, 0, sizeof(gRegs));

  gRegs.who = mpuRead8(REG_WHO_AM_I);
  Serial.printf("[MPU] WHO_AM_I = 0x%02X (expect 0x68)\n", gRegs.who);
  if (gRegs.who != 0x68) return false;

  // デバイスリセット
  mpuWrite(REG_PWR_MGMT_1, 0x80);
  delay(100);
  mpuWrite(REG_SIGNAL_PATH_RST, 0x07);
  delay(100);

  // クロック源 CLKSEL = 1（Gyro X PLL）+ スリープ解除   ... 第10.5章
  mpuWrite(REG_PWR_MGMT_1, CLKSEL & 0x07);
  delay(10);

  // DLPF_CFG = 3（44 Hz）                                ... 第10.3章
  mpuWrite(REG_CONFIG, DLPF_CFG & 0x07);

  // SMPLRT_DIV = 7 → fs = 125 Hz                         ... 第10.1章
  mpuWrite(REG_SMPLRT_DIV, SMPLRT_DIV_VAL);

  // ジャイロ ±500 dps
  mpuWrite(REG_GYRO_CONFIG, (FS_SEL & 0x03) << 3);

  // 加速度 AFS_SEL = 2（±8 g）                           ... 第10.2.2章（H-1）
  mpuWrite(REG_ACCEL_CONFIG, (AFS_SEL & 0x03) << 3);

  // G-1: FIFO オーバーフローの割り込みを許可する（INT ピンは配線しない）。
  mpuWrite(REG_INT_ENABLE, INT_ENABLE_VAL);

  delay(50);

  // --- 読み戻し検証（第10.8章） ---
  gRegs.pwr = mpuRead8(REG_PWR_MGMT_1);
  gRegs.cfg = mpuRead8(REG_CONFIG);
  gRegs.div = mpuRead8(REG_SMPLRT_DIV);
  gRegs.acc = mpuRead8(REG_ACCEL_CONFIG);
  gRegs.gyr = mpuRead8(REG_GYRO_CONFIG);
  gRegs.ien = mpuRead8(REG_INT_ENABLE);

  Serial.printf("[MPU] PWR_MGMT_1=0x%02X CONFIG=0x%02X SMPLRT_DIV=%u "
                "ACCEL_CONFIG=0x%02X GYRO_CONFIG=0x%02X INT_ENABLE=0x%02X\n",
                gRegs.pwr, gRegs.cfg, gRegs.div, gRegs.acc, gRegs.gyr, gRegs.ien);

  gRegs.ok = ((gRegs.pwr & 0x07) == CLKSEL)
          && ((gRegs.cfg & 0x07) == DLPF_CFG)
          && (gRegs.div == SMPLRT_DIV_VAL)
          && (((gRegs.acc >> 3) & 0x03) == AFS_SEL)
          && (((gRegs.gyr >> 3) & 0x03) == FS_SEL)
          && (gRegs.ien == INT_ENABLE_VAL);                  // G-1

  if (!gRegs.ok) Serial.println("[MPU] 設定の読み戻しが一致しません");
  return gRegs.ok;
}

// FIFO を停止・クリアしてから再開する。*tReset にリセット完了時刻(µs)。
// この時刻がサンプル通し番号 0 の基準時刻になる（第11.3章）。
// G-2: 書き込みの成否を返す。失敗した場合、FIFO の状態は保証されない。
//
// A-2: 呼び出し側は事前に gFifoBusy = true とし、
//      進行中の drainFifo() が終わるのを待ってから呼ぶこと。
//      （drainFifo() 内の異常復帰で呼ぶ場合は、取得タスク自身なので不要）
static bool mpuFifoReset(uint64_t *tReset) {
  bool ok = true;
  ok = mpuWrite(REG_USER_CTRL, 0x00) && ok;   // FIFO 停止
  ok = mpuWrite(REG_FIFO_EN,   0x00) && ok;   // 何も溜めない
  ok = mpuWrite(REG_USER_CTRL, 0x04) && ok;   // FIFO_RESET
  delay(2);
  ok = mpuWrite(REG_FIFO_EN,   0x78) && ok;   // XG,YG,ZG,ACCEL を FIFO へ（12 byte/sample）
  ok = mpuWrite(REG_USER_CTRL, 0x40) && ok;   // FIFO 有効
  uint8_t dummy;
  ok = mpuRead(REG_INT_STATUS, &dummy, 1) && ok;   // オーバーフローフラグをクリア
  if (tReset) *tReset = (uint64_t)esp_timer_get_time();
  return ok;
}

/* =====================================================================
 *  タイマ割り込み
 *  ISR では I2C を触れないため、セマフォを渡すだけにする（第59.1.1章）。
 * ===================================================================== */

static hw_timer_t *gTimer = nullptr;

void IRAM_ATTR onFifoTimer() {
  BaseType_t hpw = pdFALSE;
  xSemaphoreGiveFromISR(semTimer, &hpw);
  if (hpw) portYIELD_FROM_ISR();
}

static void timerSetup() {
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  gTimer = timerBegin(1000000);                     // 1 MHz
  timerAttachInterrupt(gTimer, &onFifoTimer);
  timerAlarm(gTimer, FIFO_READ_PERIOD_US, true, 0);
#else
  gTimer = timerBegin(0, 80, true);                 // 80 MHz / 80 = 1 MHz
  timerAttachInterrupt(gTimer, &onFifoTimer, true);
  timerAlarmWrite(gTimer, FIFO_READ_PERIOD_US, true);
  timerAlarmEnable(gTimer);
#endif
}

/* =====================================================================
 *  取得タスク（Core 1）
 *  タイマ通知ごとに FIFO をまとめて読み出し、キューへ流す。
 *
 *  A-1: このタスクは SD カードに一切触れない。
 *       FIFO読み出しログ・イベントもキューを経由して書込タスクへ渡す。
 * ===================================================================== */

// 記録中の異常をイベントログへ（SD には触らない）
static void pushEvent(EventType type) {
  Event ev = { (uint64_t)esp_timer_get_time(), gAcqIndex, (uint8_t)type };
  if (xQueueSend(qEvents, &ev, 0) != pdTRUE) gStats.n_event_dropped++;
}

// G-2: I2C の失敗は1件でも走行を不合格にする。
//      キャリブ中の失敗も計数する（finishCalibration で持ち越す）。
static void noteI2cError(LoggerState st, const char *where) {
  gStats.n_i2c_error++;
  if (st == ST_CALIB)   gCalibI2cError = true;
  if (st == ST_LOGGING) pushEvent(EV_I2C_ERROR);
  Serial.printf("[I2C] 読み出し失敗 (%s) — この走行は受入基準を満たしません\n", where);
}

static void drainFifo() {
  // F-1: 1回のバーストを不可分に扱うため、状態を先頭で退避する。
  const LoggerState st = gState;
  if (st != ST_CALIB && st != ST_LOGGING) return;

  uint64_t now = (uint64_t)esp_timer_get_time();

  // --- 読み出し間隔の記録（第11.2章 read_interval_max_ms） ---
  if (gLastReadUs != 0) {
    uint32_t itv_ms = (uint32_t)((now - gLastReadUs) / 1000ULL);
    if (itv_ms > gStats.read_interval_max_ms) gStats.read_interval_max_ms = itv_ms;
  }
  gLastReadUs = now;

  // --- オーバーフローフラグ（第11.2.1章） ---
  // G-2: 読み出し失敗を「フラグなし」と扱わない。
  //      このレジスタの読み出しは FIFO のバイトを消費しないため、区切りは保たれる。
  uint8_t intStatus = 0;
  if (!mpuRead(REG_INT_STATUS, &intStatus, 1)) {
    noteI2cError(st, "INT_STATUS");
    return;
  }

  // --- FIFO 残量 ---
  // F-3: サンプル数は「残量を読んだ瞬間」のスナップショットなので、
  //      t_end_us もその直前の時刻を使う。
  uint64_t t_count = (uint64_t)esp_timer_get_time();
  uint8_t cbuf[2];
  if (!mpuRead(REG_FIFO_COUNT_H, cbuf, 2)) {
    noteI2cError(st, "FIFO_COUNT");          // これも FIFO は消費しない
    return;
  }
  uint16_t fifoBytes = ((uint16_t)cbuf[0] << 8) | cbuf[1];

  if (fifoBytes > FIFO_SIZE_BYTES) {
    // 物理的にありえない値。転送が化けている。
    noteI2cError(st, "FIFO_COUNT_RANGE");
    if (!mpuFifoReset(nullptr)) noteI2cError(st, "FIFO_RESET");
    return;
  }

  // --- オーバーフロー検査（G-1：フラグと満杯の二重化） ---
  if ((intStatus & INT_STATUS_FIFO_OFLOW) || fifoBytes >= FIFO_SIZE_BYTES) {
    if (st == ST_LOGGING) {
      gStats.fifo_overflow_count++;
      pushEvent(EV_FIFO_OVERFLOW);
    }
    Serial.printf("[FIFO] OVERFLOW 発生（flag=%d, count=%u）— この走行は受入基準を満たしません\n",
                  (intStatus & INT_STATUS_FIFO_OFLOW) ? 1 : 0, (unsigned)fifoBytes);
    if (!mpuFifoReset(nullptr)) noteI2cError(st, "FIFO_RESET");
    return;
  }

  uint16_t nSamples = fifoBytes / 12;
  if (nSamples == 0) return;

  // C-5: キャリブ区間の読み出しは取得実績に混ぜない
  if (st == ST_LOGGING) {
    if (nSamples > gStats.max_fifo_samples) gStats.max_fifo_samples = nSamples;
    gStats.read_count++;
  }

  // --- バーストリード ---
  // ESP32 の Wire バッファは 128 byte。12の倍数で切って 120 byte ずつ読む。
  uint8_t buf[120];
  uint16_t remaining = nSamples;
  uint16_t readTotal = 0;
  bool burstFailed = false;

  while (remaining > 0) {
    uint16_t chunk = (remaining > 10) ? 10 : remaining;   // 10サンプル = 120 byte
    if (!mpuRead(REG_FIFO_R_W, buf, chunk * 12)) {
      // G-2: 途中まで読まれたバイトは FIFO から失われ、12 byte の区切りがずれる。
      //      FIFO をリセットして整列を回復する（この走行は不合格になる）。
      noteI2cError(st, "FIFO_R_W");
      if (!mpuFifoReset(nullptr)) noteI2cError(st, "FIFO_RESET");
      burstFailed = true;
      break;
    }

    for (uint16_t s = 0; s < chunk; s++) {
      const uint8_t *p = &buf[s * 12];
      RawSample smp;
      smp.ax = (int16_t)((p[0]  << 8) | p[1]);
      smp.ay = (int16_t)((p[2]  << 8) | p[3]);
      smp.az = (int16_t)((p[4]  << 8) | p[5]);
      smp.gx = (int16_t)((p[6]  << 8) | p[7]);
      smp.gy = (int16_t)((p[8]  << 8) | p[9]);
      smp.gz = (int16_t)((p[10] << 8) | p[11]);

      if (st == ST_CALIB) {
        // 静止1秒の3軸平均（第12.2.1章）。生データCSVには含めない。
        gCalibSum[0] += smp.ax;
        gCalibSum[1] += smp.ay;
        gCalibSum[2] += smp.az;
        gCalibN++;
      } else {  // ST_LOGGING
        // 飽和カウント（第10.2.3章、生LSB判定）
        if (abs(smp.ax) >= CLIP_THRESHOLD ||
            abs(smp.ay) >= CLIP_THRESHOLD ||
            abs(smp.az) >= CLIP_THRESHOLD) {
          gStats.n_clip++;
        }
        // E-1: 投入の成否にかかわらず番号を進める。
        smp.idx = gAcqIndex++;
        gStats.n_acquired++;

        if (xQueueSend(qSamples, &smp, 0) == pdTRUE) {
          gStats.n_samples++;
        } else {
          gStats.n_dropped_queue++;   // 書き込みが追いつかなかった（第11.2.2章-2）
        }
      }
    }
    readTotal += chunk;
    remaining -= chunk;
  }

  if (st == ST_LOGGING) {
    // バースト失敗時は取得数と時刻の対応が崩れているため t_end_us を進めない
    if (!burstFailed) gStats.t_end_us = t_count;          // F-3
    FifoLog fl = { gStats.read_count, t_count, readTotal, fifoBytes };
    if (xQueueSend(qFifoLog, &fl, 0) != pdTRUE) gStats.n_fifolog_dropped++;   // E-3
  }
}

static void taskSampler(void *arg) {
  (void)arg;
  for (;;) {
    if (xSemaphoreTake(semTimer, portMAX_DELAY) == pdTRUE) {
      // A-2: FIFO操作中は触らない。状態判定は drainFifo() 先頭で行う（F-1）
      if (!gFifoBusy) drainFifo();
    }
  }
}

/* =====================================================================
 *  書き込みタスク（Core 0）
 *  キューから取り出し、テキスト化してまとめて SD へ書く。
 *  1サンプルごとの open/close は行わない（第10.4.1章）。
 *
 *  A-3: 各バッファとファイルは mtxFile の保護下でのみ操作する。
 * ===================================================================== */

// H-5: すべての SD 書き込みはここを通す。
//      要求バイト数を expected に、write() が返した値を written に積む。
//      ファイルが開いていない場合も「書けなかった」として数える（黙って捨てない）。
static void sdWrite(File &f, SdFileStat &s, const char *p, size_t n) {
  if (n == 0) return;
  s.expected += (uint32_t)n;
  if (!f) { s.fail++; return; }
  const size_t w = f.write((const uint8_t *)p, n);
  s.written += (uint32_t)w;
  if (w != n) s.fail++;
}

static void flushWriteBuf(bool sync) {   // 呼び出し側が mtxFile を保持していること
  if (gWriteLen > 0) {
    sdWrite(fData, gSdStat[RF_DATA], gWriteBuf, gWriteLen);
    gWriteLen = 0;
  }
  if (gFifoLen > 0) {
    sdWrite(fFifo, gSdStat[RF_FIFO], gFifoBuf, gFifoLen);
    gFifoLen = 0;
  }
  if (gEventLen > 0) {
    sdWrite(fEvent, gSdStat[RF_EVENT], gEventBuf, gEventLen);
    gEventLen = 0;
  }
  if (sync) {
    // flush() は戻り値を返さない。失敗は STOP 後のサイズ照合で検出する（H-5）
    if (fData)  fData.flush();
    if (fFifo)  fFifo.flush();
    if (fEvent) fEvent.flush();
  }
}

// D-3: 切り詰めが起きたら gWriteLen を進めず、flush してから1度だけ再試行する。
static void appendSample(const RawSample &smp) {
  // 物理量へ換算（第10.6章：単位を混在させない）
  float ax = smp.ax / ACCEL_LSB_PER_G * GRAVITY;
  float ay = smp.ay / ACCEL_LSB_PER_G * GRAVITY;
  float az = smp.az / ACCEL_LSB_PER_G * GRAVITY;
  float gx = smp.gx / GYRO_LSB_PER_DPS * DEG2RAD;
  float gy = smp.gy / GYRO_LSB_PER_DPS * DEG2RAD;
  float gz = smp.gz / GYRO_LSB_PER_DPS * DEG2RAD;

  // B-1: t_us_nominal は公称 fs による暫定値（第11.3.1章）。
  uint64_t t_nom = (uint64_t)(smp.idx * (1000000.0 / FS_NOMINAL_HZ));

  for (int attempt = 0; attempt < 2; attempt++) {
    size_t space = WRITE_BUF_SIZE - gWriteLen;
    int n = snprintf(&gWriteBuf[gWriteLen], space,
                     "%lu,%llu,%.3f,%.3f,%.3f,%.3f,%.3f,%.3f\n",
                     (unsigned long)smp.idx,
                     (unsigned long long)t_nom,
                     ax, ay, az, gx, gy, gz);
    if (n > 0 && (size_t)n < space) {
      gWriteLen += (size_t)n;
      gStats.n_rows_written++;
      gStats.last_sample_index = smp.idx;
      return;
    }
    flushWriteBuf(false);
  }
  gStats.n_format_fail++;
}

static void appendFifoLog(const FifoLog &fl) {
  for (int attempt = 0; attempt < 2; attempt++) {
    size_t space = FIFO_BUF_SIZE - gFifoLen;
    int n = snprintf(&gFifoBuf[gFifoLen], space, "%lu,%llu,%u,%u\n",
                     (unsigned long)fl.read_id,
                     (unsigned long long)fl.ts_us,
                     (unsigned)fl.n_read,
                     (unsigned)fl.fifo_bytes);
    if (n > 0 && (size_t)n < space) { gFifoLen += (size_t)n; return; }
    flushWriteBuf(false);
  }
}

// イベントログ 1 行
//   event_id, event_type, timestamp_us, t_from_start_s, acq_index
//   t_from_start_s は t_start_us（サンプル0の基準）からの経過秒。
//   acq_index は発生時点の取得済みサンプル数。
static void appendEvent(const Event &ev) {
  const char *type = (ev.type == EV_FIFO_OVERFLOW) ? "FIFO_OVERFLOW"
                   : (ev.type == EV_I2C_ERROR)     ? "I2C_ERROR"
                   :                                 "UNKNOWN";
  double t_rel = (double)((int64_t)ev.ts_us - (int64_t)gStats.t_start_us) / 1e6;
  for (int attempt = 0; attempt < 2; attempt++) {
    size_t space = EVENT_BUF_SIZE - gEventLen;
    int n = snprintf(&gEventBuf[gEventLen], space, "%lu,%s,%llu,%.6f,%lu\n",
                     (unsigned long)gEventId, type,
                     (unsigned long long)ev.ts_us, t_rel,
                     (unsigned long)ev.acq_index);
    if (n > 0 && (size_t)n < space) { gEventLen += (size_t)n; gEventId++; return; }
    flushWriteBuf(false);
  }
}

// mtxFile を保持した状態で呼ぶこと
static void drainQueuesToBuf() {
  RawSample smp;
  while (xQueueReceive(qSamples, &smp, 0) == pdTRUE) {
    appendSample(smp);
    if (gWriteLen >= WRITE_FLUSH_BYTES) flushWriteBuf(false);
  }
  FifoLog fl;
  while (xQueueReceive(qFifoLog, &fl, 0) == pdTRUE) {
    appendFifoLog(fl);
    if (gFifoLen >= FIFO_FLUSH_BYTES) flushWriteBuf(false);
  }
  Event ev;
  while (xQueueReceive(qEvents, &ev, 0) == pdTRUE) {
    appendEvent(ev);
    if (gEventLen >= EVENT_FLUSH_BYTES) flushWriteBuf(false);
  }
}

static void taskWriter(void *arg) {
  (void)arg;
  for (;;) {
    RawSample first;
    bool got = (xQueueReceive(qSamples, &first, pdMS_TO_TICKS(50)) == pdTRUE);

    xSemaphoreTake(mtxFile, portMAX_DELAY);
    if (got) appendSample(first);
    drainQueuesToBuf();

    if (gWriteLen >= WRITE_FLUSH_BYTES || gFifoLen >= FIFO_FLUSH_BYTES ||
        gEventLen >= EVENT_FLUSH_BYTES) {
      flushWriteBuf(false);
    }
    // 2秒に1回は確実に書き出す（電源断時の損失を限定する）
    uint64_t now = (uint64_t)esp_timer_get_time();
    if (now - gLastFlushUs > 2000000ULL) {
      gLastFlushUs = now;
      flushWriteBuf(true);
    }
    xSemaphoreGive(mtxFile);
  }
}

/* =====================================================================
 *  ファイル管理（第43.2章）
 * ===================================================================== */

static void ensureDir(const char *path) {
  if (!SD.exists(path)) SD.mkdir(path);
}

static void runPath(char *out, size_t cap, RunFile kind, const char *id) {
  switch (kind) {
    case RF_DATA:  snprintf(out, cap, "/data/%s.csv",        id); break;
    case RF_FIFO:  snprintf(out, cap, "/fifo/%s_fifo.csv",   id); break;
    case RF_EVENT: snprintf(out, cap, "/event/%s_event.csv", id); break;
    case RF_META:  snprintf(out, cap, "/meta/%s_meta.csv",   id); break;
    default:       if (cap > 0) out[0] = '\0';                    break;
  }
}

// H-4: 4フォルダのどれか1つにでもファイルがあれば「使用済み」
static bool runIdExists(const char *id) {
  char path[64];
  for (uint8_t k = 0; k < RF_COUNT; k++) {
    runPath(path, sizeof(path), (RunFile)k, id);
    if (SD.exists(path)) return true;
  }
  return false;
}

// 既存 run_id を上書きしない・追記しない（第43.2.2章・第43.2.3章）。
// 使用済みなら _dup2, _dup3 … を付与する。空きがなければ false（測定しない）。
static bool resolveRunId(char *runId, size_t cap, bool *dup) {
  *dup = false;
  if (!runIdExists(runId)) return true;

  Serial.printf("[SD] 警告: run_id %s は既に使われています。連番を付与します（run_id管理を確認）\n",
                runId);
  char base[RUNID_MAX_LEN + 1];
  strncpy(base, runId, sizeof(base) - 1);
  base[sizeof(base) - 1] = '\0';
  for (int i = 2; i < 100; i++) {
    snprintf(runId, cap, "%s_dup%d", base, i);
    if (!runIdExists(runId)) { *dup = true; return true; }
  }
  Serial.printf("[SD] %s_dup2〜_dup99 がすべて使用済みです。測定を開始しません\n", base);
  return false;
}

// B-2: config_id（第44.7.1章）
static void buildConfigId() {
  snprintf(gConfigId, sizeof(gConfigId), "%.3f_%d_%d_%d_%d_%d_fifo_burst_%s",
           FS_NOMINAL_HZ, SMPLRT_DIV_VAL, AFS_SEL, DLPF_CFG, FS_SEL, CLKSEL,
           FIRMWARE_VERSION);
}

static void closeRunFiles() {           // 呼び出し側が mtxFile を保持していること
  if (fData)  fData.close();
  if (fFifo)  fFifo.close();
  if (fEvent) fEvent.close();
}

// G-7: 3ファイルのいずれかが開けない、またはヘッダが書けなければ測定を開始しない。
// 呼び出し側が mtxFile を保持し、gRunId を解決済み・gSdStat を初期化済みであること。
static bool openRunFiles() {
  char path[64];
  runPath(path, sizeof(path), RF_DATA, gRunId);
  fData = SD.open(path, FILE_APPEND);          // 第43.2.2章：FILE_WRITE は切り捨て
  if (!fData) { Serial.printf("[SD] %s を開けません\n", path); return false; }

  runPath(path, sizeof(path), RF_FIFO, gRunId);
  fFifo = SD.open(path, FILE_APPEND);
  if (!fFifo) { Serial.printf("[SD] %s を開けません\n", path); closeRunFiles(); return false; }

  runPath(path, sizeof(path), RF_EVENT, gRunId);
  fEvent = SD.open(path, FILE_APPEND);
  if (!fEvent) { Serial.printf("[SD] %s を開けません\n", path); closeRunFiles(); return false; }

  // --- 本体CSVのヘッダ（第44.1章）。改行は LF（H-8） ---
  TextBuf t;
  tbInit(t, gHdrBuf, sizeof(gHdrBuf));
  tbPrintf(t,
    "# unit: m/s2, rad/s\n"
    "# time_unit: us\n"
    "# time_note: t_us_nominal is provisional; reconstruct t_us with fs_effective (spec 11.3.1)\n"
    "# fs_nominal_hz: %.3f\n"
    "# smplrt_div: %d\n"
    "# afs_sel: %d (%s)\n"
    "# dlpf_cfg: %d (44Hz)\n"
    "# fs_sel: %d (+-500dps)\n"
    "# clksel: %d (PLL Gyro X)\n"
    "# acquisition: fifo_burst\n"
    "# fifo_read_period_ms: %lu\n"
    "# i2c_clock_hz: %lu\n"
    "# firmware_version: %s\n"
    "# config_id: %s\n"
    "# sensor_id: %s\n"
    "# experiment_phase: %d\n"
    "# run_id: %s\n"
    "# run_id_requested: %s\n",
    FS_NOMINAL_HZ, SMPLRT_DIV_VAL, AFS_SEL, AFS_RANGE_STR, DLPF_CFG, FS_SEL, CLKSEL,
    (unsigned long)FIFO_READ_PERIOD_MS, (unsigned long)I2C_CLOCK_HZ,
    FIRMWARE_VERSION, gConfigId, SENSOR_ID, EXPERIMENT_PHASE, gRunId, gRunIdReq);
  // H-2: 走行条件（START で確定した値）
  for (int i = 0; i < K_COUNT; i++) {
    if (gRunCond.has[i]) tbPrintf(t, "# %s: %s\n", KEYS[i].meta, gRunCond.val[i]);
    else                 tbPrintf(t, "# %s:\n",    KEYS[i].meta);
  }
  tbPrintf(t, "# label_check: %s\n", labelStr(gLabel));                 // H-3
  tbPrintf(t, "sample_index,t_us_nominal,ax,ay,az,gx,gy,gz\n");
  if (t.ovf) {
    Serial.println("[SD] ヘッダがバッファに収まりません（HDR_BUF_SIZE を確認）");
    closeRunFiles();
    return false;
  }

  static const char FIFO_HDR[]  = "read_id,read_timestamp_us,n_samples_read,fifo_count_before_read\n";
  static const char EVENT_HDR[] = "event_id,event_type,timestamp_us,t_from_start_s,acq_index\n";
  sdWrite(fData,  gSdStat[RF_DATA],  t.p, t.len);
  sdWrite(fFifo,  gSdStat[RF_FIFO],  FIFO_HDR,  sizeof(FIFO_HDR) - 1);
  sdWrite(fEvent, gSdStat[RF_EVENT], EVENT_HDR, sizeof(EVENT_HDR) - 1);

  if (gSdStat[RF_DATA].fail || gSdStat[RF_FIFO].fail || gSdStat[RF_EVENT].fail) {
    Serial.println("[SD] ヘッダを書き込めません");
    closeRunFiles();
    return false;
  }
  return true;
}

// H-5: STOP 後、閉じたファイルを読み直して実サイズを得る。
//      run_id は4フォルダで一意（H-4）なので、ファイルは空から書き始めている。
//      したがって「実サイズ = 書こうとしたバイト数」でなければ欠落がある。
static void sdMeasure(RunFile kind, SdFileStat &s) {
  char path[64];
  runPath(path, sizeof(path), kind, gRunId);
  s.sizeKnown = false;
  s.actual = 0;
  File f = SD.open(path, FILE_READ);
  if (!f) return;
  s.actual = (uint32_t)f.size();
  s.sizeKnown = true;
  f.close();
}

static bool sdStatOk(const SdFileStat &s) {
  return s.fail == 0 && s.written == s.expected && s.sizeKnown && s.actual == s.expected;
}

static void verifySdFiles() {           // ファイルを閉じた後に呼ぶ
  sdMeasure(RF_DATA,  gSdStat[RF_DATA]);
  sdMeasure(RF_FIFO,  gSdStat[RF_FIFO]);
  sdMeasure(RF_EVENT, gSdStat[RF_EVENT]);
  gSdChecked = true;
  for (uint8_t k = RF_DATA; k <= RF_EVENT; k++) {
    const SdFileStat &s = gSdStat[k];
    if (!sdStatOk(s)) {
      Serial.printf("[SD] *** 書き込み欠落の疑い（file=%u expected=%lu written=%lu actual=%s%lu fail=%lu）***\n",
                    (unsigned)k, (unsigned long)s.expected, (unsigned long)s.written,
                    s.sizeKnown ? "" : "unknown/", (unsigned long)s.actual,
                    (unsigned long)s.fail);
    }
  }
}

/* =====================================================================
 *  メタデータ（第44.2章）
 *  全体をバッファで組み立て、1回の write で書き、サイズを読み直して確認する。
 *  run_id は4フォルダで一意（H-4）なので、FILE_WRITE で置き換えるのは
 *  この走行自身の仮メタ（H-6）だけである。
 * ===================================================================== */

static bool metaCommit(const TextBuf &t) {
  if (t.ovf) {
    Serial.println("[SD] メタデータがバッファに収まりません（META_BUF_SIZE を確認）");
    return false;
  }
  char path[64];
  runPath(path, sizeof(path), RF_META, gRunId);
  File fm = SD.open(path, FILE_WRITE);
  if (!fm) return false;
  const size_t w = fm.write((const uint8_t *)t.p, t.len);
  fm.close();
  if (w != t.len) return false;

  File chk = SD.open(path, FILE_READ);
  if (!chk) return false;
  const size_t sz = chk.size();
  chk.close();
  return sz == t.len;
}

// [識別]（第44.2.1章）
static void metaIdentity(TextBuf &t) {
  tbPrintf(t, "run_id,%s\n", gRunId);
  tbPrintf(t, "run_id_requested,%s\n", gRunIdReq);                     // H-4
  tbPrintf(t, "run_id_dup,%s\n", gRunIdDup ? "true" : "false");        // H-4
  tbPrintf(t, "config_id,%s\n", gConfigId);
  tbPrintf(t, "firmware_version,%s\n", FIRMWARE_VERSION);
  tbPrintf(t, "sensor_id,%s\n", SENSOR_ID);
  tbPrintf(t, "experiment_phase,%d\n", EXPERIMENT_PHASE);              // G-6
}

// [取得設定] とレジスタ読み戻し値（B-5、第10.8章）
static void metaSettings(TextBuf &t) {
  tbPrintf(t, "acquisition,fifo_burst\n");
  tbPrintf(t, "fs_nominal_hz,%.3f\n", FS_NOMINAL_HZ);
  tbPrintf(t, "smplrt_div,%d\n", SMPLRT_DIV_VAL);
  tbPrintf(t, "afs_sel,%d\n", AFS_SEL);
  tbPrintf(t, "accel_range,%s\n", AFS_RANGE_STR);                      // H-1
  tbPrintf(t, "dlpf_cfg,%d\n", DLPF_CFG);
  tbPrintf(t, "fs_sel,%d\n", FS_SEL);
  tbPrintf(t, "clksel,%d\n", CLKSEL);
  tbPrintf(t, "i2c_clock_hz,%lu\n", (unsigned long)I2C_CLOCK_HZ);
  tbPrintf(t, "fifo_read_period_ms,%lu\n", (unsigned long)FIFO_READ_PERIOD_MS);
  tbPrintf(t, "reg_who_am_i,0x%02X\n",     gRegs.who);
  tbPrintf(t, "reg_pwr_mgmt_1,0x%02X\n",   gRegs.pwr);
  tbPrintf(t, "reg_config,0x%02X\n",       gRegs.cfg);
  tbPrintf(t, "reg_smplrt_div,%u\n",       gRegs.div);
  tbPrintf(t, "reg_accel_config,0x%02X\n", gRegs.acc);
  tbPrintf(t, "reg_gyro_config,0x%02X\n",  gRegs.gyr);
  tbPrintf(t, "reg_int_enable,0x%02X\n",   gRegs.ien);
  tbPrintf(t, "reg_readback_ok,%s\n", gRegs.ok ? "true" : "false");
}

// [走行条件]（H-2、第44.2.2章）。未入力は空欄（PC側で補う）
static void metaConditions(TextBuf &t) {
  tbPrintf(t, "# --- 走行条件（SET で受信、第44.2.2章。未入力は空欄） ---\n");
  for (int i = 0; i < K_COUNT; i++) {
    tbPrintf(t, "%s,%s\n", KEYS[i].meta, gRunCond.has[i] ? gRunCond.val[i] : "");
  }
  tbPrintf(t, "label_check,%s\n", labelStr(gLabel));                   // H-3
}

// H-6: 仮メタ。STOP まで到達しなかった走行は status = RUNNING のまま残る
static bool writeProvisionalMeta() {
  TextBuf t;
  tbInit(t, gMetaBuf, sizeof(gMetaBuf));
  tbPrintf(t, "key,value\n");
  tbPrintf(t, "status,RUNNING\n");
  metaIdentity(t);
  metaSettings(t);
  metaConditions(t);
  return metaCommit(t);
}

/* =====================================================================
 *  BLE 状態通知（G-3）
 *  notify は MTU−3 byte（既定 20 byte）で切り詰められるため、短文のみ。
 * ===================================================================== */

static void bleStatus(const char *s) {
  if (strlen(s) > STATUS_MAX_LEN) {
    Serial.printf("[BLE] 状態文字列が %d byte を超えています: %s\n", STATUS_MAX_LEN, s);
  }
  if (!pStatusChar) return;
  char v[STATUS_MAX_LEN + 1];
  strncpy(v, s, STATUS_MAX_LEN);
  v[STATUS_MAX_LEN] = '\0';
  pStatusChar->setValue((const char *)v);
  pStatusChar->notify();
}

/* =====================================================================
 *  確定メタデータの書き出し（第11.2.3章・第44.2章・第59.4章）
 * ===================================================================== */

static void writeMetadata() {
  // START〜STOP の記録長。fs_effective の算出に用いる。
  // 発進・停止を含むため、走行時間の判定には用いない（解析側で切る、H-7）。
  double rec_s = (gStats.t_end_us > gStats.t_start_us)
               ? (gStats.t_end_us - gStats.t_start_us) / 1e6 : 0.0;

  // E-2: 分子は取得数（n_acquired）。キュー溢れはESP32側の遅延なので差し引かない。
  double fs_eff    = (rec_s > 0) ? gStats.n_acquired / rec_s : 0.0;
  double fs_err    = (fs_eff > 0) ? (fs_eff - FS_NOMINAL_HZ) / FS_NOMINAL_HZ * 100.0 : 0.0;
  double clip_rate = (gStats.n_acquired > 0)
                   ? 100.0 * gStats.n_clip / gStats.n_acquired : 0.0;

  // 受入基準の自動判定（第11.2章・第59.4章）
  bool ok_ovf   = (gStats.fifo_overflow_count == 0);
  bool ok_i2c   = (gStats.n_i2c_error == 0);                               // G-2
  bool ok_drop  = (gStats.n_dropped_queue == 0);
  // F-4: 長さゼロの走行を弾く。
  bool ok_fs    = (rec_s > 0.0 && gStats.n_acquired > 0 && fabs(fs_err) <= 2.0);
  bool ok_read  = (gStats.read_interval_max_ms <= READ_INTERVAL_LIMIT_MS);
  bool ok_clip  = (clip_rate <= 0.01);
  bool ok_tilt  = (gGravity.valid && fabsf(gGravity.tilt_deg) <= TILT_LIMIT_DEG);
  // C-4 / E-1: 取得数・投入数・整形行数・最終添字がすべて整合すること。
  bool ok_rows  = (gStats.n_rows_written == gStats.n_samples &&
                   gStats.n_format_fail == 0 &&
                   (gStats.n_acquired == 0 ||
                    gStats.last_sample_index + 1 == gStats.n_acquired));
  // E-3: ログが欠けると fs_effective の時間変動を検証できない（第44.1章）
  bool ok_flog  = (gStats.n_fifolog_dropped == 0);
  // H-5: 3ファイルとも、要求どおり書けて実サイズが一致すること
  bool ok_sd    = gSdChecked
               && sdStatOk(gSdStat[RF_DATA])
               && sdStatOk(gSdStat[RF_FIFO])
               && sdStatOk(gSdStat[RF_EVENT]);

  bool accepted = ok_ovf && ok_i2c && ok_drop && ok_fs && ok_read && ok_clip
                  && ok_rows && ok_flog && ok_sd;
#if TILT_IS_ACCEPTANCE
  accepted = accepted && ok_tilt;             // C-3
#endif

  const char *reason = "";
  const char *rcode  = "";                    // G-3: BLE 通知用の略号
  if      (!ok_ovf)  { reason = "fifo_overflow";          rcode = "OVF";  }
  else if (!ok_i2c)  { reason = "i2c_error";              rcode = "I2C";  }
  else if (!ok_drop) { reason = "sample_dropped";         rcode = "DROP"; }
  else if (!ok_fs)   { reason = "fs_out_of_range";        rcode = "FS";   }
  else if (!ok_read) { reason = "read_interval_exceeded"; rcode = "READ"; }
  else if (!ok_clip) { reason = "clip_rate_exceeded";     rcode = "CLIP"; }
  else if (!ok_rows) { reason = "rows_mismatch";          rcode = "ROWS"; }
  else if (!ok_flog) { reason = "fifolog_dropped";        rcode = "FLOG"; }
  else if (!ok_sd)   { reason = "sd_write_failed";        rcode = "SD";   }   // H-5
#if TILT_IS_ACCEPTANCE
  else if (!ok_tilt) { reason = "tilt_out_of_range";      rcode = "TILT"; }
#endif

  const SdFileStat &sdD = gSdStat[RF_DATA];
  const SdFileStat &sdF = gSdStat[RF_FIFO];
  const SdFileStat &sdE = gSdStat[RF_EVENT];

  TextBuf t;
  tbInit(t, gMetaBuf, sizeof(gMetaBuf));
  tbPrintf(t, "key,value\n");
  tbPrintf(t, "status,FINISHED\n");                                    // H-6

  // [識別] [取得設定]
  metaIdentity(t);
  metaSettings(t);

  // [取得実績]
  tbPrintf(t, "t_start_us,%llu\n", (unsigned long long)gStats.t_start_us);
  tbPrintf(t, "t_end_us,%llu\n",   (unsigned long long)gStats.t_end_us);
  tbPrintf(t, "record_duration_s,%.3f\n", rec_s);
  tbPrintf(t, "n_samples,%lu\n",   (unsigned long)gStats.n_samples);
  tbPrintf(t, "n_acquired,%lu\n",  (unsigned long)gStats.n_acquired);
  tbPrintf(t, "n_rows_written,%lu\n", (unsigned long)gStats.n_rows_written);
  if (gStats.n_rows_written > 0)
    tbPrintf(t, "last_sample_index,%lu\n", (unsigned long)gStats.last_sample_index);
  else
    tbPrintf(t, "last_sample_index,\n");
  tbPrintf(t, "fs_effective_hz,%.4f\n", fs_eff);
  tbPrintf(t, "fs_error_percent,%.3f\n", fs_err);
  tbPrintf(t, "fifo_overflow_count,%lu\n", (unsigned long)gStats.fifo_overflow_count);
  tbPrintf(t, "n_i2c_error,%lu\n", (unsigned long)gStats.n_i2c_error);  // G-2
  // C-6: オーバーフロー時、失われた数は原理的に不明（第11.2.2章-1）
  if (gStats.fifo_overflow_count > 0 || gStats.n_i2c_error > 0) tbPrintf(t, "n_dropped,unknown\n");
  else tbPrintf(t, "n_dropped,%lu\n", (unsigned long)gStats.n_dropped_queue);
  tbPrintf(t, "n_dropped_queue,%lu\n",   (unsigned long)gStats.n_dropped_queue);
  tbPrintf(t, "n_fifolog_dropped,%lu\n", (unsigned long)gStats.n_fifolog_dropped);
  tbPrintf(t, "n_event_dropped,%lu\n",   (unsigned long)gStats.n_event_dropped);
  tbPrintf(t, "n_format_fail,%lu\n",     (unsigned long)gStats.n_format_fail);
  tbPrintf(t, "read_count,%lu\n",  (unsigned long)gStats.read_count);
  tbPrintf(t, "read_interval_max_ms,%lu\n", (unsigned long)gStats.read_interval_max_ms);
  tbPrintf(t, "read_interval_limit_ms,%d\n", READ_INTERVAL_LIMIT_MS);
  tbPrintf(t, "max_fifo_samples,%lu\n", (unsigned long)gStats.max_fifo_samples);
  tbPrintf(t, "fifo_capacity_samples,%d\n", FIFO_CAPACITY_SAMPLES);
  tbPrintf(t, "n_clip,%lu\n",      (unsigned long)gStats.n_clip);
  tbPrintf(t, "clip_rate,%.4f\n",  clip_rate);

  // [SD 書き込み検証]（H-5）。actual が空欄 = 読み直せなかった
  tbPrintf(t, "data_bytes_expected,%lu\n",  (unsigned long)sdD.expected);
  if (sdD.sizeKnown) tbPrintf(t, "data_bytes_actual,%lu\n", (unsigned long)sdD.actual);
  else               tbPrintf(t, "data_bytes_actual,\n");
  tbPrintf(t, "fifo_bytes_expected,%lu\n",  (unsigned long)sdF.expected);
  if (sdF.sizeKnown) tbPrintf(t, "fifo_bytes_actual,%lu\n", (unsigned long)sdF.actual);
  else               tbPrintf(t, "fifo_bytes_actual,\n");
  tbPrintf(t, "event_bytes_expected,%lu\n", (unsigned long)sdE.expected);
  if (sdE.sizeKnown) tbPrintf(t, "event_bytes_actual,%lu\n", (unsigned long)sdE.actual);
  else               tbPrintf(t, "event_bytes_actual,\n");
  tbPrintf(t, "sd_write_fail_count,%lu\n",
           (unsigned long)(sdD.fail + sdF.fail + sdE.fail));

  // [取り付け姿勢]（第12.4章）
  // C-1: キャリブレーション無効時は値を捏造せず空欄にする（第12.2.1章）
  if (gGravity.valid) {
    tbPrintf(t, "gravity_x,%.4f\n",      gGravity.gx);
    tbPrintf(t, "gravity_y,%.4f\n",      gGravity.gy);
    tbPrintf(t, "gravity_z,%.4f\n",      gGravity.gz);
    tbPrintf(t, "gravity_norm,%.4f\n",   gGravity.norm);
    tbPrintf(t, "tilt_angle_deg,%.2f\n", gGravity.tilt_deg);
    tbPrintf(t, "gravity_norm_warn,%s\n", gGravity.norm_warn ? "true" : "false");
  } else {
    tbPrintf(t, "gravity_x,\n");
    tbPrintf(t, "gravity_y,\n");
    tbPrintf(t, "gravity_z,\n");
    tbPrintf(t, "gravity_norm,\n");
    tbPrintf(t, "tilt_angle_deg,\n");      // 欠測。0 を書かない
    tbPrintf(t, "gravity_norm_warn,\n");
  }
  tbPrintf(t, "calib_n_samples,%lu\n", (unsigned long)gGravity.n);
  tbPrintf(t, "calib_valid,%s\n", gGravity.valid ? "true" : "false");
  tbPrintf(t, "theta_range,\n");           // 第44.2.3章：PC側解析で付与

  // [自動受入判定]（第11.2.3章）
  tbPrintf(t, "accept_overflow,%s\n",      ok_ovf  ? "PASS" : "FAIL");
  tbPrintf(t, "accept_i2c,%s\n",           ok_i2c  ? "PASS" : "FAIL");   // G-2
  tbPrintf(t, "accept_dropped,%s\n",       ok_drop ? "PASS" : "FAIL");
  tbPrintf(t, "accept_fs,%s\n",            ok_fs   ? "PASS" : "FAIL");
  tbPrintf(t, "accept_read_interval,%s\n", ok_read ? "PASS" : "FAIL");
  tbPrintf(t, "accept_clip,%s\n",          ok_clip ? "PASS" : "FAIL");
  tbPrintf(t, "accept_rows,%s\n",          ok_rows ? "PASS" : "FAIL");
  tbPrintf(t, "accept_fifolog,%s\n",       ok_flog ? "PASS" : "FAIL");
  tbPrintf(t, "accept_sd,%s\n",            ok_sd   ? "PASS" : "FAIL");   // H-5
  tbPrintf(t, "accept_tilt,%s\n",          ok_tilt ? "PASS" : "FAIL");
  tbPrintf(t, "tilt_is_acceptance,%d\n",   TILT_IS_ACCEPTANCE);
  tbPrintf(t, "excluded,%s\n",             accepted ? "false" : "true");
  tbPrintf(t, "excluded_reason,%s\n",      reason);

  // [走行条件]（H-2）
  metaConditions(t);

  bool metaOk;
  xSemaphoreTake(mtxFile, portMAX_DELAY);
  metaOk = metaCommit(t);
  xSemaphoreGive(mtxFile);

  // シリアル・BLE への要約（第59.3章）
  char tiltStr[16];
  if (gGravity.valid) snprintf(tiltStr, sizeof(tiltStr), "%.1fdeg", gGravity.tilt_deg);
  else                snprintf(tiltStr, sizeof(tiltStr), "NA");

  char sum[384];
  snprintf(sum, sizeof(sum),
    "%s n=%lu rec=%.1fs fs_eff=%.2fHz(%+.2f%%) ovf=%lu i2c=%lu drop=%lu flog=%lu "
    "sd=%s clip=%.4f%% read_max=%lums tilt=%s label=%s -> %s%s%s",
    gRunId, (unsigned long)gStats.n_acquired, rec_s, fs_eff, fs_err,
    (unsigned long)gStats.fifo_overflow_count,
    (unsigned long)gStats.n_i2c_error,
    (unsigned long)gStats.n_dropped_queue,
    (unsigned long)gStats.n_fifolog_dropped,
    ok_sd ? "OK" : "NG", clip_rate,
    (unsigned long)gStats.read_interval_max_ms, tiltStr, labelStr(gLabel),
    accepted ? "ACCEPT" : "REJECT:", accepted ? "" : rcode,
    metaOk ? "" : " META_WRITE_FAILED");
  Serial.println(sum);
  if (!accepted) Serial.printf("[JUDGE] excluded_reason = %s\n", reason);

  // G-3: 長文は DETAIL（Read）、STATUS の notify は 20 byte 以内の短文
  if (pDetailChar) pDetailChar->setValue((const char *)sum);
  if (!metaOk) {
    Serial.println("[SD] *** メタデータを書けませんでした。この走行は再走行してください ***");
    bleStatus("ERROR:SD_META");
    return;
  }
  char st[STATUS_MAX_LEN + 1];
  if (accepted) snprintf(st, sizeof(st), "ACCEPT");
  else          snprintf(st, sizeof(st), "REJECT:%s", rcode);
  bleStatus(st);
}

/* =====================================================================
 *  測定の開始・終了（第59.2章）
 * ===================================================================== */

// 呼び出し側（cmdStart）で、待機中であること・run_id の文字・必須項目を確認し、
// gRunCond / gLabel を確定させてから呼ぶこと。
static bool startRun(const char *runId) {
  strncpy(gRunIdReq, runId, sizeof(gRunIdReq) - 1);
  gRunIdReq[sizeof(gRunIdReq) - 1] = '\0';

  memset(&gStats, 0, sizeof(gStats));
  memset(&gGravity, 0, sizeof(gGravity));
  gCalibSum[0] = gCalibSum[1] = gCalibSum[2] = 0;
  gCalibN = 0;
  gCalibI2cError = false;
  gLastReadUs = 0;

  xQueueReset(qSamples);
  xQueueReset(qFifoLog);
  xQueueReset(qEvents);

  // A-3: バッファとファイルはミューテックス下で初期化
  xSemaphoreTake(mtxFile, portMAX_DELAY);
  gWriteLen = 0;
  gFifoLen  = 0;
  gEventLen = 0;
  gEventId  = 0;
  gAcqIndex = 0;
  memset(gSdStat, 0, sizeof(gSdStat));          // H-5
  gSdChecked = false;

  ensureDir("/data");
  ensureDir("/fifo");
  ensureDir("/event");
  ensureDir("/meta");

  char id[32];
  strncpy(id, runId, sizeof(id) - 1);
  id[sizeof(id) - 1] = '\0';
  bool dup = false;
  const bool idOk   = resolveRunId(id, sizeof(id), &dup);   // H-4
  bool       opened = false;
  bool       metaOk = false;
  if (idOk) {
    strncpy(gRunId, id, sizeof(gRunId) - 1);
    gRunId[sizeof(gRunId) - 1] = '\0';
    gRunIdDup = dup;
    opened = openRunFiles();                                 // G-7
    if (opened) {
      metaOk = writeProvisionalMeta();                       // H-6
      if (!metaOk) closeRunFiles();
    }
  }
  xSemaphoreGive(mtxFile);

  if (!idOk)   { bleStatus("ERROR:RUNID_FULL"); return false; }
  if (!opened) { bleStatus("ERROR:SD_OPEN");    return false; }
  if (!metaOk) {
    Serial.println("[SD] 仮メタデータを書けません。測定を開始しません");
    bleStatus("ERROR:SD_META");
    return false;
  }

  // A-2: FIFO操作の間はサンプラを止める
  gFifoBusy = true;
  delay(FIFO_READ_PERIOD_MS + 20);        // 進行中の drainFifo() の完了を待つ
  if (!mpuFifoReset(nullptr)) {
    gStats.n_i2c_error++;                 // G-2
    gCalibI2cError = true;
  }
  gCalibStartUs = (uint64_t)esp_timer_get_time();
  gState = ST_CALIB;
  gFifoBusy = false;

  Serial.printf("[CMD] %s : 静止キャリブレーション開始（%d ms 動かさないでください）\n",
                gRunId, CALIB_DURATION_MS);
  if (pDetailChar) {
    char d[64];
    snprintf(d, sizeof(d), "RUNNING %s%s", gRunId, gRunIdDup ? " (DUP)" : "");
    pDetailChar->setValue((const char *)d);
  }
  bleStatus(gRunIdDup ? "CALIB:DUP" : "CALIB");
  return true;
}

static void finishCalibration() {
  if (gCalibI2cError) {
    // G-2: I2C が失敗した区間の平均は信用できない（値を捏造しない、C-1 と同じ扱い）
    Serial.println("[CALIB] キャリブ中に I2C 失敗。姿勢は欠測として記録します");
    gGravity.valid = false;
    gGravity.n = gCalibN;
  } else if (gCalibN < CALIB_MIN_SAMPLES) {
    // C-1: 第12.2.1章「無効とし tilt_angle_deg を欠測として記録する（値を捏造しない）」
    Serial.printf("[CALIB] サンプル不足 (%lu < %d)。姿勢は欠測として記録します\n",
                  (unsigned long)gCalibN, CALIB_MIN_SAMPLES);
    gGravity.valid = false;
    gGravity.n = gCalibN;
  } else {
    float mx = (float)gCalibSum[0] / gCalibN / ACCEL_LSB_PER_G * GRAVITY;
    float my = (float)gCalibSum[1] / gCalibN / ACCEL_LSB_PER_G * GRAVITY;
    float mz = (float)gCalibSum[2] / gCalibN / ACCEL_LSB_PER_G * GRAVITY;
    float nn = sqrtf(mx * mx + my * my + mz * mz);

    gGravity.gx = mx; gGravity.gy = my; gGravity.gz = mz;
    gGravity.norm = nn;
    gGravity.tilt_deg = (nn > 0.1f)
                      ? acosf(fabsf(mz) / nn) * 180.0f / PI : 0.0f;
    gGravity.n = gCalibN;
    gGravity.valid = true;

    // C-2: 第12.2.1章 手順4
    gGravity.norm_warn = (fabsf(nn - GRAVITY) > GRAVITY * CALIB_G_TOL);
    if (gGravity.norm_warn) {
      Serial.printf("[CALIB] *** |g|=%.3f が 9.807 ±%.0f%% を外れています。"
                    "静止していたか、センサに異常がないか確認してください ***\n",
                    nn, CALIB_G_TOL * 100.0f);
    }

    Serial.printf("[CALIB] g=(%.3f, %.3f, %.3f) |g|=%.3f tilt=%.1f deg  %s\n",
                  mx, my, mz, nn, gGravity.tilt_deg,
                  (gGravity.tilt_deg <= TILT_LIMIT_DEG)
                    ? "OK" : "*** 15度超過（第12章違反）***");
  }

  // ------------------------------------------------------------------
  // A-2: ここが sample_index = 0 の基準時刻を決める最重要区間。
  //      サンプラを完全に止めてから FIFO をリセットし、
  //      ST_LOGGING へ遷移し終えてから再開する。
  // ------------------------------------------------------------------
  gFifoBusy = true;
  delay(FIFO_READ_PERIOD_MS + 20);        // 進行中の drainFifo() の完了を待つ

  // C-5: キャリブ区間の読み出し実績を持ち越さない。
  //      G-2: n_i2c_error は意図的に持ち越す（I2C が不安定な走行は不合格にする）。
  gStats.read_count = 0;
  gStats.max_fifo_samples = 0;
  gStats.read_interval_max_ms = 0;
  gStats.fifo_overflow_count = 0;
  gLastReadUs = 0;

  // E-1: sample_index = 0 は「このFIFOリセット直後の最初のサンプル」。
  gAcqIndex = 0;

  uint64_t t0 = 0;
  if (!mpuFifoReset(&t0)) gStats.n_i2c_error++;   // G-2: 基準時刻が保証されない
  gStats.t_start_us = t0;                  // 第11.2章：これがサンプル0の基準
  gStats.t_end_us   = gStats.t_start_us;
  gState = ST_LOGGING;
  gFifoBusy = false;

  Serial.println("[CMD] 測定開始");
  // G-3: 漕ぎ出してよい合図。異常はここで知らせる（20 byte 以内、重要な順に1つ）
  //      ラベルの警告はメタ（label_check）と DETAIL にも残る（H-3）
  if (!gGravity.valid)              bleStatus("LOGGING:CALIB_NG");
  else if (gGravity.norm_warn)      bleStatus("LOGGING:G_WARN");
  else if (gLabel == LABEL_CHECK)   bleStatus("LOGGING:LABEL_CHK");
  else                              bleStatus("LOGGING");
}

static void stopLogging() {
  if (gState != ST_LOGGING) return;

  // ------------------------------------------------------------------
  // F-2: FIFOの最終回収。
  //      サンプラを止め、進行中の drainFifo() の完了を待ってから、
  //      まだ ST_LOGGING のうちに自分で1回だけ読み出す。
  // ------------------------------------------------------------------
  gFifoBusy = true;
  delay(FIFO_READ_PERIOD_MS + 20);
  drainFifo();

  gState = ST_FINALIZE;

  // キューに残ったデータを書込タスクが処理し切るのを待つ
  delay(300);
  uint32_t guard = 0;
  while ((uxQueueMessagesWaiting(qSamples) > 0 ||
          uxQueueMessagesWaiting(qFifoLog) > 0 ||
          uxQueueMessagesWaiting(qEvents)  > 0) && guard++ < 250) {
    delay(20);
  }

  // A-3: 残りを自分で吸い出してから閉じ、H-5 のサイズ照合を行う。
  xSemaphoreTake(mtxFile, portMAX_DELAY);
  drainQueuesToBuf();
  flushWriteBuf(true);
  closeRunFiles();
  verifySdFiles();
  xSemaphoreGive(mtxFile);

  writeMetadata();
  gState = ST_IDLE;
  gFifoBusy = false;
}

/* =====================================================================
 *  BLE コマンド（第59.3章、H-2・H-9）
 *  コールバックではキューに積むだけ。SD/I2C はここで触らない。
 *  以下の cmd* はすべてメインループ（loop タスク）から呼ばれる。
 * ===================================================================== */

class CmdCallback : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    auto raw = c->getValue();          // core 2.x: std::string / 3.x: String
    Command cmd;
    const size_t n = raw.length();
    if (n >= sizeof(cmd.text)) {       // H-9: 黙って切り詰めない
      strncpy(cmd.text, CMD_TOO_LONG, sizeof(cmd.text) - 1);
      cmd.text[sizeof(cmd.text) - 1] = '\0';
    } else {
      memcpy(cmd.text, raw.c_str(), n);
      cmd.text[n] = '\0';
    }
    if (xQueueSend(qCommands, &cmd, 0) != pdTRUE) gCmdDropped = gCmdDropped + 1;
  }
};

// SET:<キー>=<値>（待機中のみ）
static void cmdSet(const char *arg) {
  if (gState != ST_IDLE) { bleStatus("BUSY"); return; }
  int id = -1;
  const SetResult r = condApplySet(gCond, arg, &id);
  if (r == SET_BAD_KEY) { bleStatus("ERROR:BAD_KEY"); return; }
  if (r == SET_BAD_VAL) {
    Serial.printf("[SET] %s の値が不正です（範囲・文字・桁数を確認）\n", KEYS[id].key);
    bleStatus("ERROR:BAD_VAL");
    return;
  }
  // 受理した値をそのまま返す（手入力でも確認できる）。最長 OK:MOUNT=xxxxxxxxxx = 20 byte
  char st[STATUS_MAX_LEN + 1];
  snprintf(st, sizeof(st), "OK:%s=%s", KEYS[id].key, gCond.val[id]);
  Serial.printf("[SET] %s = %s\n", KEYS[id].meta, gCond.val[id]);
  bleStatus(st);
}

// CLEAR（待機中のみ）
static void cmdClear() {
  if (gState != ST_IDLE) { bleStatus("BUSY"); return; }
  condClear(gCond);
  Serial.println("[SET] 走行条件をすべて消去しました");
  bleStatus("OK:CLEARED");
}

// START[:<run_id>]
static void cmdStart(const char *arg) {
  if (gState != ST_IDLE) {
    Serial.println("[CMD] 測定中です");
    bleStatus("BUSY");
    return;
  }

  // run_id の文字を確認（H-4）
  const bool hasId = (arg && *arg);
  if (hasId && !runIdValid(arg)) {
    Serial.printf("[CMD] run_id \"%s\" は使えません（英数字・_・- で %d 文字以内）\n",
                  arg, RUNID_MAX_LEN);
    bleStatus("ERROR:BAD_RUNID");
    return;
  }

  // 必須項目（H-2）。欠けていれば開始しない。送信済みの値は保持する
  const int miss = condMissing(gCond);
  if (miss >= 0) {
    char st[STATUS_MAX_LEN + 1];
    snprintf(st, sizeof(st), "ERROR:NEED_%s", KEYS[miss].key);
    Serial.printf("[CMD] %s（%s）が未入力のため開始しません\n", KEYS[miss].key, KEYS[miss].meta);
    bleStatus(st);
    return;
  }

  char runId[32];
  if (hasId) {
    strncpy(runId, arg, sizeof(runId) - 1);
    runId[sizeof(runId) - 1] = '\0';
  } else {
    static uint32_t autoNo = 0;
    snprintf(runId, sizeof(runId), "RUN_%05lu", (unsigned long)++autoNo);
  }

  // 走行条件を確定する。MOTION 省略時は RIDE として記録する
  gRunCond = gCond;
  if (!gRunCond.has[K_MOTION]) {
    strncpy(gRunCond.val[K_MOTION], "RIDE", COND_VAL_LEN - 1);
    gRunCond.has[K_MOTION] = true;
  }
  gLabel = condLabelCheck(gRunCond);                          // H-3

  if (startRun(runId)) {
    condClear(gCond);                    // 前回値を持ち越さない
    if (gLabel == LABEL_CHECK) {
      Serial.printf("[LABEL] tire_state=%s に対し pressure_kpa=%s は目安範囲の外です"
                    "（記録は続行、label_check=CHECK）\n",
                    gRunCond.val[K_STATE], gRunCond.val[K_PRESS]);
    }
  } else {
    condClear(gRunCond);                 // 開始できなかった。受信中の値は残す（再 START 可）
    gLabel = LABEL_NA;
  }
}

static void handleCommand(const char *rawText) {
  char buf[CMD_TEXT_LEN];
  strncpy(buf, rawText, sizeof(buf) - 1);
  buf[sizeof(buf) - 1] = '\0';

  if (strcmp(buf, CMD_TOO_LONG) == 0) {
    Serial.printf("[BLE] コマンドが長すぎます（%d byte 以上）\n", CMD_TEXT_LEN);
    bleStatus("ERROR:TOO_LONG");
    return;
  }

  char *text = trimInPlace(buf);
  Serial.printf("[BLE] %s\n", text);

  // 動詞と引数に分ける（例 "SET:PRESS=50" → "SET" と "PRESS=50"）
  char *arg = nullptr;
  char *colon = strchr(text, ':');
  if (colon) {
    *colon = '\0';
    arg = trimInPlace(colon + 1);
  }

  if      (eqNoCase(text, "SET"))   cmdSet(arg);
  else if (eqNoCase(text, "START")) cmdStart(arg);
  else if (eqNoCase(text, "STOP"))  stopLogging();
  else if (eqNoCase(text, "CLEAR")) cmdClear();
  else                              bleStatus("ERROR:BAD_CMD");
}

/* =====================================================================
 *  setup / loop
 * ===================================================================== */

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\n=== Vibration Logger (SPEC v4) " FIRMWARE_VERSION " ===");
  buildConfigId();
  condClear(gCond);
  condClear(gRunCond);
  Serial.printf("[CFG] firmware_version = %s\n", FIRMWARE_VERSION);
  Serial.printf("[CFG] config_id        = %s\n", gConfigId);
  Serial.printf("[CFG] accel_range      = %s (AFS_SEL=%d)\n", AFS_RANGE_STR, AFS_SEL);
  Serial.printf("[CFG] experiment_phase = %d  (tilt=%d)\n", EXPERIMENT_PHASE, TILT_IS_ACCEPTANCE);

  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);

  // I2C 400 kHz（FIFOバースト読み出しに必須、第10.7章）
  Wire.begin(I2C_SDA, I2C_SCL);
  Wire.setClock(I2C_CLOCK_HZ);

  if (!mpuInit()) {
    Serial.println("[FATAL] MPU6050 初期化／読み戻し検証に失敗（第10.8章：測定を開始しない）");
    while (1) { digitalWrite(LED_PIN, !digitalRead(LED_PIN)); delay(100); }
  }

  // D-2: 20 MHz で失敗するカード・配線があるため 4 MHz へフォールバック
  bool sdOk = SD.begin(SD_CS, SPI, 20000000);
  if (!sdOk) {
    Serial.println("[SD] 20 MHz で初期化失敗。4 MHz で再試行します");
    sdOk = SD.begin(SD_CS, SPI, 4000000);
  }
  if (!sdOk) {
    Serial.println("[FATAL] SDカード初期化失敗");
    while (1) { digitalWrite(LED_PIN, !digitalRead(LED_PIN)); delay(500); }
  }
  Serial.println("[SD] OK");

  qSamples  = xQueueCreate(SAMPLE_QUEUE_LEN,  sizeof(RawSample));
  qFifoLog  = xQueueCreate(FIFOLOG_QUEUE_LEN, sizeof(FifoLog));
  qEvents   = xQueueCreate(EVENT_QUEUE_LEN,   sizeof(Event));
  qCommands = xQueueCreate(CMD_QUEUE_LEN,     sizeof(Command));
  semTimer  = xSemaphoreCreateBinary();
  mtxFile   = xSemaphoreCreateMutex();
  if (!qSamples || !qFifoLog || !qEvents || !qCommands || !semTimer || !mtxFile) {
    Serial.println("[FATAL] メモリ確保失敗");
    while (1) delay(1000);
  }

  // 取得は Core 1、書き込みは Core 0（BLE/Wi-Fiと分離する、第59.1.1章）
  xTaskCreatePinnedToCore(taskSampler, "sampler", 4096, nullptr, 5, nullptr, 1);
  xTaskCreatePinnedToCore(taskWriter,  "writer",  8192, nullptr, 3, nullptr, 0);

  timerSetup();

  // BLE
  BLEDevice::init("ESP32_Vibration");
  BLEServer *server = BLEDevice::createServer();
  BLEService *service = server->createService(SERVICE_UUID);

  BLECharacteristic *cmdChar = service->createCharacteristic(
      CHAR_CMD_UUID, BLECharacteristic::PROPERTY_WRITE);
  cmdChar->setCallbacks(new CmdCallback());

  pStatusChar = service->createCharacteristic(
      CHAR_STATUS_UUID,
      BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
    #ifdef HAVE_BLE2902
      if (pStatusChar->getDescriptorByUUID(BLEUUID((uint16_t)0x2902)) == nullptr) {
        pStatusChar->addDescriptor(new BLE2902());   // D-1: これが無いと notify が飛ばない
      }
    #endif
  pStatusChar->setValue("IDLE");

  // G-3: 走行要約（長文）は Read で読む
  pDetailChar = service->createCharacteristic(
      CHAR_DETAIL_UUID, BLECharacteristic::PROPERTY_READ);
  pDetailChar->setValue("NO_RUN_YET");

  service->start();
  BLEDevice::getAdvertising()->start();
  Serial.println("[BLE] Ready  ->  SET:<KEY>=<VALUE> ... / START:S_FLAT_001 / STOP / CLEAR");
  Serial.println("[BLE] 走行条件のキー（通信キー -> 記録名）:");
  for (int i = 0; i < K_COUNT; i++) {
    Serial.printf("        %-6s -> %s\n", KEYS[i].key, KEYS[i].meta);
  }
  Serial.println("[BLE] 必須: RIDE(省略時)=SESS,PRESS,SURF,STATE / STILL,PUSH=SESS");
}

void loop() {
  // コマンド処理（BLEコールバックからキュー経由で受ける）。溜まった分をまとめて処理する
  Command cmd;
  while (xQueueReceive(qCommands, &cmd, 0) == pdTRUE) {
    handleCommand(cmd.text);
  }

  // H-9: キュー溢れで取りこぼしたコマンドがあれば知らせる
  static uint32_t cmdDroppedSeen = 0;
  if (gCmdDropped != cmdDroppedSeen) {
    cmdDroppedSeen = gCmdDropped;
    Serial.println("[BLE] *** コマンドを取りこぼしました。応答を確認して再送してください ***");
    bleStatus("ERROR:CMD_DROP");
  }

  // キャリブレーション終了判定
  if (gState == ST_CALIB &&
      (uint64_t)esp_timer_get_time() - gCalibStartUs >= CALIB_DURATION_MS * 1000ULL) {
    finishCalibration();
  }

  // LED : 記録中は点滅、キャリブ中は点灯、待機は消灯（第59.2章）
  static uint32_t ledMs = 0;
  if (gState == ST_LOGGING) {
    if (millis() - ledMs > 300) { ledMs = millis(); digitalWrite(LED_PIN, !digitalRead(LED_PIN)); }
  } else if (gState == ST_CALIB) {
    digitalWrite(LED_PIN, HIGH);
  } else {
    digitalWrite(LED_PIN, LOW);
  }

  // 進捗表示は1秒に1回だけ（第10.4.2章：毎サンプル出力の禁止）
  static uint32_t logMs = 0;
  if (gState == ST_LOGGING && millis() - logMs > 1000) {
    logMs = millis();
    double el = (gStats.t_end_us - gStats.t_start_us) / 1e6;
    Serial.printf("  t=%5.1fs acq=%6lu rows=%6lu fs=%6.2fHz q=%3u "
                  "ovf=%lu i2c=%lu drop=%lu flog=%lu clip=%lu\n",
                  el, (unsigned long)gStats.n_acquired,
                  (unsigned long)gStats.n_rows_written,
                  el > 0 ? gStats.n_acquired / el : 0.0,
                  (unsigned)uxQueueMessagesWaiting(qSamples),
                  (unsigned long)gStats.fifo_overflow_count,
                  (unsigned long)gStats.n_i2c_error,
                  (unsigned long)gStats.n_dropped_queue,
                  (unsigned long)gStats.n_fifolog_dropped,
                  (unsigned long)gStats.n_clip);
  }

  delay(5);
}
