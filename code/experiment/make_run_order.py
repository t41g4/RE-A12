"""資料09 データ収集計画書の実施順表を作る。

使い方:
    python3 make_run_order.py --md > ../../10_データ・検知/09_実施順表.md   # リポジトリに置く版
    python3 make_run_order.py > 09_実施順表.csv                            # 表計算に取り込む・印刷する版

CSV は .gitignore で除外されるので（実験データを入れない決まり。ADR-015）、
リポジトリには Markdown 版を置く。CSV は手元か Google Drive で作る。

決まりは資料09 6章のとおり（ADR-022）。
- 状態（空気圧）ごとにまとめて走る。空気圧を変える回数を減らすため。
- 1日に全部の状態を走り、状態の順番は日ごとにずらす。
- 同じ状態の中では、路面の順番をブロックごとにランダムにする。
- ライダー2人は、状態×路面の組ごとに半分ずつ走る（全日を通して数える）。
- 毎日の最初と最後に、基準走行（正常・規定空気圧付近・平坦路）を走る。
- 乱数の種（SEED）を固定し、誰が作っても同じ表になるようにする。
走行数・日数は【仮】。変えたら SEED と一緒に資料09 の改訂履歴に書く。
"""

import csv
import random
import sys

SEED = 20261203
DAYS = 3
SURFACES = ["FLAT", "STEP", "BLOCK"]
RIDERS = ["R1", "R2"]
REF_PER_DAY_EACH = 3  # 基準走行：毎日の最初と最後に各3本

# 圧の区分（STATE）→ (ラベル, 狙う空気圧, 本走行の本数, 加減速の本数)
BLOCKS = {
    "N": ("正常", "規定空気圧（仮 300）", 25, 10),
    "L": ("正常", "225", 25, 0),
    "M": ("中度", "125", 50, 10),
    "S": ("重度パンク", "0（抜ききり）", 50, 10),
}


# 評価での使い方（資料09 5章、資料08 3章）
USE = {
    ("本走行", "N"): "合否（誤検知率）",
    ("本走行", "L"): "合否（誤検知率）",
    ("本走行", "S"): "合否（検知率）",
    ("本走行", "M"): "参考（FPR_field）",
    "加減速": "参考（加減速）",
    "基準走行": "ずれの確認",
}


def split_even(total, parts, rng):
    """total を parts 個にできるだけ均等に分け、余りの行き先をランダムにする。"""
    base, rem = divmod(total, parts)
    counts = [base] * parts
    for i in rng.sample(range(parts), rem):
        counts[i] += 1
    return counts


def main():
    rng = random.Random(SEED)

    # 状態×路面×日 ごとの本数を決める
    # 状態×路面×日 ごとのライダーの並び。組ごとに全日を通してライダーが半分ずつになるようにする
    plan = {}  # (state, kind, surface, day) -> ライダーのリスト
    for state, (_, _, n_main, n_acc) in BLOCKS.items():
        for kind, n in (("本走行", n_main), ("加減速", n_acc)):
            if n == 0:
                continue
            for surf, n_surf in zip(SURFACES, split_even(n, len(SURFACES), rng)):
                first, second = rng.sample(RIDERS, 2)
                riders = [first if i % 2 == 0 else second for i in range(n_surf)]
                rng.shuffle(riders)
                start = 0
                for day, n_day in enumerate(split_even(n_surf, DAYS, rng)):
                    chunk = riders[start:start + n_day]
                    start += n_day
                    # 同じ日の中では、同じライダーが続けて走るように並べる
                    lead = rng.choice(RIDERS)
                    chunk.sort(key=lambda r: r != lead)
                    plan[(state, kind, surf, day)] = chunk

    # 状態の順番：ランダムな並びを、日ごとに1つずつずらす
    base_order = list(BLOCKS)
    rng.shuffle(base_order)

    serial = {}  # run_id の連番（状態×路面×区分ごと）

    def next_run_id(state, surf, kind):
        key = (state, surf, kind)
        serial[key] = serial.get(key, 0) + 1
        n = serial[key]
        if kind == "加減速":
            return f"{state}_{surf}_ACC{n:02d}"
        if kind == "基準走行":
            return f"{state}_{surf}_REF{n:02d}"
        return f"{state}_{surf}_{n:03d}"

    rows = []
    run_order = 0
    for day in range(DAYS):
        session_order = 0
        order = base_order[day % len(base_order):] + base_order[:day % len(base_order)]

        def add(state, surf, kind, rider):
            nonlocal run_order, session_order
            run_order += 1
            session_order += 1
            label, target, _, _ = BLOCKS[state]
            rows.append({
                "run_order": run_order,
                "日": f"{day + 1}日目",
                "session_order": session_order,
                "区分": kind,
                "ラベル": label,
                "STATE": state,
                "狙う空気圧_kPa": target,
                "SURF": surf,
                "run_id": next_run_id(state, surf, kind),
                "ライダー": rider,
                "NOTE": "ACCEL" if kind == "加減速" else ("REF" if kind == "基準走行" else ""),
                "使い方": USE[(kind, state)] if (kind, state) in USE else USE[kind],
            })

        def add_ref():
            first = rng.choice(RIDERS)
            for i in range(REF_PER_DAY_EACH):
                add("N", "FLAT", "基準走行", RIDERS[(RIDERS.index(first) + i) % 2])

        add_ref()
        for state in order:
            surfs = SURFACES[:]
            rng.shuffle(surfs)
            for surf in surfs:
                for kind in ("本走行", "加減速"):
                    for rider in plan.get((state, kind, surf, day), []):
                        add(state, surf, kind, rider)
        add_ref()

    cols = list(rows[0].keys())
    if "--md" in sys.argv:
        print("# 実施順表（資料09 データ収集計画書 6.3）")
        print()
        print(f"このファイルは `code/experiment/make_run_order.py --md` で作った（SEED = {SEED}）。手で直さない。")
        print("条件を変えるときはプログラムを直して作り直し、資料09 の改訂履歴に書く。")
        print()
        for day in range(DAYS):
            day_rows = [r for r in rows if r["日"] == f"{day + 1}日目"]
            print(f"## {day + 1}日目（{len(day_rows)}本）")
            print()
            print("| " + " | ".join(cols) + " |")
            print("|" + "|".join("---" for _ in cols) + "|")
            for r in day_rows:
                print("| " + " | ".join(str(r[c]) for c in cols) + " |")
            print()
        return
    w = csv.DictWriter(sys.stdout, fieldnames=cols, lineterminator="\n")
    w.writeheader()
    w.writerows(rows)


if __name__ == "__main__":
    main()
