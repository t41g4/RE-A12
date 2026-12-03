"""区間の判定・連続回数・走行の判定（資料22 7章）。

    Y_seg(i) = 1   L_5s(i) ≥ T*  のとき
    Y_run(r) = 1   Y_seg = 1 が k 区間以上続いたとき

走行中ゲートなどで除いた区間（None）は、数えないが連続も切らない
（例：1, 除外, 1 は2回続いたと数える。資料22 7.2）。
"""

from __future__ import annotations

from collections.abc import Sequence


def y_seg(levels_db: Sequence[float | None], threshold_db: float) -> list[int | None]:
    """区間ごとの判定。除いた区間は None のまま返す。"""
    return [None if v is None else int(v >= threshold_db) for v in levels_db]


def max_consecutive(ys: Sequence[int | None]) -> int:
    """「強い」（1）が続いた最大の回数。None は飛ばす（連続を切らない）。"""
    best = cur = 0
    for y in ys:
        if y is None:
            continue
        if y == 1:
            cur += 1
            best = max(best, cur)
        else:
            cur = 0
    return best


def y_run(ys: Sequence[int | None], k: int) -> int:
    """走行の判定（1 = 異常判定）。"""
    if k < 1:
        raise ValueError("k は 1 以上")
    return int(max_consecutive(ys) >= k)


def summarize(ys: Sequence[int | None], k: int) -> dict[str, int]:
    """走行ごとに残す値（資料22 5.5）。"""
    used = [y for y in ys if y is not None]
    return {
        "n_segments": len(used),
        "n_positive_segments": int(sum(used)),
        "max_consecutive": max_consecutive(ys),
        "Y_run": y_run(ys, k),
    }
