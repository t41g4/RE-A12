"""資料22 9章「計算が正しいかの確かめ方」の No.1〜11。

T21 の完了の条件：前処理・特徴量の計算・交差検証のコードが、合成データでの単体テストに通る（#22）。
合成データの生成条件は、各テストの docstring に書く（旧仕様書 第44.6章）。
"""

from __future__ import annotations

import numpy as np
import pytest

from conftest import FS, gravity_plus, sine, write_run
from vibana.constants import G0, M, N
from vibana.decision import max_consecutive, y_run
from vibana.evaluation import nested_splits, stratified_group_folds
from vibana.features import analyze_runs
from vibana.loader import discover_runs
from vibana.orient import gravity_direction, project, tilt_from_x_deg
from vibana.segments import ride_window, segment_bounds, subwindow_starts
from vibana.spectrum import band_rms, segment_psd, to_db


def parseval_ratio(x: np.ndarray, amp: float, fs: float = FS) -> float:
    """Σ G(k)·Δf（k = 1〜62）÷ (a²/2)。"""
    g, n_used = segment_psd(x, fs)
    assert n_used == 9
    return float(np.sum(g[1:]) * (fs / N) / (amp**2 / 2))


# No.1 パーセバルの関係 -------------------------------------------------------------
@pytest.mark.parametrize("freq", range(2, 62))
@pytest.mark.parametrize("amp", [0.3, 2.0])
def test_no1_parseval(freq, amp):
    """生成条件：整数の周波数 2〜61 Hz の正弦波、振幅 0.3・2.0 m/s²、雑音なし、125 Hz・625 サンプル。
    期待：Σ G(k)·Δf が a²/2 に一致（誤差 0.1% 以内）。"""
    assert parseval_ratio(sine(freq, amp, M), amp) == pytest.approx(1.0, rel=1e-3)


# No.2 両端の bin のずれ ---------------------------------------------------------------
def test_no2_edge_1hz():
    """生成条件：1 Hz の正弦波（振幅 1、位相 0）。期待：約 0.833 倍（平均を引くと一部が消え、bin 0 に漏れる）。"""
    assert parseval_ratio(sine(1, 1.0, M), 1.0) == pytest.approx(0.833, abs=1e-3)


def test_no2_edge_62hz_phase0():
    """生成条件：62 Hz の正弦波（振幅 1、位相 0）。期待：約 1.074 倍（窓関数の広がりが折り返して重なる）。"""
    assert parseval_ratio(sine(62, 1.0, M), 1.0) == pytest.approx(1.074, abs=1e-3)


def test_no2_edge_62hz_depends_on_phase():
    """62 Hz の倍率は位相で変わる（0.926〜1.074）。資料22 9章 No.2 の「約 1.074 倍」は位相 0 のときの値。
    1 Hz の倍率（0.833）は位相によらない。"""
    phases = np.linspace(0, 2 * np.pi, 73)
    r62 = [parseval_ratio(sine(62, 1.0, M, phase=p), 1.0) for p in phases]
    r1 = [parseval_ratio(sine(1, 1.0, M, phase=p), 1.0) for p in phases]
    assert min(r62) == pytest.approx(0.926, abs=2e-3)
    assert max(r62) == pytest.approx(1.074, abs=2e-3)
    assert np.ptp(r1) < 1e-6


# No.3 bin と Hz の対応 ----------------------------------------------------------------
def test_no3_peak_bin():
    """生成条件：13 Hz の正弦波（振幅 1）。期待：PSD がいちばん大きい bin が 13。"""
    g, _ = segment_psd(sine(13, 1.0, M), FS)
    assert int(np.argmax(g)) == 13


# No.4 係数 2 のかけ方 -----------------------------------------------------------------
@pytest.mark.parametrize("freq", [2, 61])
def test_no4_factor_two(freq):
    """生成条件：2 Hz・61 Hz の正弦波（振幅 1）。期待：どちらも No.1 を満たす。"""
    assert parseval_ratio(sine(freq, 1.0, M), 1.0) == pytest.approx(1.0, rel=1e-3)


