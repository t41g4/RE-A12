"""テスト用の合成データ（SYNTH_）を作る道具。

合成データは閾値決めにも評価にも使わない（資料08 6章 P4、旧仕様書 第44.6章）。
ファイルはテストのたびに一時フォルダに作り、リポジトリには置かない。
生成条件（周波数・振幅・雑音・サンプリング）は各テストの中に書く。
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from vibana.constants import CONFIG_ID, FS_NOMINAL, G0  # noqa: E402

FS = FS_NOMINAL


def sine(freq_hz: float, amp: float, n: int, fs: float = FS, phase: float = 0.0) -> np.ndarray:
    t = np.arange(n) / fs
    return amp * np.sin(2 * np.pi * freq_hz * t + phase)


def write_run(
    raw: Path,
    session: str,
    run_id: str,
    acc: np.ndarray,
    meta: dict[str, str] | None = None,
    fs_effective: float = FS,
    gravity_static: tuple[float, float, float] | None = (G0, 0.0, 0.0),
) -> None:
    """データ取得用ファーム v4.2.0 と同じ形の data・meta を書く（資料12 2.7）。"""
    acc = np.asarray(acc, dtype=float)
    n = len(acc)
    for sub in ("data", "meta", "fifo", "event"):
        (raw / session / sub).mkdir(parents=True, exist_ok=True)
    lines = [
        "# unit: m/s2, rad/s",
        "# fs_nominal_hz: 125.000",
        f"# config_id: {CONFIG_ID}",
        f"# run_id: {run_id}",
        "sample_index,t_us_nominal,ax,ay,az,gx,gy,gz",
    ]
    for i in range(n):
        ax, ay, az = acc[i]
        lines.append(f"{i},{int(i * 8000)},{ax:.3f},{ay:.3f},{az:.3f},0.000,0.000,0.000")
    (raw / session / "data" / f"{run_id}.csv").write_text("\n".join(lines) + "\n", encoding="utf-8")

    m = {
        "status": "FINISHED",
        "run_id": run_id,
        "config_id": CONFIG_ID,
        "fs_effective_hz": f"{fs_effective:.4f}",
        "record_duration_s": f"{n / fs_effective:.3f}",
        "excluded": "false",
        "excluded_reason": "",
        "session_id": session,
        "motion_state": "RIDE",
        "tire_state": "N",
        "surface_type": "FLAT",
    }
    if gravity_static is not None:
        m.update(gravity_x=f"{gravity_static[0]:.4f}", gravity_y=f"{gravity_static[1]:.4f}",
                 gravity_z=f"{gravity_static[2]:.4f}")
    else:
        m.update(gravity_x="", gravity_y="", gravity_z="")
    m.update(meta or {})
    body = ["key,value", "# --- 走行条件 ---"] + [f"{k},{v}" for k, v in m.items()]
    (raw / session / "meta" / f"{run_id}_meta.csv").write_text("\n".join(body) + "\n", encoding="utf-8")


def gravity_plus(signal_vertical: np.ndarray, direction=(1.0, 0.0, 0.0)) -> np.ndarray:
    """重力（G0）と鉛直の揺れを、direction の向きに置いた 3 軸の加速度。"""
    d = np.asarray(direction, dtype=float)
    d = d / np.linalg.norm(d)
    return np.outer(G0 + np.asarray(signal_vertical, dtype=float), d)


@pytest.fixture
def raw(tmp_path: Path) -> Path:
    p = tmp_path / "raw"
    p.mkdir()
    return p
