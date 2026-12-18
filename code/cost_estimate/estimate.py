"""資料41 費用対効果試算書の計算（再現用）。

使い方:  python3 estimate.py
数字はすべて PoC 前の見込み（【推測】【仮定】を含む）。前提と出典は資料41 3章。
"""
from dataclasses import dataclass, replace


@dataclass(frozen=True)
class Inputs:
    vehicles: float = 63_000            # 全国の車両数（台）
    puncture_rate: float = 1.94         # 1台あたり年間パンク件数（194%）
    report_rate: float = 0.30           # 申告率
    severe_share: float = 0.60          # 重度到達割合（重度で走られる割合）
    recall: float = 0.80                # 検知率
    fpr: float = 0.10                   # 誤検知率（重度でない走行あたり、FPR_field の扱い）
    rides_per_vehicle_day: float = 1.0  # 1台1日あたりの利用回数
    days: float = 365
    mech_wage: float = 2_000            # 整備・巡回の単価（円/時）
    cs_wage: float = 2_100              # CS の単価（円/時）
    cs_saved_min: float = 10            # 申告1件あたりの確認・処理の短縮（分）
    recovery_saved_yen: float = 2_000   # 緊急回収を計画回収にした差（円/件）
    inspect_saved_min: float = 10       # 真検知1件あたりの点検時間の短縮（分）
    fp_check_min: float = 5             # 誤検知1件あたりの確認時間（分）
    revenue: float = 3_990_910_000      # 年間売上（円。2025年3月期）
    found_earlier_days: float = 1.0     # 真検知で発見が早まる日数
    fp_stop_days: float = 0.5           # 誤検知で止まる日数
    accident_rate: float = 0.0005       # 事故化率
    accident_cost: float = 100_000      # 事故1件の対応費（円）
    maint_per_year: float = 29_200_000  # 年間保守費（円）
    device_cost: float = 2_800          # 機材費（円/台）
    comm_per_vehicle_year: float = 0    # 通信費（円/台/年）
    operating_loss: float = 618_230_000  # 営業損失（円。2025年3月期）
    rev_vehicles: float | None = None   # 1台1日売上の割り算に使う台数（None なら vehicles）


def run(p: Inputs) -> dict:
    punct = p.vehicles * p.puncture_rate
    reported = punct * p.report_rate
    unreported = punct - reported
    severe_unrep = unreported * p.severe_share
    tp = severe_unrep * p.recall
    fn = severe_unrep - tp
    rides = p.vehicles * p.rides_per_vehicle_day * p.days
    severe_rides = punct * p.severe_share          # スライドと同じ数え方（重度パンク1件＝1走行）
    nonsevere = rides - severe_rides
    fp = nonsevere * p.fpr
    rev_per_day = p.revenue / (p.rev_vehicles or p.vehicles) / p.days

    items = {
        "cs": reported * p.cs_saved_min / 60 * p.cs_wage,
        "recovery": tp * p.recovery_saved_yen,
        "inspect_gain": tp * p.inspect_saved_min / 60 * p.mech_wage,
        "inspect_fp": -fp * p.fp_check_min / 60 * p.mech_wage,
        "uptime_gain": tp * p.found_earlier_days * rev_per_day,
        "uptime_fp": -fp * p.fp_stop_days * rev_per_day,
        "accident": tp * p.accident_rate * p.accident_cost,
    }
    gross = sum(items.values())
    running = p.maint_per_year + p.comm_per_vehicle_year * p.vehicles
    net = gross - running
    initial = p.vehicles * p.device_cost
    gain_zero_fp = gross - items["inspect_fp"] - items["uptime_fp"] - running
    fp_unit_cost = p.fp_check_min / 60 * p.mech_wage + p.fp_stop_days * rev_per_day
    breakeven_fpr = max(gain_zero_fp, 0) / (nonsevere * fp_unit_cost)
    return dict(
        punct=punct, reported=reported, unreported=unreported, severe_unrep=severe_unrep,
        tp=tp, fn=fn, rides=rides, severe_rides=severe_rides, nonsevere=nonsevere, fp=fp,
        rev_per_day=rev_per_day, items=items, gross=gross, running=running, net=net,
        initial=initial, payback=(initial / net if net > 0 else None),
        first_year=net - initial, op_ratio=net / p.operating_loss,
        gain_zero_fp=gain_zero_fp,
        payback_zero_fp=(initial / gain_zero_fp if gain_zero_fp > 0 else None),
        breakeven_fpr=breakeven_fpr,
        alarm_false_share=(fp / (fp + tp) if fp + tp > 0 else 0),
    )


def man(x):  # 万円
    return f"{x/1e4:,.0f}万円"


def yrs(x):
    return "回収できない" if x is None else f"{x:.2f}年"


