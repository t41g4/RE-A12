"""読み込みから区間の表まで（資料22 4.1・5.4・5.5・6章）と、コマンドのテスト。

生成条件：重力 G0 を X 軸の向きに置き、鉛直の揺れとして 20 Hz の正弦波を足す（雑音なし、125 Hz）。
"""

from __future__ import annotations

import json

import numpy as np
import pandas as pd
import pytest

from conftest import gravity_plus, sine, write_run
from vibana.cli import main
from vibana.constants import CONFIG_ID
from vibana.evaluation import levels_by_run, search_threshold_k
from vibana.features import analyze_runs, band_levels, run_bin_profile, run_decisions
from vibana.loader import discover_runs, read_meta
from vibana.speed import mean_speed_kmh

N60 = 7500    # 60 秒


def ride(amp=1.0, n=N60, freq=20):
    return gravity_plus(sine(freq, amp, n))


def test_read_meta_skips_comments_and_header(raw):
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", ride())
    m = read_meta(raw / "1203A" / "meta" / "SYNTH_N_FLAT_001_meta.csv")
    assert m["status"] == "FINISHED" and m["config_id"] == CONFIG_ID
    assert "key" not in m and not any(k.startswith("#") for k in m)


@pytest.mark.parametrize(
    "meta, reason",
    [
        ({"status": "RUNNING"}, "incomplete_run"),
        ({"excluded": "true", "excluded_reason": "clip_rate_exceeded"}, "clip_rate_exceeded"),
        ({"config_id": "125.000_7_1_3_1_1_fifo_burst_v4.1.0"}, "config_mismatch"),
    ],
)
def test_record_reasons(raw, meta, reason):
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", ride(), meta)
    run_df, seg_df = analyze_runs(discover_runs(raw), allow_synth=True)
    assert run_df.loc[0, "excluded"] and run_df.loc[0, "excluded_reason"] == reason
    assert seg_df.empty


def test_synthetic_is_skipped_unless_allowed(raw):
    """合成データは、許したとき以外は計算しない（資料08 6章 P4）。"""
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", ride())
    run_df, _ = analyze_runs(discover_runs(raw))
    assert run_df.loc[0, "excluded_reason"] == "synthetic"


