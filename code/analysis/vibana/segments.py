"""解析窓・5秒の区間・サブ窓（資料22 4章、6.3）。

区間とサブ窓は **サンプル数で切る**（N=125、M=625）。周波数の目盛りだけ
fs_effective で直す（資料22 4.2）。
"""

from __future__ import annotations

import math

from .constants import L, M, N, N_SEGMENTS_RIDE, FS_NOMINAL


def round_half_up(x: float) -> int:
    """0.5 を切り上げる四捨五入。Python の round() は 0.5 を偶数に丸める
    （round(62.5) = 62）ので使わない（資料22 4.5）。"""
    return int(math.floor(x + 0.5))


def subwindow_starts(m: int = M, n: int = N, l: int = L) -> list[int]:
    """サブ窓の始まり：四捨五入(l × (M − N) / (L − 1))（資料22 4.5）。
    M=625・N=125・L=9 なら 0, 63, 125, 188, 250, 313, 375, 438, 500。"""
    if l == 1:
        return [0]
    return [round_half_up(i * (m - n) / (l - 1)) for i in range(l)]


def ride_window(n_samples: int, t_head: float, n_segments: int = N_SEGMENTS_RIDE) -> tuple[int, int] | None:
    """走行の解析窓（先頭から固定。資料22 4.3）。

    i0 = T_head × 125、i1 = i0 + n_segments × 625。
    記録が i1 に届かなければ None（`short_record`）。
    """
    i0 = round_half_up(t_head * FS_NOMINAL)
    i1 = i0 + n_segments * M
    if n_samples < i1:
        return None
    return i0, i1


def segment_bounds(i0: int, i1: int) -> list[tuple[int, int]]:
    """[i0, i1) を、重ならない M サンプルずつに区切る。端数は使わない（資料22 4.4）。
    戻り値は（始まり, 終わりの次）の組。"""
    bounds = []
    start = i0
    while start + M <= i1:
        bounds.append((start, start + M))
        start += M
    return bounds


def still_push_window(n_samples: int, trim_s: float) -> tuple[int, int] | None:
    """静止・押し歩きの範囲：先頭と末尾の trim_s 秒を除いた全部（資料22 6.3）。"""
    trim = round_half_up(trim_s * FS_NOMINAL)
    i0, i1 = trim, n_samples - trim
    if i1 - i0 < M:
        return None
    return i0, i1
