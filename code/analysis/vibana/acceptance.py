"""解析に使う走行の確認（資料22 4.1）。

満たさない走行は消さずに、理由を残す。理由の名前は資料22 4.1 のとおり
（`config_mismatch`・`short_record`・`few_subwindows` は【仮】）。
"""

from __future__ import annotations

from .constants import CONFIG_ID, SYNTH_PREFIX
from .loader import Run


def record_reason(run: Run, allow_synth: bool = False) -> str:
    """記録そのものの確認（表の上3行）。問題がなければ空文字を返す。

    - ファームの受入判定（`excluded = true` ならファームの理由）
    - 最後まで記録された（`status = FINISHED`）
    - 取得の設定がそろっている（`config_id`）
    - 合成データ（`SYNTH_`）は、allow_synth=True のとき以外は使わない（資料08 6章 P4）
    """
    if run.run_id.startswith(SYNTH_PREFIX) and not allow_synth:
        return "synthetic"
    if run.meta.get("status", "") != "FINISHED":
        return "incomplete_run"
    if run.meta.get("excluded", "").lower() == "true":
        return run.meta.get("excluded_reason", "") or "firmware_excluded"
    if run.meta.get("config_id", "") != CONFIG_ID:
        return "config_mismatch"
    return ""
