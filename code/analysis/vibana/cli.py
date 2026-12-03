"""コマンド（README の「使い方」）。

    python -m vibana inventory  RAW_DIR --out OUT_DIR [--t-head 5]
    python -m vibana waveform   RAW_DIR --out OUT_DIR [--t-head 5] [--plot]
    python -m vibana features   RAW_DIR --out OUT_DIR [--signal a_v] [--t-head 5] [--t-move X]
    python -m vibana still-push RAW_DIR --out OUT_DIR [--plot]

RAW_DIR は Google Drive の raw/（T09 作業記録 5.2）。OUT_DIR は processed/ の下に
`<作った日>_<内容>_<コミットの短いID>` で作る（T09 作業記録 6.2）。出力は CSV で、
RE-A12 には入れない（.gitignore）。
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from . import __version__
from .acceptance import record_reason
from .constants import FS_NOMINAL, M, N, N_SEGMENTS_RIDE, T_HEAD_DEFAULT, T_MOVE_PERCENTILE, TRIM_STILL_PUSH
from .features import analyze_runs
from .loader import discover_runs, find_data_without_meta
from .orient import gravity_direction, project
from .segments import ride_window, round_half_up


def _commit() -> str:
    """このコードの Git のコミット（短い ID）。変更が残っていれば末尾に +dirty。"""
    here = Path(__file__).resolve().parent
    try:
        sha = subprocess.run(["git", "rev-parse", "--short=7", "HEAD"], cwd=here,
                             capture_output=True, text=True, check=True).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "--", "."], cwd=here,
                               capture_output=True, text=True, check=True).stdout.strip()
        return sha + ("+dirty" if dirty else "")
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


def _write_info(out: Path, command: str, args: argparse.Namespace) -> None:
    info = {
        "command": command,
        "vibana_version": __version__,
        "commit": _commit(),
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "args": {k: (str(v) if isinstance(v, Path) else v) for k, v in vars(args).items() if k != "func"},
    }
    (out / "run_info.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")


# --- inventory：記録の一覧（K-046・K-026） -------------------------------------

def cmd_inventory(args: argparse.Namespace) -> None:
    runs = discover_runs(args.raw)
    rows = []
    for run in runs:
        try:
            n = run.n_samples if run.data_path.exists() else 0
            data_ok = run.data_path.exists()
        except ValueError:                   # 列名が違う・数字でない行がある
            n, data_ok = 0, False
        fs = run.fs_effective
        window = ride_window(n, args.t_head, args.n_segments)
        need = round_half_up(args.t_head * FS_NOMINAL) + args.n_segments * M
        rows.append({
            "key": run.key,
            "session_dir": run.session_dir,
            "run_id": run.run_id,
            "session_id": run.session_id,
            "run_id_dup": run.meta.get("run_id_dup", ""),
            "motion_state": run.motion,
            "tire_state": run.tire_state,
            "surface_type": run.surface,
            "pressure_kpa": run.meta.get("pressure_kpa", ""),
            "label_check": run.meta.get("label_check", ""),
            "status": run.meta.get("status", ""),
            "fw_excluded": run.meta.get("excluded", ""),
            "fw_excluded_reason": run.meta.get("excluded_reason", ""),
            "config_id": run.meta.get("config_id", ""),
            "pc_reason": record_reason(run, args.allow_synth) or ("" if window or run.motion != "RIDE" else "short_record"),
            "fs_effective_hz": fs,
            "n_samples": n,
            "length_s": n / fs if fs else np.nan,
            "record_duration_s": run.meta.get("record_duration_s", ""),
            "reaches_window": bool(window) if run.motion == "RIDE" else "",
            "spare_after_window_s": (n - need) / FS_NOMINAL if run.motion == "RIDE" else "",
            "clip_rate": run.meta.get("clip_rate", ""),
            "data_file_ok": data_ok,
        })
    df = pd.DataFrame(rows)
    if not df.empty:
        counts = df["run_id"].value_counts()
        df["run_id_in_other_session"] = df["run_id"].map(lambda r: counts[r] > 1)
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    df.to_csv(out / "inventory.csv", index=False, encoding="utf-8")
    missing = find_data_without_meta(args.raw)
    pd.DataFrame({"data_without_meta": [str(p) for p in missing]}).to_csv(
        out / "data_without_meta.csv", index=False, encoding="utf-8")
    _write_info(out, "inventory", args)

    ride = df[df["motion_state"] == "RIDE"] if not df.empty else df
    print(f"記録 {len(df)} 件（走行 {len(ride)} 件）。メタのない生データ {len(missing)} 件")
    if not ride.empty:
        ok = ride["reaches_window"] == True  # noqa: E712
        print(f"T_head={args.t_head} 秒・区間 {args.n_segments} 個の解析窓に届く走行：{int(ok.sum())} / {len(ride)}")
        print(f"記録の長さ（走行）：最短 {ride['length_s'].min():.1f} 秒・中央値 {ride['length_s'].median():.1f} 秒")
    if not df.empty and df["run_id_in_other_session"].any():
        print("注意：別のセッションに同じ run_id があります（K-026）。inventory.csv の run_id_in_other_session を見てください")
    print(f"出力：{out}")


# --- waveform：1秒ごとの揺れの強さ（T_head を決めるため、K-046） ------------------

def cmd_waveform(args: argparse.Namespace) -> None:
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    runs = [r for r in discover_runs(args.raw) if r.motion == "RIDE" and r.data_path.exists()]
    for run in runs:
        acc = run.acc
        if len(acc) < N:
            continue
        u, _ = gravity_direction(acc)
        x = project(acc, u)
        n_sec = len(x) // N
        for s in range(n_sec):
            sub = x[s * N : (s + 1) * N]
            rows.append({"key": run.key, "second": s, "rms_a_v": float(np.sqrt(np.mean((sub - sub.mean()) ** 2)))})
    df = pd.DataFrame(rows)
    df.to_csv(out / "waveform_rms_per_second.csv", index=False, encoding="utf-8")
    _write_info(out, "waveform", args)
    print(f"{len(runs)} 走行の1秒ごとの揺れの強さ（a_v、平均を引いた RMS）を書き出しました：{out}")

    if args.plot and not df.empty:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        end = args.t_head + args.n_segments * 5
        for key, grp in df.groupby("key"):
            fig, ax = plt.subplots(figsize=(8, 3))
            ax.plot(grp["second"] + 0.5, grp["rms_a_v"], lw=1)
            ax.axvline(args.t_head, ls="--", lw=1)
            ax.axvline(end, ls="--", lw=1)
            ax.set_xlabel("time from sample 0 [s]")
            ax.set_ylabel("RMS of a_v per second [m/s²]")
            ax.set_title(f"{key}  (window {args.t_head:g}–{end:g} s)")
            fig.tight_layout()
            fig.savefig(out / f"waveform_{key.replace('/', '__')}.png", dpi=100)
            plt.close(fig)
        print("図（1走行1枚）も書き出しました。点線が解析窓の始まりと終わりです")


# --- features：区間ごとの PSD と全範囲の強さ -----------------------------------------

def cmd_features(args: argparse.Namespace) -> None:
    runs = discover_runs(args.raw)
    run_df, seg_df = analyze_runs(runs, args.signal, args.t_head, args.t_move, args.n_segments,
                                  args.trim, args.allow_synth)
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    run_df.to_csv(out / "runs.csv", index=False, encoding="utf-8")
    seg_df.to_csv(out / "segments.csv", index=False, encoding="utf-8")
    _write_info(out, "features", args)
    n_ex = int(run_df["excluded"].sum()) if not run_df.empty else 0
    print(f"記録 {len(run_df)} 件（除いたもの {n_ex} 件）、区間 {len(seg_df)} 件：{out}")
    if n_ex:
        print(run_df.loc[run_df["excluded"], "excluded_reason"].value_counts().to_string())
    if args.t_move is None:
        print("注意：T_move が未定なので、走行中ゲートはかけていません（資料22 6章）")


# --- still-push：T_move のもとの値（資料22 6.3、T18） ------------------------------

def cmd_still_push(args: argparse.Namespace) -> None:
    runs = [r for r in discover_runs(args.raw) if args.with_ride or r.motion in ("STILL", "PUSH")]
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    summary = []
    all_segs = []
    for signal in ("a_v", "ax"):
        run_df, seg_df = analyze_runs(runs, signal, args.t_head, None, args.n_segments, args.trim,
                                      args.allow_synth)
        if seg_df.empty:
            continue
        info = run_df.set_index("key")[["motion_state", "state_class", "tire_state", "excluded"]]
        seg_df = seg_df.join(info.rename(columns={"excluded": "run_excluded"}), on="key")
        ok = seg_df[~seg_df["excluded"].astype(bool) & ~seg_df["run_excluded"].astype(bool)]
        all_segs.append(ok.drop(columns=[c for c in ok.columns if c.startswith("G_")]))
        sp = ok[ok["motion_state"].isin(["STILL", "PUSH"])]
        if not sp.empty:
            summary.append({"signal": signal, "group": "STILL+PUSH", "n_segments": len(sp),
                            f"p{T_MOVE_PERCENTILE:g}": float(np.percentile(sp["A_5s_all"], T_MOVE_PERCENTILE)),
                            "max": float(sp["A_5s_all"].max())})
        for (motion, cls), grp in ok.groupby(["motion_state", "state_class"], dropna=False):
            summary.append({"signal": signal, "group": f"{motion}/{cls or '-'}", "n_segments": len(grp),
                            f"p{T_MOVE_PERCENTILE:g}": float(np.percentile(grp["A_5s_all"], T_MOVE_PERCENTILE)),
                            "min": float(grp["A_5s_all"].min()), "median": float(grp["A_5s_all"].median()),
                            "max": float(grp["A_5s_all"].max())})
    seg_out = pd.concat(all_segs, ignore_index=True) if all_segs else pd.DataFrame()
    seg_out.to_csv(out / "still_push_segments.csv", index=False, encoding="utf-8")
    sm = pd.DataFrame(summary)
    sm.to_csv(out / "still_push_summary.csv", index=False, encoding="utf-8")
    _write_info(out, "still-push", args)
    if not sm.empty:
        print(sm.to_string(index=False))
    print("T_move の候補は、group が STILL+PUSH の行の 99 パーセンタイル（主に使う信号は T22 で決める）。"
          "値を決めるのは T18 です")

    if args.plot and not seg_out.empty:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt

        for signal, grp_s in seg_out.groupby("signal"):
            fig, ax = plt.subplots(figsize=(8, 4))
            bins = np.logspace(np.log10(max(grp_s["A_5s_all"].min(), 1e-3)), np.log10(grp_s["A_5s_all"].max()), 40)
            for (motion, cls), grp in grp_s.groupby(["motion_state", "state_class"], dropna=False):
                ax.hist(grp["A_5s_all"], bins=bins, histtype="step", label=f"{motion}/{cls or '-'}")
            ax.set_xscale("log")
            ax.set_xlabel("A_5s(B_all) [m/s²]")
            ax.set_ylabel("segments")
            ax.set_title(f"A_5s(B_all) by motion/state  signal={signal}")
            ax.legend(fontsize=8)
            fig.tight_layout()
            fig.savefig(out / f"still_push_hist_{signal}.png", dpi=100)
            plt.close(fig)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="vibana", description="重度パンク検知 PoC の解析プログラム（T21）")
    sub = p.add_subparsers(dest="command", required=True)

    def common(sp: argparse.ArgumentParser) -> None:
        sp.add_argument("raw", type=Path, help="生データのフォルダ（Google Drive の raw/）")
        sp.add_argument("--out", type=Path, required=True, help="出力先のフォルダ")
        sp.add_argument("--t-head", type=float, default=T_HEAD_DEFAULT, help="解析窓の始まり（秒）【仮】")
        sp.add_argument("--n-segments", type=int, default=N_SEGMENTS_RIDE, help="解析窓の区間の数【仮】")
        sp.add_argument("--trim", type=float, default=TRIM_STILL_PUSH, help="静止・押し歩きで両端から除く秒数")
        sp.add_argument("--allow-synth", action="store_true",
                        help="合成データ（SYNTH_）も計算する。確かめ用で、閾値決め・評価には使わない")

    sp = sub.add_parser("inventory", help="記録の一覧と、解析窓に届くか（K-046・K-026）")
    common(sp)
    sp.set_defaults(func=cmd_inventory)

    sp = sub.add_parser("waveform", help="1秒ごとの揺れの強さ（T_head を決めるため）")
    common(sp)
    sp.add_argument("--plot", action="store_true", help="1走行1枚の図も書き出す")
    sp.set_defaults(func=cmd_waveform)

    sp = sub.add_parser("features", help="区間ごとの PSD と全範囲の強さ")
    common(sp)
    sp.add_argument("--signal", choices=["a_v", "ax"], default="a_v")
    sp.add_argument("--t-move", type=float, default=None, help="走行中ゲートの閾値（未定なら付けない）")
    sp.set_defaults(func=cmd_features)

    sp = sub.add_parser("still-push", help="静止・押し歩きの A_5s(B_all) と 99 パーセンタイル（T18）")
    common(sp)
    sp.add_argument("--with-ride", action="store_true", help="走行の区間も一緒に出して重ねる")
    sp.add_argument("--plot", action="store_true", help="分布の図も書き出す")
    sp.set_defaults(func=cmd_still_push)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    args.func(args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