# No.5 サブ窓の始まり -----------------------------------------------------------------
def test_no5_subwindow_starts():
    """期待：0, 63, 125, 188, 250, 313, 375, 438, 500（Python の round() だと 62・312 になる）。"""
    assert subwindow_starts() == [0, 63, 125, 188, 250, 313, 375, 438, 500]
    assert round(62.5) == 62          # Python の round() の偶数丸め（使わない理由）


# No.6 A_5s と L_5s -------------------------------------------------------------------
def test_no6_band_level():
    """生成条件：20 Hz・振幅 1 m/s² の正弦波、帯域 18〜22 Hz。期待：A_5s ≈ 0.7071、L_5s ≈ −3.01 dB。"""
    g, _ = segment_psd(sine(20, 1.0, M), FS)
    a = band_rms(g, FS, (18, 22))
    assert a == pytest.approx(1 / np.sqrt(2), rel=1e-3)
    assert float(to_db(a)) == pytest.approx(-3.01, abs=0.01)


# No.7 a_v の射影 ----------------------------------------------------------------------
def test_no7_projection():
    """生成条件：重力を X 軸から 20° 傾けた向き（X–Y 面内）に置き、その向きにだけ 17 Hz・振幅 1 の正弦波を入れる。
    期待：a_v の PSD が、傾けない場合の ax の PSD と一致。tilt_run_deg ≈ 20°。"""
    vib = sine(17, 1.0, M)
    th = np.radians(20)
    tilted = gravity_plus(vib, (np.cos(th), np.sin(th), 0.0))
    straight = gravity_plus(vib, (1.0, 0.0, 0.0))
    u, norm = gravity_direction(tilted)
    g_av, _ = segment_psd(project(tilted, u), FS)
    g_ax, _ = segment_psd(straight[:, 0], FS)
    np.testing.assert_allclose(g_av, g_ax, rtol=1e-9, atol=1e-12)
    assert tilt_from_x_deg(u) == pytest.approx(20.0, abs=1e-6)
    assert norm == pytest.approx(G0, rel=1e-9)
    # 傾けたまま ax だけを見ると cos 20° 倍に弱まる（≈ −0.54 dB）
    g_tx, _ = segment_psd(tilted[:, 0], FS)
    assert g_tx.sum() / g_ax.sum() == pytest.approx(np.cos(th) ** 2, rel=1e-9)


# No.8 解析窓と区間 ---------------------------------------------------------------------
def test_no8_window_and_segments():
    """生成条件：長さ 60 秒（7500 サンプル）、T_head = 5。期待：i0 = 625、区間が10個、最後の区間の終わりが 6874。"""
    i0, i1 = ride_window(7500, 5.0)
    bounds = segment_bounds(i0, i1)
    assert i0 == 625
    assert len(bounds) == 10
    assert bounds[-1][1] - 1 == 6874
    assert ride_window(6874, 5.0) is None          # 1 サンプル足りなければ short_record


def test_no8_pipeline_segments(raw):
    """生成条件：60 秒・正常・平坦の走行（重力 X 向き＋20 Hz 振幅 1 の揺れ）。期待：区間 10 個、最後の区間の終わり 6874。"""
    write_run(raw, "1203A", "SYNTH_N_FLAT_001", gravity_plus(sine(20, 1.0, 7500)))
    run_df, seg_df = analyze_runs(discover_runs(raw), allow_synth=True)
    assert len(seg_df) == 10
    assert seg_df["start_index"].iloc[0] == 625
    assert seg_df["end_index"].iloc[-1] == 6874
    assert not run_df.loc[0, "excluded"]


