// データ取得用ファーム vibration_logger の PC 用単体テスト（T14）
//
// ファームのソースのうち「// @@HOST_TEST_BEGIN」〜「// @@HOST_TEST_END」の区間
// （Arduino の機能を使わない、走行条件と run_id の検査）を取り出して、PC 上で確かめる。
// 期待する値は旧仕様書 PROJECT_SPEC 第5版 第43.1章・第44.2.2章・第44.2.4章・第59.3章による。
//
// 実行：sh run.sh（同じフォルダ）
// ファームのソースは書き換えない。取り出した区間は build/host_test_extract.h に書き出す。

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "host_test_extract.h"

static int g_fail = 0;
static int g_pass = 0;

#define CHECK(cond)                                                          \
  do {                                                                       \
    if (cond) {                                                              \
      g_pass++;                                                              \
    } else {                                                                 \
      g_fail++;                                                              \
      std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);            \
    }                                                                        \
  } while (0)

// SET の引数（"KEY=VALUE"）を1つ適用して、結果と正規化後の値を確かめる
static void expectSetOk(const char *arg, int key, const char *want) {
  CondSet c;
  condClear(c);
  int id = -1;
  const SetResult r = condApplySet(c, arg, &id);
  const bool ok = (r == SET_OK) && (id == key) && c.has[key] && std::strcmp(c.val[key], want) == 0;
  if (!ok) {
    std::printf("FAIL SET \"%s\": result=%d id=%d value=\"%s\" (want \"%s\")\n",
                arg, (int)r, id, c.has[key] ? c.val[key] : "", want);
    g_fail++;
  } else {
    g_pass++;
  }
}

static void expectSetBad(const char *arg, SetResult want) {
  CondSet c;
  condClear(c);
  int id = -1;
  const SetResult r = condApplySet(c, arg, &id);
  bool anyHas = false;
  for (int i = 0; i < K_COUNT; i++) anyHas = anyHas || c.has[i];
  if (r != want || anyHas) {
    std::printf("FAIL SET \"%s\": result=%d (want %d), stored=%d\n", arg, (int)r, (int)want, anyHas);
    g_fail++;
  } else {
    g_pass++;
  }
}

static CondSet condOf(const char *const *args, int n) {
  CondSet c;
  condClear(c);
  for (int i = 0; i < n; i++) condApplySet(c, args[i], nullptr);
  return c;
}