def test_missing_or_broken_data_file(raw):
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", ride())
    write_run(raw, "1203A", "SYNTH_N_FLAT_002", ride())
    (raw / "1203A" / "data" / "SYNTH_N_FLAT_001.csv").unlink()
    (raw / "1203A" / "data" / "SYNTH_N_FLAT_002.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    run_df, _ = analyze_runs(discover_runs(raw), allow_synth=True)
    assert list(run_df["excluded_reason"]) == ["no_data_file", "bad_data_file"]


def test_short_record(raw):
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", ride(n=6874))
    run_df, _ = analyze_runs(discover_runs(raw), allow_synth=True)
    assert run_df.loc[0, "excluded_reason"] == "short_record"


def test_still_push_window(raw):
    """静止・押し歩き：先頭と末尾の 5 秒を除いた全部を 5 秒の区間に（資料22 6.3）。
    2 分（15000 サンプル）→ 625〜14374 の 13750 サンプル → 区間 22 個（端数なし）。"""
    write_run(raw, "1203A", "SYNTH_STILL_001", ride(amp=0.01, n=15000), {"motion_state": "STILL", "tire_state": ""})
    run_df, seg_df = analyze_runs(discover_runs(raw), allow_synth=True)
    assert len(seg_df) == 22
    assert seg_df["start_index"].iloc[0] == 625
    assert seg_df["end_index"].iloc[-1] == 625 + 22 * 625 - 1
    assert not run_df.loc[0, "excluded"]           # 静止は区間の下限（6）を当てない


def test_gate_and_insufficient_segments(raw):
    """走行中ゲート：揺れの弱い区間は not_moving。残りが 6 未満なら insufficient_segments。"""
    vib = sine(20, 1.0, N60)
    vib[625 : 625 + 5 * 625] *= 0.001              # 最初の 5 区間はほぼ止まっている
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", gravity_plus(vib))
    vib2 = sine(20, 1.0, N60)
    vib2[625 : 625 + 3 * 625] *= 0.001             # 最初の 3 区間だけ
    write_run(raw, "1203A", "SYNTH_N_FLAT_002", gravity_plus(vib2))
    run_df, seg_df = analyze_runs(discover_runs(raw), t_move=0.1, allow_synth=True)
    r = run_df.set_index("run_id")
    assert r.loc["SYNTH_N_FLAT_001", "excluded_reason"] == "insufficient_segments"
    assert r.loc["SYNTH_N_FLAT_001", "n_segments"] == 5
    assert not r.loc["SYNTH_N_FLAT_002", "excluded"] and r.loc["SYNTH_N_FLAT_002", "n_segments"] == 7
    assert (seg_df["excluded_reason"] == "not_moving").sum() == 8


def test_quality_values(raw):
    """静止1秒の向き（メタ）と走行中の向きの差 u_diff_deg、X 軸基準の傾き tilt_x_deg。"""
    th = np.radians(12)
    acc = gravity_plus(sine(20, 1.0, N60), (np.cos(th), np.sin(th), 0.0))
    g = 9.80665
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", acc, gravity_static=(g, 0.0, 0.0))
    run_df, _ = analyze_runs(discover_runs(raw), allow_synth=True)
    row = run_df.loc[0]
    assert row["tilt_run_deg"] == pytest.approx(12.0, abs=0.01)
    assert row["tilt_x_deg"] == pytest.approx(0.0, abs=1e-6)
    assert row["u_diff_deg"] == pytest.approx(12.0, abs=0.01)
    assert not row["g_run_norm_flag"]


def test_band_levels_and_decisions_end_to_end(raw):
    """重度パンク（強い 20 Hz）と正常（弱い 20 Hz）で、帯域 18〜22 Hz の L_5s → T*・k → Y_run。"""
    for i in range(3):
        write_run(raw, "1203A", f"SYNTH_S_FLAT_{i:03d}", ride(amp=2.0 + 0.1 * i), {"tire_state": "S"})
        write_run(raw, "1203A", f"SYNTH_N_FLAT_{i:03d}", ride(amp=0.2 + 0.01 * i), {"tire_state": "N"})
    run_df, seg_df = analyze_runs(discover_runs(raw), allow_synth=True)
    lv = band_levels(seg_df, run_df, (18, 22))
    # A_5s = 振幅 / √2 → 振幅 2 なら 20·log10(√2) ≈ 3.01 dB
    first_s = seg_df.index[seg_df["run_id"] == "SYNTH_S_FLAT_000"][0]
    assert lv[first_s] == pytest.approx(3.01, abs=0.02)
    cls = dict(zip(run_df["key"], run_df["state_class"], strict=True))
    res = search_threshold_k(levels_by_run(seg_df, lv), cls)
    dec = run_decisions(seg_df, lv, res.threshold_db, res.k).set_index("key")
    for key, c in cls.items():
        assert dec.loc[key, "Y_run"] == (1 if c == "severe" else 0)
        assert dec.loc[key, "n_segments"] == 10
    prof = run_bin_profile(seg_df, run_df)
    assert prof.shape == (6, 62)
    assert int(prof.iloc[0].idxmax()) == 20


def test_cli_inventory_features_stillpush_waveform(raw, tmp_path, capsys):
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", ride(amp=0.3))
    write_run(raw, "1204A", "SYNTH_N_FLAT_001", ride(amp=0.3, n=6000))            # 同じ run_id・短い
    write_run(raw, "1204A", "SYNTH_STILL_001", ride(amp=0.01, n=15000), {"motion_state": "STILL", "tire_state": ""})
    write_run(raw, "1204A", "SYNTH_PUSH_001", ride(amp=0.05, n=15000), {"motion_state": "PUSH", "tire_state": "S"})
    (raw / "1204A" / "data" / "SYNTH_N_FLAT_009.csv").write_text("x\n", encoding="utf-8")   # メタのない生データ

    out = tmp_path / "inv"
    main(["inventory", str(raw), "--out", str(out), "--allow-synth"])
    inv = pd.read_csv(out / "inventory.csv")
    assert len(inv) == 4
    assert inv["run_id_in_other_session"].sum() == 2                       # K-026
    short = inv[(inv["run_id"] == "SYNTH_N_FLAT_001") & (inv["session_dir"] == "1204A")].iloc[0]
    assert not short["reaches_window"] and short["pc_reason"] == "short_record"
    assert len(pd.read_csv(out / "data_without_meta.csv")) == 1
    assert json.loads((out / "run_info.json").read_text(encoding="utf-8"))["command"] == "inventory"

    out2 = tmp_path / "feat"
    main(["features", str(raw), "--out", str(out2), "--allow-synth"])
    runs = pd.read_csv(out2 / "runs.csv")
    segs = pd.read_csv(out2 / "segments.csv")
    assert set(runs["excluded_reason"].fillna("")) == {"", "short_record"}
    assert "G_62" in segs.columns and len(segs) == 10 + 22 + 22

    out3 = tmp_path / "sp"
    main(["still-push", str(raw), "--out", str(out3), "--allow-synth"])
    sm = pd.read_csv(out3 / "still_push_summary.csv")
    both = sm[sm["group"] == "STILL+PUSH"].set_index("signal")
    assert set(both.index) == {"a_v", "ax"}
    assert both.loc["a_v", "n_segments"] == 44
    assert "PUSH/severe" in set(sm["group"])                                  # 状態ごとの押し歩き

    out4 = tmp_path / "wf"
    main(["waveform", str(raw), "--out", str(out4), "--plot", "--allow-synth"])
    wf = pd.read_csv(out4 / "waveform_rms_per_second.csv")
    assert set(wf["key"]) == {"1203A/SYNTH_N_FLAT_001", "1204A/SYNTH_N_FLAT_001"}
    assert len(list(out4.glob("waveform_*.png"))) == 2


def test_mean_speed():
    t = np.arange(0, 100, 1.0)
    v = np.where(t < 30, 5.0, 13.0)
    # サンプル0の時刻 = 20 秒、解析窓 5〜55 秒 → 25〜75 秒の平均
    s = mean_speed_kmh(t, v, t0_s=20.0, i0=625, i1=625 + 6250, fs_effective=125.0)
    assert s == pytest.approx((5 * 5 + 45 * 13) / 50)
    assert mean_speed_kmh(t[:3], v[:3], 0.0, 0, 6250, 125.0) is None
