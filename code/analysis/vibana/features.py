"""1回分の記録の計算をまとめる（資料22 2.1 の流れ、5.4・5.5）。

    受入の確認 → 解析窓 → 重力の向き u → 信号（a_v か ax）→ 5秒の区間
    → 区間ごとの PSD → 全範囲の強さ A_5s(B_all) → （走行中ゲート）

区間の PSD G(k) は bin ごとに全部残す。周波数帯 B* はまだ決まっていないので、
帯域の強さはあとで `band_levels` で計算する（資料22 5.4）。
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from typing import Any

import numpy as np
import pandas as pd

from .acceptance import record_reason
from .constants import (
    B_ALL,
    MIN_SEGMENTS,
    N,
    N_BINS,
    N_SEGMENTS_RIDE,
    T_HEAD_DEFAULT,
    TRIM_STILL_PUSH,
)
from .decision import summarize, y_seg
from .loader import Run
from .orient import gravity_direction, project, quality
from .segments import ride_window, segment_bounds, still_push_window
from .spectrum import band_rms, clip_mask, is_valid, peak_freq_hz, segment_psd, to_db

SIGNALS = ("a_v", "ax")
G_COLUMNS = [f"G_{k}" for k in range(1, N_BINS)]       # G_1 … G_62


def _signal(acc_window: np.ndarray, u: np.ndarray, name: str) -> np.ndarray:
    if name == "a_v":
        return project(acc_window, u)
    if name == "ax":
        return np.asarray(acc_window[:, 0], dtype=float)
    raise ValueError(f"信号は {SIGNALS} のどれか：{name}")


def analyze_run(
    run: Run,
    signal: str = "a_v",
    t_head: float = T_HEAD_DEFAULT,
    n_segments: int = N_SEGMENTS_RIDE,
    trim_still_push: float = TRIM_STILL_PUSH,
    allow_synth: bool = False,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """1回分の記録を計算し、（走行の行, 区間の行のリスト）を返す。

    走行（RIDE）は先頭から固定の解析窓（資料22 4.3）、静止・押し歩きは
    先頭と末尾を除いた全部（資料22 6.3）を使う。
    """
    row: dict[str, Any] = {
        "key": run.key,
        "session_dir": run.session_dir,
        "run_id": run.run_id,
        "session_id": run.session_id,
        "motion_state": run.motion,
        "tire_state": run.tire_state,
        "state_class": run.state_class,
        "surface_type": run.surface,
        "pressure_kpa": run.meta.get("pressure_kpa", ""),
        "rider_id": run.meta.get("rider_id", ""),
        "run_order": run.meta.get("run_order", ""),
        "notes": run.meta.get("notes", ""),
        "label_check": run.meta.get("label_check", ""),
        "config_id": run.meta.get("config_id", ""),
        "fs_effective_hz": run.fs_effective,
        "record_duration_s": run.meta.get("record_duration_s", ""),
        "signal": signal,
        "excluded": False,
        "excluded_reason": "",
    }
    reason = record_reason(run, allow_synth=allow_synth)
    if reason:
        row.update(excluded=True, excluded_reason=reason)
        return row, []

    if not run.data_path.exists():
        row.update(excluded=True, excluded_reason="no_data_file")
        return row, []
    try:
        n = run.n_samples
    except ValueError:                       # 列名が違う・数字でない行がある
        row.update(excluded=True, excluded_reason="bad_data_file")
        return row, []
    row["n_samples"] = n
    if run.motion in ("STILL", "PUSH"):
        window = still_push_window(n, trim_still_push)
    else:
        window = ride_window(n, t_head, n_segments)
    if window is None:
        row.update(excluded=True, excluded_reason="short_record")
        return row, []
    i0, i1 = window
    row["i0"], row["i1"] = i0, i1

    acc_w = run.acc[i0:i1]
    u, _ = gravity_direction(acc_w)
    row.update(quality(acc_w, run.gravity_static))
    row.update({"u_x": u[0], "u_y": u[1], "u_z": u[2]})
    x = _signal(acc_w, u, signal)
    clipped_all = clip_mask(acc_w)

    fs = run.fs_effective
    seg_rows: list[dict[str, Any]] = []
    for idx, (s, e) in enumerate(segment_bounds(0, i1 - i0)):
        g, n_used = segment_psd(x[s:e], fs, clipped_all[s:e])
        seg: dict[str, Any] = {
            "key": run.key,
            "run_id": run.run_id,
            "signal": signal,
            "segment_id": idx,
            "start_index": i0 + s,
            "end_index": i0 + e - 1,          # 区間の最後のサンプル（含む）
            "n_valid_subwindows": n_used,
            "n_clip": int(np.sum(clipped_all[s:e])),
            "excluded": False,
            "excluded_reason": "",
        }
        if not is_valid(n_used):
            seg.update(excluded=True, excluded_reason="few_subwindows")
        if n_used > 0:
            a_all = band_rms(g, fs, B_ALL)
            seg["A_5s_all"] = a_all
            seg["L_5s_all"] = float(to_db(a_all))
            seg["peak_freq_hz"] = peak_freq_hz(g, fs)
        else:
            seg["A_5s_all"] = seg["L_5s_all"] = seg["peak_freq_hz"] = np.nan
        for k in range(1, N_BINS):
            seg[f"G_{k}"] = g[k]
        seg_rows.append(seg)
    row["n_segments_cut"] = len(seg_rows)
    return row, seg_rows


def apply_gate(seg_rows: Iterable[dict[str, Any]], t_move: float | None) -> None:
    """走行中ゲート：A_5s(B_all) < T_move の区間を `not_moving` にする（資料22 6章）。
    T_move が None（まだ決まっていない）なら何もしない。"""
    if t_move is None:
        return
    for seg in seg_rows:
        if not seg["excluded"] and seg["A_5s_all"] < t_move:
            seg.update(excluded=True, excluded_reason="not_moving")


def check_segments(run_row: dict[str, Any], seg_rows: Sequence[dict[str, Any]]) -> None:
    """走行（RIDE）で、使える区間が MIN_SEGMENTS 未満なら走行を除く（資料22 4.1）。"""
    n_ok = sum(1 for s in seg_rows if not s["excluded"])
    run_row["n_segments"] = n_ok
    if run_row.get("motion_state") == "RIDE" and not run_row["excluded"] and n_ok < MIN_SEGMENTS:
        run_row.update(excluded=True, excluded_reason="insufficient_segments")


def analyze_runs(
    runs: Iterable[Run],
    signal: str = "a_v",
    t_head: float = T_HEAD_DEFAULT,
    t_move: float | None = None,
    n_segments: int = N_SEGMENTS_RIDE,
    trim_still_push: float = TRIM_STILL_PUSH,
    allow_synth: bool = False,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """複数の記録を計算し、（走行の表, 区間の表）を返す。"""
    run_rows, all_segs = [], []
    for run in runs:
        row, segs = analyze_run(run, signal, t_head, n_segments, trim_still_push, allow_synth)
        apply_gate(segs, t_move)
        check_segments(row, segs)
        run_rows.append(row)
        all_segs.extend(segs)
    seg_df = pd.DataFrame(all_segs)
    if seg_df.empty:
        seg_df = pd.DataFrame(columns=["key", "run_id", "signal", "segment_id", "excluded", *G_COLUMNS])
    return pd.DataFrame(run_rows), seg_df


# --- 周波数帯が決まったあとの計算 -------------------------------------------

def psd_matrix(seg_df: pd.DataFrame) -> np.ndarray:
    """区間の表から G(k) の行列（区間数×63、列 0 は 0）を取り出す。"""
    g = np.zeros((len(seg_df), N_BINS))
    g[:, 1:] = seg_df[G_COLUMNS].to_numpy(dtype=float)
    return g


def band_levels(seg_df: pd.DataFrame, run_df: pd.DataFrame, band: tuple[int, int]) -> pd.Series:
    """各区間の L_5s(B)（dB）。fs_effective は走行の表から引く。"""
    fs = seg_df["key"].map(run_df.set_index("key")["fs_effective_hz"]).to_numpy(dtype=float)
    g = psd_matrix(seg_df)
    k_low, k_high = band
    df = fs / N
    a = np.sqrt(np.sum(g[:, k_low : k_high + 1], axis=1) * df)
    return pd.Series(to_db(a), index=seg_df.index, name=f"L_5s_{k_low}_{k_high}")


def run_bin_profile(
    seg_df: pd.DataFrame, run_df: pd.DataFrame, stat: str = "median"
) -> pd.DataFrame:
    """走行ごとの代表値 L_r(k)（資料22 5.3）。行＝走行（key）、列＝bin 1〜62。

    stat は median（標準）・mean・p75。除いた区間は使わない。
    """
    ok = seg_df[~seg_df["excluded"].astype(bool)]
    fs = ok["key"].map(run_df.set_index("key")["fs_effective_hz"]).to_numpy(dtype=float)
    g = psd_matrix(ok)
    with np.errstate(divide="ignore"):
        # 20·log10(√(G(k)·Δf)) = 10·log10(G(k)·Δf)（spectrum.bin_level_db と同じ式を行ごとに）
        levels = 10.0 * np.log10(g * (fs / N)[:, None])
    lv = pd.DataFrame(levels[:, 1:], columns=list(range(1, N_BINS)), index=ok["key"].to_numpy())
    grouped = lv.groupby(level=0)
    if stat == "median":
        return grouped.median()
    if stat == "mean":
        return grouped.mean()
    if stat == "p75":
        return grouped.quantile(0.75)
    raise ValueError("stat は median・mean・p75 のどれか")


def run_decisions(
    seg_df: pd.DataFrame, levels_db: pd.Series, threshold_db: float, k: int
) -> pd.DataFrame:
    """走行ごとの n_segments・n_positive_segments・max_consecutive・Y_run（資料22 5.5）。"""
    rows = []
    tmp = seg_df.assign(_L=levels_db).sort_values(["key", "segment_id"])
    for key, grp in tmp.groupby("key", sort=False):
        vals = [None if ex else float(v) for ex, v in zip(grp["excluded"].astype(bool), grp["_L"], strict=True)]
        rows.append({"key": key, **summarize(y_seg(vals, threshold_db), k)})
    return pd.DataFrame(rows)
