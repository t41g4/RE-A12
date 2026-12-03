"""AUC・信頼区間・交差検証の組分け・T*/k の探索（資料22 8章、資料08 3〜5章）。

T21 で作るのは「分け方」と「T*・k の探索」まで。周波数帯 B* の選び方（資料22 8.4）は
【未定】なので、ここには入れない（T22・T23 で足す）。

数え方はすべて **走行単位**（資料08 3.1）。区間を1件ずつ数えない。
"""

from __future__ import annotations

import math
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .decision import max_consecutive, y_seg

# --- 見分けやすさ ------------------------------------------------------------

def auc(pos: Sequence[float], neg: Sequence[float]) -> float:
    """AUC：pos（重度パンク）から1つ、neg（正常）から1つ選んだとき、pos のほうが
    大きい確率（同じ値は 0.5 と数える）。値の大小の順番だけを見る。"""
    p = np.asarray(pos, dtype=float)
    n = np.asarray(neg, dtype=float)
    p, n = p[~np.isnan(p)], n[~np.isnan(n)]
    if len(p) == 0 or len(n) == 0:
        return float("nan")
    diff = p[:, None] - n[None, :]
    return float((np.sum(diff > 0) + 0.5 * np.sum(diff == 0)) / diff.size)


def auc_bootstrap_ci(
    pos: Sequence[float], neg: Sequence[float], n_boot: int = 1000, seed: int = 0, level: float = 0.95
) -> tuple[float, float]:
    """AUC の信頼区間（走行単位で復元抽出。旧仕様書 第45.3章：1000回）。
    重度パンクと正常をそれぞれの中で選び直す。"""
    rng = np.random.default_rng(seed)
    p = np.asarray(pos, dtype=float)
    n = np.asarray(neg, dtype=float)
    vals = [auc(rng.choice(p, len(p)), rng.choice(n, len(n))) for _ in range(n_boot)]
    lo, hi = np.nanpercentile(vals, [(1 - level) / 2 * 100, (1 + level) / 2 * 100])
    return float(lo), float(hi)


def bin_auc_profile(profile: pd.DataFrame, class_by_key: Mapping[str, str]) -> pd.Series:
    """bin ごとの AUC（資料22 8.2 手順1）。profile は features.run_bin_profile の結果。
    正常（normal）と重度パンク（severe）の走行だけを使う。中度は使わない【仮】。"""
    cls = profile.index.map(lambda k: class_by_key.get(k, ""))
    pos = profile[cls == "severe"]
    neg = profile[cls == "normal"]
    return pd.Series({k: auc(pos[k].to_numpy(), neg[k].to_numpy()) for k in profile.columns}, name="AUC")


# --- 割合と信頼区間 -------------------------------------------------------------

def wilson_ci(successes: int, n: int, z: float = 1.959963984540054) -> tuple[float, float]:
    """Wilson の 95%信頼区間（資料08 5.1）。n = 0 なら (nan, nan)。"""
    if n == 0:
        return float("nan"), float("nan")
    p = successes / n
    denom = 1 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z / denom * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return max(0.0, center - half), min(1.0, center + half)


@dataclass
class Rate:
    count: int
    n: int

    @property
    def value(self) -> float:
        return self.count / self.n if self.n else float("nan")

    @property
    def ci(self) -> tuple[float, float]:
        return wilson_ci(self.count, self.n)

    def __str__(self) -> str:
        lo, hi = self.ci
        return f"{self.value:.1%} [95%CI {lo:.1%}–{hi:.1%}] ({self.count}/{self.n})"


def rates(y_run_by_key: Mapping[str, int], class_by_key: Mapping[str, str]) -> dict[str, Rate]:
    """検知率・誤検知率（FPR_strict・FPR_field）を走行単位で数える（資料08 3.2・3.3）。

    - recall      ：重度パンクの走行のうち、異常判定した割合
    - fpr_strict  ：正常の走行のうち、異常判定した割合（合否に使う）
    - fpr_field   ：正常・中度の走行のうち、異常判定した割合（参考）
    """
    def count(classes: set[str]) -> Rate:
        keys = [k for k, c in class_by_key.items() if c in classes and k in y_run_by_key]
        return Rate(sum(int(y_run_by_key[k]) for k in keys), len(keys))

    return {
        "recall": count({"severe"}),
        "fpr_strict": count({"normal"}),
        "fpr_field": count({"normal", "moderate"}),
    }