int main() {
  // --- キーの並び（第44.2.2章の表と同じ順） ---------------------------
  {
    static const char *const META[] = {
      "motion_state", "run_order", "session_id", "session_order", "vehicle_id",
      "rider_id", "tire_id", "tire_run_count", "tire_condition", "tire_state",
      "pressure_kpa", "surface_type", "sensor_position", "mount_reference_id", "axis",
      "distance_m", "rider_weight_kg", "temperature", "weather", "notes"};
    CHECK(K_COUNT == 20);
    for (int i = 0; i < K_COUNT; i++) CHECK(std::strcmp(KEYS[i].meta, META[i]) == 0);
    // キーは6文字以内（いちばん長い SET:MOUNT=xxxxxxxxxx が 20 byte に収まる、第59.3章）
    for (int i = 0; i < K_COUNT; i++) CHECK(std::strlen(KEYS[i].key) <= 6);
    CHECK(std::strlen("SET:MOUNT=") + COND_MAX_LEN == 20);
  }

  // --- 整数（ORDER・SORD・TRUN・PRESS） ---------------------------------
  expectSetOk("PRESS=50", K_PRESS, "50");
  expectSetOk("PRESS=050", K_PRESS, "50");          // 先頭の 0 を除く
  expectSetOk("press=0", K_PRESS, "0");             // キーは大文字・小文字を区別しない
  expectSetOk("PRESS=700", K_PRESS, "700");
  expectSetBad("PRESS=701", SET_BAD_VAL);           // 範囲外
  expectSetBad("PRESS=-1", SET_BAD_VAL);
  expectSetBad("PRESS=5.0", SET_BAD_VAL);           // 整数だけ
  expectSetBad("PRESS=", SET_BAD_VAL);
  expectSetOk("ORDER=1", K_ORDER, "1");
  expectSetBad("ORDER=0", SET_BAD_VAL);             // 1〜999
  expectSetBad("ORDER=1000", SET_BAD_VAL);
  expectSetOk("SORD=99", K_SORD, "99");
  expectSetBad("SORD=100", SET_BAD_VAL);
  expectSetOk("TRUN=0", K_TRUN, "0");

  // --- 選択肢（MOTION・TCOND・STATE・SURF・POS・AXIS・WX） ----------------
  expectSetOk("STATE=s", K_STATE, "S");             // 記録は大文字
  expectSetOk("SURF=flat", K_SURF, "FLAT");
  expectSetOk("MOTION=Still", K_MOTION, "STILL");
  expectSetOk("AXIS=x", K_AXIS, "X");
  expectSetOk("WX=CLOUDY", K_WX, "CLOUDY");
  expectSetBad("SURF=GRASS", SET_BAD_VAL);
  expectSetBad("STATE=SS", SET_BAD_VAL);
  expectSetBad("STATE=1", SET_BAD_VAL);

  // --- 文字列（SESS・VEH・RIDER・TIRE・MOUNT・NOTE） --------------------
  expectSetOk("SESS=1012A", K_SESS, "1012A");
  expectSetOk("NOTE=WET", K_NOTE, "WET");
  expectSetOk("MOUNT=abcdefghij", K_MOUNT, "abcdefghij");    // 10文字まで
  expectSetOk("VEH=bike-1.a_b", K_VEH, "bike-1.a_b");        // _ - . は使える
  expectSetBad("MOUNT=abcdefghijk", SET_BAD_VAL);            // 11文字
  expectSetBad("SESS=10,12", SET_BAD_VAL);                   // CSV を壊すカンマ
  expectSetBad("SESS=ab cd", SET_BAD_VAL);                   // 空白
  expectSetBad("NOTE=\xe6\xbf\xa1", SET_BAD_VAL);            // 日本語（UTF-8）

  // --- 小数1桁（DIST・WEIGHT・TEMP） ------------------------------------
  expectSetOk("TEMP=-5", K_TEMP, "-5");
  expectSetOk("TEMP=-0.5", K_TEMP, "-0.5");
  expectSetOk("TEMP=12.3", K_TEMP, "12.3");
  expectSetOk("TEMP=-0", K_TEMP, "0");               // "-0" は "0" にする
  expectSetOk("TEMP=50.0", K_TEMP, "50.0");
  expectSetBad("TEMP=50.1", SET_BAD_VAL);            // −20〜50
  expectSetBad("TEMP=-20.1", SET_BAD_VAL);
  expectSetBad("TEMP=12.34", SET_BAD_VAL);           // 小数は1桁まで
  expectSetBad("TEMP=.5", SET_BAD_VAL);
  expectSetBad("TEMP=5.", SET_BAD_VAL);
  expectSetOk("WEIGHT=65.5", K_WEIGHT, "65.5");
  expectSetBad("WEIGHT=19.9", SET_BAD_VAL);          // 20〜200
  expectSetOk("DIST=200", K_DIST, "200");
  expectSetBad("DIST=-1", SET_BAD_VAL);              // 下限が 0 なので負号は使えない

  // --- キーの間違い ------------------------------------------------------
  expectSetBad("FOO=1", SET_BAD_KEY);
  expectSetBad("PRESS", SET_BAD_VAL);                // = がない
  {
    // 失敗した SET は、それまでの値を変えない
    CondSet c;
    condClear(c);
    CHECK(condApplySet(c, "PRESS=50", nullptr) == SET_OK);
    CHECK(condApplySet(c, "PRESS=999", nullptr) == SET_BAD_VAL);
    CHECK(c.has[K_PRESS] && std::strcmp(c.val[K_PRESS], "50") == 0);
  }

  // --- START に必要な項目（RIDE：SESS・PRESS・SURF・STATE、STILL/PUSH：SESS） ---
  {
    CondSet c;
    condClear(c);
    CHECK(condMissing(c) == K_SESS);
    static const char *const a1[] = {"SESS=1012A"};
    c = condOf(a1, 1);
    CHECK(condMissing(c) == K_PRESS);              // MOTION 省略時は RIDE
    static const char *const a2[] = {"SESS=1012A", "PRESS=50"};
    c = condOf(a2, 2);
    CHECK(condMissing(c) == K_SURF);
    static const char *const a3[] = {"SESS=1012A", "PRESS=50", "SURF=FLAT"};
    c = condOf(a3, 3);
    CHECK(condMissing(c) == K_STATE);
    static const char *const a4[] = {"SESS=1012A", "PRESS=50", "SURF=FLAT", "STATE=S"};
    c = condOf(a4, 4);
    CHECK(condMissing(c) == -1);
    static const char *const a5[] = {"MOTION=STILL", "SESS=1012A"};
    c = condOf(a5, 2);
    CHECK(condMissing(c) == -1);
    static const char *const a6[] = {"MOTION=PUSH"};
    c = condOf(a6, 1);
    CHECK(condMissing(c) == K_SESS);
    static const char *const a7[] = {"MOTION=RIDE", "SESS=1012A"};
    c = condOf(a7, 2);
    CHECK(condMissing(c) == K_PRESS);
  }

  // --- ラベル整合チェック（第44.2.4章。範囲外は CHECK、記録は止めない） ---
  {
    struct Case { const char *state; const char *press; LabelCheck want; };
    static const Case cases[] = {
      {"STATE=S", "PRESS=0",   LABEL_OK},   {"STATE=S", "PRESS=50",  LABEL_OK},
      {"STATE=S", "PRESS=51",  LABEL_CHECK},
      {"STATE=M", "PRESS=100", LABEL_OK},   {"STATE=M", "PRESS=150", LABEL_OK},
      {"STATE=M", "PRESS=120", LABEL_OK},   {"STATE=M", "PRESS=160", LABEL_CHECK},
      {"STATE=L", "PRESS=200", LABEL_OK},   {"STATE=L", "PRESS=180", LABEL_CHECK},
      {"STATE=N", "PRESS=350", LABEL_OK},   {"STATE=N", "PRESS=401", LABEL_CHECK},
    };
    for (const Case &k : cases) {
      const char *args[] = {k.state, k.press};
      const CondSet c = condOf(args, 2);
      CHECK(condLabelCheck(c) == k.want);
    }
    static const char *const onlyState[] = {"STATE=S"};
    CHECK(condLabelCheck(condOf(onlyState, 1)) == LABEL_NA);
    static const char *const onlyPress[] = {"PRESS=50"};
    CHECK(condLabelCheck(condOf(onlyPress, 1)) == LABEL_NA);
    CHECK(std::strcmp(labelStr(LABEL_OK), "OK") == 0);
    CHECK(std::strcmp(labelStr(LABEL_CHECK), "CHECK") == 0);
    CHECK(std::strcmp(labelStr(LABEL_NA), "NA") == 0);
  }

  // --- run_id（第43.1章：英数字・_・-、1〜20文字） ------------------------
  CHECK(runIdValid("S_FLAT_001"));
  CHECK(runIdValid("STILL_001"));
  CHECK(runIdValid("a-b_C9"));
  CHECK(runIdValid("12345678901234567890"));       // 20文字
  CHECK(!runIdValid("123456789012345678901"));     // 21文字
  CHECK(!runIdValid(""));
  CHECK(!runIdValid("../x"));                      // フォルダの外へ出さない
  CHECK(!runIdValid("a/b"));
  CHECK(!runIdValid("a.b"));
  CHECK(!runIdValid("a b"));
  // _dup99 を付けても 32 byte の配列に収まる
  CHECK(RUNID_MAX_LEN + std::strlen("_dup99") + 1 <= 32);

  // --- コマンドの前処理（第59.3章：前後の空白・改行は無視、大文字・小文字は区別しない） ---
  {
    char s1[] = "  START:S_FLAT_001 \r\n";
    CHECK(std::strcmp(trimInPlace(s1), "START:S_FLAT_001") == 0);
    char s2[] = "\t\n";
    CHECK(std::strcmp(trimInPlace(s2), "") == 0);
    CHECK(eqNoCase("start", "START"));
    CHECK(eqNoCase("Stop", "STOP"));
    CHECK(!eqNoCase("STAR", "START"));
    CHECK(!eqNoCase("STARTX", "START"));
  }

  std::printf("%d passed, %d failed\n", g_pass, g_fail);
  return g_fail == 0 ? 0 : 1;
}
