"""生データ・メタデータの読み込み（資料12 2.7、T09 作業記録 5.2）。

Google Drive の生データは次の形で置く（T09 作業記録 5.2）。

    raw/<session_id>/data/<run_id>.csv
    raw/<session_id>/meta/<run_id>_meta.csv
    raw/<session_id>/fifo/<run_id>_fifo.csv     （ここでは読まない）
    raw/<session_id>/event/<run_id>_event.csv   （ここでは読まない）

- `t_us_nominal` は仮の時刻なので使わない（資料22 4.2）。時刻はサンプル番号と
  メタの `fs_effective_hz` から作り直す。
- 同じ run_id が別のセッションにありうる（資料04 K-026）。走行は
  （セッションのフォルダ名, run_id）の組で区別する。
"""

from __future__ import annotations

import csv
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .constants import FS_NOMINAL, STATE_TO_CLASS

DATA_COLUMNS = ["sample_index", "t_us_nominal", "ax", "ay", "az", "gx", "gy", "gz"]


def read_meta(path: Path) -> dict[str, str]:
    """`key,value` のメタデータを辞書にする。`#` で始まる行と見出し行は飛ばす。"""
    meta: dict[str, str] = {}
    with open(path, encoding="utf-8", newline="") as f:
        for row in csv.reader(f):
            if not row or row[0].startswith("#"):
                continue
            key = row[0].strip()
            if key == "key":
                continue
            meta[key] = row[1].strip() if len(row) > 1 else ""
    return meta


def read_data(path: Path) -> tuple[dict[str, str], np.ndarray]:
    """生データ CSV を読む。戻り値は（先頭のコメント行の辞書, 8列の配列）。"""
    header: dict[str, str] = {}
    rows: list[list[float]] = []
    with open(path, encoding="utf-8", newline="") as f:
        columns_seen = False
        for line in f:
            line = line.rstrip("\r\n")
            if not line:
                continue
            if line.startswith("#"):
                body = line[1:].strip()
                if ":" in body:
                    k, v = body.split(":", 1)
                    header[k.strip()] = v.strip()
                continue
            if not columns_seen:
                cols = [c.strip() for c in line.split(",")]
                if cols != DATA_COLUMNS:
                    raise ValueError(f"{path}: 列名が想定と違う: {cols}")
                columns_seen = True
                continue
            rows.append([float(v) for v in line.split(",")])
    arr = np.asarray(rows, dtype=float).reshape(-1, len(DATA_COLUMNS))
    return header, arr


def _to_float(value: str | None) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except ValueError:
        return None


@dataclass
class Run:
    """1回分の記録（走行・静止・押し歩き）。"""

    session_dir: str            # raw/ の下のフォルダ名
    run_id: str
    meta: dict[str, str]
    data_path: Path
    meta_path: Path
    _acc: np.ndarray | None = field(default=None, repr=False)
    _sample_index: np.ndarray | None = field(default=None, repr=False)

    # --- メタから読む値 ---
    @property
    def key(self) -> str:
        """セッションをまたいで1つに決まる名前（K-026）。"""
        return f"{self.session_dir}/{self.run_id}"

    @property
    def session_id(self) -> str:
        return self.meta.get("session_id", "")

    @property
    def motion(self) -> str:
        return (self.meta.get("motion_state") or "RIDE").upper()

    @property
    def tire_state(self) -> str:
        return self.meta.get("tire_state", "").upper()

    @property
    def state_class(self) -> str:
        """normal・moderate・severe（ラベルがなければ空文字）。"""
        return STATE_TO_CLASS.get(self.tire_state, "")

    @property
    def surface(self) -> str:
        return self.meta.get("surface_type", "").upper()

    @property
    def fs_effective(self) -> float:
        fs = _to_float(self.meta.get("fs_effective_hz"))
        return fs if fs and fs > 0 else FS_NOMINAL

    @property
    def gravity_static(self) -> np.ndarray | None:
        """静止1秒の重力（メタの gravity_x/y/z）。無効なら None。"""
        vals = [_to_float(self.meta.get(k)) for k in ("gravity_x", "gravity_y", "gravity_z")]
        if any(v is None for v in vals):
            return None
        return np.asarray(vals, dtype=float)

    # --- 生データ ---
    def load(self) -> None:
        if self._acc is None:
            _, arr = read_data(self.data_path)
            self._sample_index = arr[:, 0].astype(int)
            self._acc = arr[:, 2:5]

    @property
    def acc(self) -> np.ndarray:
        """加速度（n×3、m/s²、ax・ay・az）。"""
        self.load()
        assert self._acc is not None
        return self._acc

    @property
    def sample_index(self) -> np.ndarray:
        self.load()
        assert self._sample_index is not None
        return self._sample_index

    @property
    def n_samples(self) -> int:
        return int(self.acc.shape[0])


def discover_runs(raw_dir: Path) -> list[Run]:
    """raw/ の下のすべての記録を見つける（メタデータを起点にする）。"""
    runs: list[Run] = []
    for meta_path in sorted(Path(raw_dir).glob("*/meta/*_meta.csv")):
        session_dir = meta_path.parent.parent.name
        run_id = meta_path.name[: -len("_meta.csv")]
        data_path = meta_path.parent.parent / "data" / f"{run_id}.csv"
        runs.append(Run(session_dir, run_id, read_meta(meta_path), data_path, meta_path))
    return runs


def find_data_without_meta(raw_dir: Path) -> list[Path]:
    """生データはあるのにメタデータがない記録（旧仕様書 第43.2.4章で起きたこと）。"""
    missing = []
    for data_path in sorted(Path(raw_dir).glob("*/data/*.csv")):
        meta_path = data_path.parent.parent / "meta" / f"{data_path.stem}_meta.csv"
        if not meta_path.exists():
            missing.append(data_path)
    return missing
