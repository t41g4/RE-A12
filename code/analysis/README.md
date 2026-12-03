# 解析プログラム vibana（T21）

更新日：2026-12-04
前提資料：22 検知アルゴリズム仕様書（0.2 草案。2〜9章）、12 データセット仕様書（0.2 草案。2章）、08 PoC計画書（0.2 草案）

重度パンク検知 PoC で、データ取得用ファーム v4.2.0 の生データを PC で解析するプログラム。T21（#22）で作った。
計算の中身は **資料22 の2〜9章どおり** にしてある。式を変えるときは、先に資料22 を直してから、ここを直す。

- このプログラムは **閾値を決める道具** で、閾値の値は決めない。値は T18（`T_move`）・T22（`B*`）・T23（`T*`・`k`）で決める（資料22 8.1・11章）。
- 実験データは RE-A12 に置かない（T09 作業記録 4.2、ADR-015）。Google Drive の `raw/` を読み、結果は `processed/` に書く。

## 準備とテスト

```bash
cd code/analysis
pip install -r requirements.txt
python -m pytest tests            # 資料22 9章の No.1〜11 を含む単体テスト
```

テストは合成データ（`SYNTH_`）を一時フォルダに作って行う。合成データは閾値決めにも評価にも使わない（資料08 6章 P4）。

## 使い方（コマンド）

`RAW` は Google Drive の `raw/`（`raw/<session_id>/{data,meta,fifo,event}/`）。`--out` は `processed/<作った日>_<内容>_<コミットの短いID>` にする（T09 作業記録 6.2）。出力先には、どのコミットで何を指定したかを `run_info.json` に残す。

| コマンド | すること | 使う作業 |
|---|---|---|
| `python -m vibana inventory RAW --out OUT` | 記録の一覧。解析窓（`T_head` 〜 `T_head`＋50秒）に届くか、メタのない生データ、セッションをまたぐ run_id の重複 | T21（K-046・K-026） |
| `python -m vibana waveform RAW --out OUT --plot` | 走行ごとの1秒ごとの揺れの強さ（`a_v` の RMS）と図。点線が解析窓。`T_head` を決めるのに使う | T21（K-046） |
| `python -m vibana features RAW --out OUT [--signal a_v\|ax] [--t-head 5] [--t-move X]` | 区間ごとの PSD（bin 1〜62）と全範囲の強さ `A_5s(B_all)`。走行ごとの品質の値 | T22・T23 |
| `python -m vibana still-push RAW --out OUT --plot [--with-ride]` | 静止・押し歩きの `A_5s(B_all)` を `a_v` と `ax` の両方で出し、99 パーセンタイルと状態ごとの分布を書く | T18 |

共通の指定：`--t-head`（解析窓の始まり、既定 5 秒【仮】）、`--n-segments`（区間の数、既定 10【仮】）、`--trim`（静止・押し歩きで両端から除く秒数、既定 5）、`--allow-synth`（合成データも計算する。確かめ用）。

### 出力

| ファイル | 中身 |
|---|---|
| `inventory.csv` | 1行1記録。`pc_reason`（解析で除く理由）、`reaches_window`、`spare_after_window_s`、`run_id_in_other_session` など |
| `runs.csv` | 1行1記録。ラベル（`tire_state`・`state_class`・`surface_type`）、`excluded`・`excluded_reason`、`n_segments`、品質の値（`g_run_norm`・`tilt_x_deg`・`tilt_run_deg`・`u_diff_deg`）、`u_x/u_y/u_z` |
| `segments.csv` | 1行1区間。`start_index`・`end_index`、`n_valid_subwindows`・`n_clip`、`excluded`・`excluded_reason`、`A_5s_all`・`L_5s_all`・`peak_freq_hz`、PSD `G_1`〜`G_62` |
| `still_push_summary.csv` | 信号ごと・動き/状態ごとの区間数と 99 パーセンタイル。`group = STILL+PUSH` の行が `T_move` の候補 |

除く理由（資料22 4.1）：ファームの理由（`clip_rate_exceeded` など）、`incomplete_run`、`config_mismatch`、`short_record`、`insufficient_segments`（走行）、`few_subwindows`・`not_moving`（区間）、`synthetic`（合成データ）、`no_data_file`・`bad_data_file`（生データがない・読めない）。

## T22・T23 で使うとき（ライブラリ）

```python
from pathlib import Path
from vibana.loader import discover_runs
from vibana.features import analyze_runs, band_levels, run_bin_profile
from vibana.evaluation import (strata_from_runs, nested_splits, bin_auc_profile,
                               levels_by_run, search_threshold_k, apply_threshold_k, rates)

run_df, seg_df = analyze_runs(discover_runs(Path("raw")), signal="a_v", t_head=5.0, t_move=None)
ok = run_df[~run_df["excluded"]]
cls = dict(zip(ok["key"], ok["state_class"]))

for split in nested_splits(strata_from_runs(ok), n_outer=5, n_inner=4, seed=0):
    decide = seg_df[seg_df["key"].isin(split.decide_keys)]
    # B* の選び方（資料22 8.4）は【未定】。ここでは仮に帯域を1つ決め打ちする例
    band = (12, 22)
    lv = levels_by_run(decide, band_levels(decide, run_df, band))
    res = search_threshold_k(lv, cls)                 # 資料22 8.3
    test = seg_df[seg_df["key"].isin(split.test_keys)]
    y = apply_threshold_k(levels_by_run(test, band_levels(test, run_df, band)), res.threshold_db, res.k)
    print(split.fold, res.threshold_db, res.k, {k: str(v) for k, v in rates(y, cls).items()})
```

作業の記録（決めたこと・テストの結果・わかったこと）は `90_管理/T21_解析プログラム.md`。

- `run_bin_profile` と `bin_auc_profile` で、bin ごとの AUC（資料22 8.2 手順1）を出せる。決める側の走行だけで計算すること。
- 交差検証の外で全部の走行を使ってよいのは、報告用の図と、最後のリフィット（資料08 4章）だけ。

## 資料22 との対応

| モジュール | 資料22 |
|---|---|
| `constants.py` | 2.3 記号、4章・6章の【仮】の値 |
| `loader.py`・`acceptance.py` | 4.1 解析に使う走行、4.2 時刻 |
| `orient.py` | 3章 `a_v`・重力の向き・傾き |
| `segments.py` | 4.3 解析窓、4.4 区間、4.5 サブ窓、6.3 静止・押し歩き |
| `spectrum.py` | 4.5 Hann 窓、4.6 飽和、5.1 PSD、5.2 `A_5s`・`L_5s` |
| `decision.py` | 7章 区間と走行の判定 |
| `features.py` | 2.1 流れ、5.3〜5.5、6.1 走行中ゲート |
| `evaluation.py` | 8.2 bin ごとの AUC、8.3 T*・k の探索、資料08 4章の組分け・5.1 Wilson |
| `speed.py` | 5.5 `speed_mean_kmh`（形式は【未定】K-041） |

## まだ入っていないもの

- 周波数帯 `B*` の選び方（資料22 8.4、【未定】）。T22・T23 で足す。
- GPS のファイルの読み込み（形式が【未定】K-041）。計算だけ `speed.mean_speed_kmh` にある。
- 帯域比・サブ窓のばらつき・波高率（資料22 5.4。届かなかったときに 2.4.3 の順で足す、ADR-029）。
