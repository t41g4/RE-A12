"""GPS の速度の取り込み口（資料04 K-041、資料09 4.3）。

【未定】GPS のアプリとファイルの形式、操作用スマホアプリ（T09b）のログの形式が
まだ決まっていない。ここでは、形式によらない計算だけを用意する。

時刻の合わせ方（ADR-028 5）：操作アプリが STATUS `LOGGING` を受け取った時刻を
サンプル0の時刻とする。解析窓 [i0, i1) は、その時刻から
i0 / fs_effective 秒 〜 i1 / fs_effective 秒 にあたる。
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np


def mean_speed_kmh(
    gps_time_s: Sequence[float],
    gps_speed_kmh: Sequence[float],
    t0_s: float,
    i0: int,
    i1: int,
    fs_effective: float,
    min_points: int = 10,
) -> float | None:
    """解析窓の間の GPS の平均速度（km/h）。

    gps_time_s   ：GPS の各点の時刻（秒。t0_s と同じ時計）
    gps_speed_kmh：GPS の各点の速度（km/h）
    t0_s         ：サンプル0の時刻（操作アプリが LOGGING を受け取った時刻）
    点が min_points 個に満たなければ None（1秒ごとの値には頼らない。資料09 4.3）。
    """
    t = np.asarray(gps_time_s, dtype=float)
    v = np.asarray(gps_speed_kmh, dtype=float)
    start = t0_s + i0 / fs_effective
    end = t0_s + i1 / fs_effective
    sel = (t >= start) & (t < end) & np.isfinite(v)
    if np.sum(sel) < min_points:
        return None
    return float(np.mean(v[sel]))