# --- 交差検証の組分け ------------------------------------------------------------

def stratified_group_folds(
    strata_by_key: Mapping[str, str], n_folds: int, seed: int = 0
) -> dict[str, int]:
    """走行（key）を n_folds 組に分ける（層化グループ分割。資料08 4章）。

    - 1つの走行は1つの組にだけ入る（同じ走行の区間が、決める側と測る側に分かれない）。
    - 層（状態×路面）ごとに並べ替えてから、組を順番に回して入れる。層の中の組ごとの数の差は
      1以内、組ごとの合計の差も1以内になる。
    """
    if n_folds < 2:
        raise ValueError("組の数は 2 以上")
    rng = np.random.default_rng(seed)
    by_stratum: dict[str, list[str]] = {}
    for key, s in strata_by_key.items():
        by_stratum.setdefault(s, []).append(key)
    fold_of: dict[str, int] = {}
    pointer = 0
    for stratum in sorted(by_stratum):
        keys = sorted(by_stratum[stratum])
        rng.shuffle(keys)
        for key in keys:
            fold_of[key] = pointer % n_folds
            pointer += 1
    return fold_of


def strata_from_runs(run_df: pd.DataFrame) -> dict[str, str]:
    """層の名前：「状態×路面」（例 severe×FLAT）。"""
    return {
        k: f"{c}×{s}"
        for k, c, s in zip(run_df["key"], run_df["state_class"], run_df["surface_type"], strict=True)
    }


@dataclass
class OuterSplit:
    fold: int
    decide_keys: list[str]                  # 決める側
    test_keys: list[str]                    # 測る組
    inner: list[tuple[list[str], list[str]]] = field(default_factory=list)   # 内側の（決める, 測る）


def nested_splits(
    strata_by_key: Mapping[str, str], n_outer: int = 5, n_inner: int = 4, seed: int = 0
) -> Iterator[OuterSplit]:
    """二重の交差検証の組分け（資料08 4章：外側5組・内側4組【仮】）。
    内側は、外側の決める側の走行だけを、もう一度層化して分ける。"""
    outer = stratified_group_folds(strata_by_key, n_outer, seed)
    for f in range(n_outer):
        test = sorted(k for k, g in outer.items() if g == f)
        decide = sorted(k for k, g in outer.items() if g != f)
        inner_map = stratified_group_folds({k: strata_by_key[k] for k in decide}, n_inner, seed + 1 + f)
        inner = [
            (sorted(k for k, g in inner_map.items() if g != j), sorted(k for k, g in inner_map.items() if g == j))
            for j in range(n_inner)
        ]
        yield OuterSplit(f, decide, test, inner)


# --- T* と k の探索（資料22 8.3） -----------------------------------------------

@dataclass
class SearchResult:
    threshold_db: float | None
    k: int | None
    recall: float
    fpr_strict: float
    criterion: str                     # "fpr<=0.10"・"fpr<=0.25"・"youden"・"none"
    met_limit: bool                    # 誤検知率の上限を満たせたか
    n_edge_excluded: int               # 分布の端で外した候補の数
    table: pd.DataFrame = field(repr=False, default_factory=pd.DataFrame)


def threshold_grid(levels: Sequence[float], step: float = 0.5) -> np.ndarray:
    """決める側の走行の L_5s の範囲を step dB 刻みで（資料22 8.3）。"""
    v = np.asarray([x for x in levels if x is not None and np.isfinite(x)], dtype=float)
    if len(v) == 0:
        return np.array([])
    lo = math.floor(v.min() / step) * step
    hi = math.ceil(v.max() / step) * step
    return np.round(np.arange(lo, hi + step / 2, step), 6)


