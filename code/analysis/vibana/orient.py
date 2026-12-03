"""重力の向き・a_v・傾き（資料22 3章）。

    g_run = 解析に使う範囲の3軸それぞれの平均
    u     = g_run / |g_run|
    a_v   = ax·u_x + ay·u_y + az·u_z     （重力方向への射影。主に解析する信号【仮】）

- a_v には重力がそのまま残るが、サブ窓ごとに平均を引くので解析には響かない（資料22 3.2）。
- 「取り付けの傾き」は静止1秒の値（tilt_x_deg）。走行中の値（tilt_run_deg）は
  a_v の向きを確かめるためのもので、取り付けの傾きとは呼ばない（資料22 3.3）。
"""

from __future__ import annotations

import numpy as np

from .constants import G0


def gravity_direction(acc: np.ndarray) -> tuple[np.ndarray, float]:
    """3軸の平均の向き u と、その大きさ |g_run| を返す。acc は n×3。"""
    g_run = np.asarray(acc, dtype=float).mean(axis=0)
    norm = float(np.linalg.norm(g_run))
    if norm == 0.0:
        raise ValueError("3軸の平均が 0 で、重力の向きを決められない")
    return g_run / norm, norm


def project(acc: np.ndarray, u: np.ndarray) -> np.ndarray:
    """各サンプルを u の向きに射影する（a_v）。"""
    return np.asarray(acc, dtype=float) @ np.asarray(u, dtype=float)


def angle_between_deg(a: np.ndarray, b: np.ndarray) -> float:
    a = np.asarray(a, dtype=float) / np.linalg.norm(a)
    b = np.asarray(b, dtype=float) / np.linalg.norm(b)
    return float(np.degrees(np.arccos(np.clip(np.dot(a, b), -1.0, 1.0))))


def tilt_from_x_deg(vec: np.ndarray) -> float:
    """X 軸と鉛直（vec の向き）のなす角 arccos(|v_x| / |v|)（資料23 3.5）。"""
    vec = np.asarray(vec, dtype=float)
    return float(np.degrees(np.arccos(np.clip(abs(vec[0]) / np.linalg.norm(vec), 0.0, 1.0))))


def quality(acc_window: np.ndarray, gravity_static: np.ndarray | None) -> dict[str, float | bool | None]:
    """走行ごとの品質の値（資料22 3.3）。判定には使わない。"""
    u, g_norm = gravity_direction(acc_window)
    out: dict[str, float | bool | None] = {
        "g_run_norm": g_norm,
        "g_run_norm_flag": abs(g_norm - G0) / G0 > 0.05,
        "tilt_run_deg": tilt_from_x_deg(u),
        "tilt_x_deg": None,
        "u_diff_deg": None,
    }
    if gravity_static is not None and np.linalg.norm(gravity_static) > 0:
        out["tilt_x_deg"] = tilt_from_x_deg(gravity_static)
        out["u_diff_deg"] = angle_between_deg(u, gravity_static)
    return out