def show(title, p):
    r = run(p)
    print(f"\n== {title} ==")
    for k in ("punct", "reported", "severe_unrep", "tp", "fn", "rides", "fp"):
        print(f"  {k:14s} {r[k]:>14,.0f}")
    print(f"  1台1日売上      {r['rev_per_day']:.1f}円")
    for k, v in r["items"].items():
        print(f"  {k:14s} {v:>16,.0f}")
    print(f"  削減の合計      {r['gross']:>16,.0f}")
    print(f"  年間の費用      {r['running']:>16,.0f}")
    print(f"  年間純効果      {r['net']:>16,.0f} ({man(r['net'])})")
    print(f"  初期導入費      {r['initial']:>16,.0f}")
    print(f"  回収期間        {yrs(r['payback'])}  初年度 {man(r['first_year'])}  営業損失比 {r['op_ratio']*100:.1f}%")
    print(f"  誤検知0の純効果 {man(r['gain_zero_fp'])}  回収 {yrs(r['payback_zero_fp'])}")
    print(f"  損益分岐の誤検知率 {r['breakeven_fpr']*100:.2f}%  異常判定のうち誤検知 {r['alarm_false_share']*100:.1f}%")
    return r


if __name__ == "__main__":
    slide = Inputs(vehicles=58_000, recall=0.65, fpr=0.25, cs_wage=2_250)
    show("S0 スライドの再現（58,000台・65%/25%）", slide)
    base = Inputs()
    show("S1 最新値・旧目標（65%/25%）", replace(base, recall=0.65, fpr=0.25))
    show("S2 最新値・今の PoC の目標（80%/10%）＝基準", base)
    show("S3 LTE-M を足す場合（80%/10%）", replace(base, device_cost=4_800, comm_per_vehicle_year=1_500))

    print("\n== 感度：誤検知率（検知率 80%） ==")
    for f in (0.25, 0.10, 0.05, 0.02, 0.01, 0.005, 0.001, 0.0):
        r = run(replace(base, fpr=f))
        print(f"  {f*100:5.1f}%  FP {r['fp']:>12,.0f}  純効果 {man(r['net']):>14}  回収 {yrs(r['payback']):>10}  異常判定のうち誤検知 {r['alarm_false_share']*100:5.1f}%")
    print("\n== 感度：検知率（誤検知率 0 の上限と損益分岐） ==")
    for rc in (0.5, 0.65, 0.8, 0.9, 1.0):
        r = run(replace(base, recall=rc))
        print(f"  {rc*100:4.0f}%  TP {r['tp']:>8,.0f}  10%時 {man(r['net']):>12}  誤検知0 {man(r['gain_zero_fp']):>10} 回収 {yrs(r['payback_zero_fp']):>8}  分岐 {r['breakeven_fpr']*100:.2f}%")
    print("\n== 感度：1台1日あたりの利用回数 ==")
    for u in (0.5, 1.0, 1.5, 2.0):
        r = run(replace(base, rides_per_vehicle_day=u))
        print(f"  {u:3.1f}回  走行 {r['rides']:>12,.0f}  10%時 {man(r['net']):>12}  分岐 {r['breakeven_fpr']*100:.2f}%")
    print("\n== 感度：年間パンク発生率 ==")
    for pr in (1.0, 1.5, 1.94, 2.5):
        r = run(replace(base, puncture_rate=pr))
        print(f"  {pr*100:4.0f}%  TP {r['tp']:>8,.0f}  誤検知0 {man(r['gain_zero_fp']):>10} 回収 {yrs(r['payback_zero_fp']):>8}  分岐 {r['breakeven_fpr']*100:.2f}%")
    print("\n== 感度：申告率 ==")
    for rr in (0.1, 0.2, 0.3, 0.5):
        r = run(replace(base, report_rate=rr))
        print(f"  {rr*100:3.0f}%  TP {r['tp']:>8,.0f}  誤検知0 {man(r['gain_zero_fp']):>10} 回収 {yrs(r['payback_zero_fp']):>8}  分岐 {r['breakeven_fpr']*100:.2f}%")
    print("\n== 2本目の回線（LTE-M）を足す場合：回線の単価（部品代 +2,000円/台） ==")
    for c in (0, 300, 600, 1_000, 1_500):
        cells = []
        for f in (0.0, 0.01):
            r = run(replace(base, device_cost=4_800, comm_per_vehicle_year=c, fpr=f))
            cells.append(f"誤検知{f*100:.0f}%: {man(r['net'])} 回収 {yrs(r['payback'])}")
        print(f"  {c:5d}円/台/年  " + "  ".join(cells))
    for f in (0.0, 0.01):
        r = run(replace(base, fpr=f))
        print(f"  誤検知{f*100:.0f}% で純効果が0になる回線の単価: {r['net']/base.vehicles:,.0f}円/台/年")