def search_threshold_k(
    levels_by_key: Mapping[str, Sequence[float | None]],
    class_by_key: Mapping[str, str],
    ks: Sequence[int] = (1, 2, 3, 4),
    fpr_limits: Sequence[float] = (0.10, 0.25),
    step: float = 0.5,
) -> SearchResult:
    """閾値 T* と連続回数 k を一緒に探す（資料22 8.3。ネイマン・ピアソン基準）。

    1. T を step dB 刻み、k を ks で全部試す（グリッドサーチ）
    2. 誤検知率（FPR_strict）≤ 上限 を満たす組のうち、検知率がいちばん高い組
       同点なら ① 誤検知率が小さい ② k が小さい ③ T が分布の真ん中（中央値）に近い
    3. 上限 10% で組がなければ 25% で探し直す。それでもなければ
       検知率 − 誤検知率（ユーデン指数）がいちばん大きい組にし、met_limit=False にする
    4. 分布の端の T（最小値以下＝全区間が「強い」、最大値より上＝どれも「強い」にならない）は
       外挿なので候補にしない（数は n_edge_excluded に残す）【仮】

    levels_by_key：走行ごとの区間の L_5s（除いた区間は None）。決める側の走行だけを渡すこと。
    class_by_key ：走行ごとの状態（normal・moderate・severe）。
    """
    keys = [k for k in levels_by_key if class_by_key.get(k) in ("normal", "severe")]
    all_levels = [v for k in keys for v in levels_by_key[k] if v is not None and np.isfinite(v)]
    grid = threshold_grid(all_levels, step)
    if len(grid) == 0:
        return SearchResult(None, None, float("nan"), float("nan"), "none", False, 0)
    vmin, vmax = min(all_levels), max(all_levels)
    middle = float(np.median(all_levels))
    sev = [k for k in keys if class_by_key[k] == "severe"]
    nor = [k for k in keys if class_by_key[k] == "normal"]

    rows = []
    n_edge = 0
    for t in grid:
        if t <= vmin or t > vmax:
            n_edge += len(ks)
            continue
        mc = {k: max_consecutive(y_seg(levels_by_key[k], float(t))) for k in keys}
        for kk in ks:
            recall = np.mean([mc[k] >= kk for k in sev]) if sev else float("nan")
            fpr = np.mean([mc[k] >= kk for k in nor]) if nor else float("nan")
            rows.append({"T": float(t), "k": kk, "recall": float(recall), "fpr_strict": float(fpr),
                         "dist_mid": abs(float(t) - middle)})
    table = pd.DataFrame(rows)
    if table.empty:
        return SearchResult(None, None, float("nan"), float("nan"), "none", False, n_edge, table)

    order = ["recall", "fpr_strict", "k", "dist_mid"]
    asc = [False, True, True, True]
    for limit in fpr_limits:
        ok = table[table["fpr_strict"] <= limit + 1e-12]
        if not ok.empty:
            best = ok.sort_values(order, ascending=asc, kind="mergesort").iloc[0]
            return SearchResult(float(best["T"]), int(best["k"]), float(best["recall"]),
                                float(best["fpr_strict"]), f"fpr<={limit:.2f}", True, n_edge, table)
    youden = table.assign(J=table["recall"] - table["fpr_strict"])
    best = youden.sort_values(["J", "fpr_strict", "k", "dist_mid"], ascending=[False, True, True, True],
                              kind="mergesort").iloc[0]
    return SearchResult(float(best["T"]), int(best["k"]), float(best["recall"]), float(best["fpr_strict"]),
                        "youden", False, n_edge, table)


def apply_threshold_k(
    levels_by_key: Mapping[str, Sequence[float | None]], threshold_db: float, k: int
) -> dict[str, int]:
    """決めた T*・k で走行ごとの Y_run を出す（測る組に当てるとき）。"""
    return {key: int(max_consecutive(y_seg(v, threshold_db)) >= k) for key, v in levels_by_key.items()}


def levels_by_run(seg_df: pd.DataFrame, levels_db: pd.Series) -> dict[str, list[float | None]]:
    """区間の表と L_5s から、走行ごとの区間の値のリスト（除いた区間は None）を作る。"""
    out: dict[str, list[float | None]] = {}
    tmp = seg_df.assign(_L=levels_db).sort_values(["key", "segment_id"])
    for key, grp in tmp.groupby("key", sort=False):
        out[key] = [None if ex else float(v) for ex, v in zip(grp["excluded"].astype(bool), grp["_L"], strict=True)]
    return out