# No.9 飽和したサブ窓 ------------------------------------------------------------------
@pytest.mark.parametrize(
    "positions, n_excluded_sub, segment_excluded",
    [
        ([100], 2, False),              # 100 はサブ窓 0（0–124）と 1（63–187）に入る → 7 残る
        ([10, 300, 600], 4, True),      # 10→{0}、300→{3,4}、600→{8} → 5 残る → 除く
        ([10, 100, 200, 400, 600], 7, True),   # {0}{0,1}{2,3}{5,6}{8} → 2 残る
    ],
)
def test_no9_clipped_subwindows(positions, n_excluded_sub, segment_excluded):
    """生成条件：20 Hz・振幅 1 の正弦波の区間に、飽和（80 m/s²）を 1・3・5 か所入れる。
    期待：外れるサブ窓の数と、6 つ未満で区間が除かれること（資料22 4.6）。"""
    from vibana.spectrum import clip_mask, is_valid

    acc = gravity_plus(sine(20, 1.0, M))
    for p in positions:
        acc[p, 0] = 80.0
    g, n_used = segment_psd(project(acc, (1, 0, 0)), FS, clip_mask(acc))
    assert n_used == 9 - n_excluded_sub
    assert (not is_valid(n_used)) == segment_excluded


def test_no9_pipeline_few_subwindows(raw):
    """生成条件：60 秒の走行の1区間目に飽和を 3 か所。期待：その区間が few_subwindows、走行は残る。"""
    acc = gravity_plus(sine(20, 1.0, 7500))
    for p in (625 + 10, 625 + 300, 625 + 600):
        acc[p, 0] = 80.0
    write_run(raw, "1203A", "SYNTH_N_FLAT_002", acc)
    run_df, seg_df = analyze_runs(discover_runs(raw), allow_synth=True)
    assert seg_df.loc[0, "excluded_reason"] == "few_subwindows"
    assert seg_df.loc[0, "n_clip"] == 3
    assert int(seg_df["excluded"].sum()) == 1
    assert run_df.loc[0, "n_segments"] == 9 and not run_df.loc[0, "excluded"]


# No.10 連続回数 -----------------------------------------------------------------------
def test_no10_consecutive():
    """期待：1,0,1,1,除外,1 で max_consecutive = 3（除外は数えず、連続も切らない）。"""
    ys = [1, 0, 1, 1, None, 1]
    assert max_consecutive(ys) == 3
    assert y_run(ys, 3) == 1
    assert y_run(ys, 4) == 0
    assert max_consecutive([None, None]) == 0
    assert max_consecutive([1, 0, None, 1]) == 1


# No.11 交差検証の分け方 ---------------------------------------------------------------
def _runs_table(n_per_stratum: int = 7):
    strata = {}
    for cls in ("normal", "moderate", "severe"):
        for surf in ("FLAT", "STEP", "BLOCK"):
            for i in range(n_per_stratum):
                strata[f"S/{cls}_{surf}_{i:03d}"] = f"{cls}×{surf}"
    return strata


def test_no11_split_keeps_runs_together_and_balanced():
    """期待：同じ走行の区間が、決める側と測る側に分かれない。各組で状態×路面の割合がそろう。"""
    strata = _runs_table(7)
    fold = stratified_group_folds(strata, 5, seed=1)
    assert set(fold) == set(strata)
    # 区間（1走行10区間）を組に割り当てても、1走行は1つの組だけに入る
    seg_keys = [k for k in strata for _ in range(10)]
    folds_of_run: dict[str, set[int]] = {}
    for k in seg_keys:
        folds_of_run.setdefault(k, set()).add(fold[k])
    assert all(len(v) == 1 for v in folds_of_run.values())
    # 層の中の組ごとの数の差は 1 以内、組ごとの合計の差も 1 以内
    for s in set(strata.values()):
        counts = np.bincount([fold[k] for k, v in strata.items() if v == s], minlength=5)
        assert counts.max() - counts.min() <= 1
    totals = np.bincount(list(fold.values()), minlength=5)
    assert totals.max() - totals.min() <= 1


def test_no11_nested_never_leaks():
    """期待：外側の測る組の走行は、内側（決める側の中の組分け）に一度も出てこない。"""
    strata = _runs_table(7)
    seen_test = []
    for split in nested_splits(strata, 5, 4, seed=2):
        assert not set(split.test_keys) & set(split.decide_keys)
        for decide, measure in split.inner:
            assert not set(decide) & set(split.test_keys)
            assert not set(measure) & set(split.test_keys)
            assert not set(decide) & set(measure)
            assert set(decide) | set(measure) == set(split.decide_keys)
        seen_test.extend(split.test_keys)
    assert sorted(seen_test) == sorted(strata)        # 全走行が一度ずつ測る側になる
