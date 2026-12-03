"""AUC・信頼区間・率・T*/k の探索のテスト（資料22 8章、資料08 3〜5章）。

ここで使う値はすべて手で作った合成の値で、閾値決めにも評価にも使わない（資料08 6章 P4）。
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from vibana.evaluation import (
    apply_threshold_k,
    auc,
    auc_bootstrap_ci,
    bin_auc_profile,
    rates,
    search_threshold_k,
    threshold_grid,
    wilson_ci,
)


def test_auc_basic():
    assert auc([3, 4, 5], [0, 1, 2]) == 1.0
    assert auc([0, 1, 2], [3, 4, 5]) == 0.0
    assert auc([1, 1], [1, 1]) == 0.5                 # 同じ値は 0.5
    assert auc([2, 0], [1]) == 0.5
    assert np.isnan(auc([], [1]))


def test_auc_bootstrap_ci_contains_point():
    rng = np.random.default_rng(0)
    pos, neg = rng.normal(1, 1, 30), rng.normal(0, 1, 30)
    lo, hi = auc_bootstrap_ci(pos, neg, n_boot=300, seed=1)
    assert lo < auc(pos, neg) < hi


def test_bin_auc_profile_uses_only_normal_and_severe():
    profile = pd.DataFrame({1: [0.0, 1.0, 5.0], 2: [1.0, 0.0, 5.0]}, index=["a", "b", "c"])
    cls = {"a": "normal", "b": "severe", "c": "moderate"}      # 中度（c）は使わない
    s = bin_auc_profile(profile, cls)
    assert s[1] == 1.0 and s[2] == 0.0


@pytest.mark.parametrize(
    "k, n, lo, hi",
    [(0, 10, 0.0, 0.2775), (5, 10, 0.2366, 0.7634), (10, 10, 0.7225, 1.0), (48, 60, 0.6822, 0.8817)],
)
def test_wilson(k, n, lo, hi):
    """Wilson の 95%信頼区間。48/60 は旧仕様書 第45.7章の目安（68〜88%）と合う。"""
    a, b = wilson_ci(k, n)
    assert a == pytest.approx(lo, abs=1e-3)
    assert b == pytest.approx(hi, abs=1e-3)


def test_rates_counts_by_run():
    y = {"s1": 1, "s2": 0, "n1": 1, "n2": 0, "n3": 0, "m1": 1}
    cls = {"s1": "severe", "s2": "severe", "n1": "normal", "n2": "normal", "n3": "normal", "m1": "moderate"}
    r = rates(y, cls)
    assert (r["recall"].count, r["recall"].n) == (1, 2)
    assert (r["fpr_strict"].count, r["fpr_strict"].n) == (1, 3)
    assert (r["fpr_field"].count, r["fpr_field"].n) == (2, 4)
    assert "50.0%" in str(r["recall"])


def test_threshold_grid():
    np.testing.assert_allclose(threshold_grid([-3.2, 1.1, None]), np.arange(-3.5, 1.51, 0.5))


def _levels():
    """重度パンク（S）は −2 dB 前後がずっと続く。正常（N）は −10 dB 前後で、段差で1区間だけ −2 dB。"""
    lv = {}
    for i in range(10):
        lv[f"S{i}"] = [-2.0 + 0.1 * i] * 10
    for i in range(10):
        vals = [-10.0 + 0.1 * i] * 10
        vals[3] = -1.5                      # 段差1つ
        lv[f"N{i}"] = vals
    cls = {k: ("severe" if k.startswith("S") else "normal") for k in lv}
    return lv, cls


def test_search_prefers_k2_when_single_bumps():
    """段差1つで誤検知する正常の走行があるとき、k=1 では誤検知率 100%、k=2 で 0% になる。"""
    lv, cls = _levels()
    res = search_threshold_k(lv, cls)
    assert res.met_limit and res.criterion == "fpr<=0.10"
    assert res.k == 2
    assert res.recall == 1.0 and res.fpr_strict == 0.0
    assert -10.0 < res.threshold_db <= -1.1
    y = apply_threshold_k(lv, res.threshold_db, res.k)
    assert all(y[k] == 1 for k in lv if k.startswith("S"))
    assert all(y[k] == 0 for k in lv if k.startswith("N"))


def test_search_tie_rules_pick_middle_threshold():
    """検知率・誤検知率・k が同じ候補が並ぶときは、分布の真ん中（中央値）に近い T を選ぶ。"""
    lv = {"S": [0.0] * 5, "N": [-20.0] * 5}
    res = search_threshold_k(lv, {"S": "severe", "N": "normal"})
    assert res.k == 1
    assert res.threshold_db == pytest.approx(-10.0)     # 中央値 −10 dB
    assert res.n_edge_excluded > 0                       # 端（−20 以下）は候補にしない


def test_search_falls_back_to_25_then_youden():
    """10% を満たせなければ 25%、それもなければユーデン指数（met_limit = False）。"""
    # 正常 5 走行のうち 1 走行（20%）が重度パンクと同じ値
    lv = {f"S{i}": [0.0] * 5 for i in range(5)}
    lv.update({f"N{i}": [-10.0] * 5 for i in range(4)})
    lv["N4"] = [0.0] * 5
    cls = {k: ("severe" if k.startswith("S") else "normal") for k in lv}
    res = search_threshold_k(lv, cls)
    assert res.criterion == "fpr<=0.25" and res.met_limit
    assert res.recall == 1.0 and res.fpr_strict == pytest.approx(0.2)

    # 正常の半分が重度パンクと同じ値 → 25% も満たせない
    lv2 = {f"S{i}": [0.0] * 5 for i in range(4)}
    lv2.update({f"N{i}": ([0.0] if i < 2 else [-10.0]) * 5 for i in range(4)})
    cls2 = {k: ("severe" if k.startswith("S") else "normal") for k in lv2}
    res2 = search_threshold_k(lv2, cls2)
    assert res2.criterion == "youden" and not res2.met_limit


def test_search_ignores_moderate_and_excluded_segments():
    """中度の走行は T*・k の決め方に使わない（資料22 8.3 は FPR_strict）。除いた区間（None）は飛ばす。"""
    lv = {"S": [0.0, None, 0.0], "N": [-10.0, None, -10.0], "M": [5.0, 5.0, 5.0]}
    cls = {"S": "severe", "N": "normal", "M": "moderate"}
    res = search_threshold_k(lv, cls)
    assert res.recall == 1.0 and res.fpr_strict == 0.0
    assert res.k == 1                       # 同点なら k が小さいほう（資料22 8.3 ②）
    # S は「強い・除外・強い」で2回続いたと数える（連続を切らない）
    assert apply_threshold_k(lv, res.threshold_db, 2) == {"S": 1, "N": 0, "M": 1}
