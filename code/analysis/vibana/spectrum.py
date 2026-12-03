"""PSD と帯域の強さ（資料22 4.5・4.6・5章）。

    X_l(k) = Σ_n (x_l[n] − mean(x_l)) · w[n] · exp(−j2πkn/N)
    G(k)   = (1/L') · Σ_l 2·|X_l(k)|² / (fs_effective · Σ_n w[n]²)     k = 1…62
    A_5s(B) = √( Σ_{k∈B} G(k) · Δf )          Δf = fs_effective / N
    L_5s    = 20 · log10( A_5s / 1 m/s² )

- N = 125 は奇数なので、片側 PSD の bin は 0〜62 で、ナイキスト bin はない。
  k = 1〜62 のすべてに係数 2 をかける（資料22 5.1）。k = 0 は平均を引いてあるので使わない。
- FFT の長さは 125 のまま。128 にそろえない（bin と Hz の対応が崩れる）。
- 飽和を含むサブ窓は平均から外す。6つ未満しか残らなければ区間を除く（資料22 4.6）。
"""

from __future__ import annotations

import numpy as np

from .constants import B_ALL, CLIP_PHYS, L, M, MIN_VALID_SUBWINDOWS, N, N_BINS
from .segments import subwindow_starts


def hann_periodic(n: int = N) -> np.ndarray:
    """Hann 窓（periodic 形）：w[n] = 0.5 × (1 − cos(2πn / N))（資料22 4.5）。"""
    k = np.arange(n)
    return 0.5 * (1.0 - np.cos(2.0 * np.pi * k / n))


_WINDOW = hann_periodic(N)
_WINDOW_POWER = float(np.sum(_WINDOW**2))
_STARTS = subwindow_starts(M, N, L)


def clip_mask(acc_segment: np.ndarray, limit: float = CLIP_PHYS) -> np.ndarray:
    """どれかの軸が ±limit 以上のサンプルを True にする（acc_segment は M×3）。"""
    acc_segment = np.asarray(acc_segment, dtype=float)
    if acc_segment.ndim == 1:
        return np.abs(acc_segment) >= limit
    return np.any(np.abs(acc_segment) >= limit, axis=1)


def segment_psd(
    x: np.ndarray,
    fs_effective: float,
    clipped: np.ndarray | None = None,
) -> tuple[np.ndarray, int]:
    """1区間（M サンプル）の片側 PSD G(k)（k = 0〜62）と、使ったサブ窓の数を返す。

    使ったサブ窓が MIN_VALID_SUBWINDOWS 未満でも G は計算して返す（除くかは呼び出し側）。
    使えるサブ窓が1つもなければ G はすべて NaN。
    """
    x = np.asarray(x, dtype=float)
    if x.shape[0] != M:
        raise ValueError(f"区間の長さは {M} サンプル（いまは {x.shape[0]}）")
    if clipped is None:
        clipped = np.zeros(M, dtype=bool)
    acc_power = np.zeros(N_BINS)
    n_used = 0
    for s in _STARTS:
        if np.any(clipped[s : s + N]):
            continue
        sub = x[s : s + N]
        y = (sub - sub.mean()) * _WINDOW
        spec = np.fft.rfft(y)                  # 長さ 125 → bin 0〜62
        acc_power += np.abs(spec) ** 2
        n_used += 1
    if n_used == 0:
        return np.full(N_BINS, np.nan), 0
    g = 2.0 * acc_power / (n_used * fs_effective * _WINDOW_POWER)
    g[0] = 0.0                                 # 一定の成分は使わない
    return g, n_used


def band_rms(g: np.ndarray, fs_effective: float, band: tuple[int, int]) -> float:
    """周波数帯 B = {k | k_low ≤ k ≤ k_high} の振動の強さ A_5s(B)（m/s²）。"""
    k_low, k_high = band
    if not (1 <= k_low <= k_high <= N_BINS - 1):
        raise ValueError(f"帯域は bin 1〜{N_BINS - 1} の中で指定する：{band}")
    df = fs_effective / N
    return float(np.sqrt(np.sum(g[k_low : k_high + 1]) * df))


def to_db(a: float | np.ndarray) -> float | np.ndarray:
    """L = 20·log10(A / 1 m/s²)。A が 0 以下なら −inf。"""
    with np.errstate(divide="ignore"):
        return 20.0 * np.log10(a)


def peak_freq_hz(g: np.ndarray, fs_effective: float, band: tuple[int, int] = B_ALL) -> float:
    """PSD がいちばん大きい周波数（全範囲 2〜62 Hz の中で）。"""
    k_low, k_high = band
    k = k_low + int(np.argmax(g[k_low : k_high + 1]))
    return k * fs_effective / N


def bin_level_db(g: np.ndarray, fs_effective: float) -> np.ndarray:
    """bin ごとの 20·log10(√(G(k)·Δf))（資料22 5.3 の L_r(k) のもと）。"""
    df = fs_effective / N
    with np.errstate(divide="ignore"):
        return 10.0 * np.log10(np.asarray(g, dtype=float) * df)


def is_valid(n_used: int) -> bool:
    return n_used >= MIN_VALID_SUBWINDOWS
