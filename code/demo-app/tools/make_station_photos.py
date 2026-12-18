"""デモ用のステーションの画像を作る（T44。資料38 4.3）。

HELLO CYCLING のアプリにあるステーションの写真は使えない（他社の写真・ロゴ。資料38 1章 No.1）ため、
自分たちで描いた絵を使う。メンバーが撮った写真があれば、同じ名前（station-<ステーションの番号>.jpg）で差し替える。

使い方: python3 code/demo-app/tools/make_station_photos.py <出力フォルダ> [ステーションの番号 ...]
（番号を並べると、その分だけ作る。例: ... DemoApp/StationPhotos ST-04 ST-05）
必要: pip install cairocffi pillow
"""
import math
import random
import sys
from pathlib import Path

import cairocffi as cairo
from PIL import Image

W, H = 1200, 860


def rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


def sky(ctx, top, bottom):
    g = cairo.LinearGradient(0, 0, 0, H * 0.6)
    g.add_color_stop_rgb(0, *rgb(top))
    g.add_color_stop_rgb(1, *rgb(bottom))
    ctx.set_source(g)
    ctx.rectangle(0, 0, W, H)
    ctx.fill()


def cloud(ctx, x, y, s):
    ctx.set_source_rgba(1, 1, 1, 0.85)
    for dx, dy, r in [(0, 0, 38), (40, -18, 46), (88, 0, 36), (46, 12, 40)]:
        ctx.arc(x + dx * s, y + dy * s, r * s, 0, 2 * math.pi)
        ctx.fill()


def tree(ctx, x, base, h, color, rnd):
    ctx.set_source_rgb(*rgb("#6b5b45"))
    ctx.rectangle(x - 9, base - h * 0.45, 18, h * 0.45)
    ctx.fill()
    c = rgb(color)
    for _ in range(9):
        r = h * rnd.uniform(0.16, 0.26)
        cx = x + rnd.uniform(-h * 0.22, h * 0.22)
        cy = base - h * rnd.uniform(0.5, 0.95)
        shade = rnd.uniform(-0.06, 0.06)
        ctx.set_source_rgb(*(min(max(v + shade, 0), 1) for v in c))
        ctx.arc(cx, cy, r, 0, 2 * math.pi)
        ctx.fill()


def building(ctx, x, w, h, base, color, windows=True):
    ctx.set_source_rgb(*rgb(color))
    ctx.rectangle(x, base - h, w, h)
    ctx.fill()
    if windows:
        ctx.set_source_rgba(1, 1, 1, 0.55)
        for wy in range(int(base - h + 18), int(base - 30), 34):
            for wx in range(int(x + 14), int(x + w - 24), 30):
                ctx.rectangle(wx, wy, 16, 20)
                ctx.fill()


def ground(ctx, horizon, color, tile=True):
    ctx.set_source_rgb(*rgb(color))
    ctx.rectangle(0, horizon, W, H - horizon)
    ctx.fill()
    if tile:
        ctx.set_source_rgba(0, 0, 0, 0.07)
        ctx.set_line_width(2)
        y, step = horizon + 8, 10
        while y < H:
            ctx.move_to(0, y)
            ctx.line_to(W, y)
            ctx.stroke()
            step *= 1.18
            y += step
        for i in range(-12, 13):
            ctx.move_to(W / 2 + i * 26, horizon)
            ctx.line_to(W / 2 + i * 190, H)
            ctx.stroke()


def rack(ctx, x0, y, n):
    ctx.set_source_rgb(*rgb("#f4f5f6"))
    ctx.set_line_width(10)
    ctx.set_line_cap(cairo.LINE_CAP_ROUND)
    for i in range(n):
        x = x0 + i * 120
        ctx.move_to(x, y)
        ctx.curve_to(x, y - 90, x + 60, y - 90, x + 60, y)
        ctx.stroke()


def bicycle(ctx, x, y, s, color):
    """横から見た自転車（前かごつき）。x, y は後輪の中心"""
    r = 62 * s
    wb = 190 * s
    ctx.set_line_cap(cairo.LINE_CAP_ROUND)
    ctx.set_line_join(cairo.LINE_JOIN_ROUND)
    ctx.set_source_rgb(*rgb("#2b2f36"))
    ctx.set_line_width(9 * s)
    for cx in (x, x + wb):
        ctx.arc(cx, y, r, 0, 2 * math.pi)
        ctx.stroke()
    ctx.set_source_rgba(0.6, 0.62, 0.66, 0.9)
    ctx.set_line_width(1.6 * s)
    for cx in (x, x + wb):
        for k in range(12):
            a = k * math.pi / 6
            ctx.move_to(cx, y)
            ctx.line_to(cx + r * 0.92 * math.cos(a), y + r * 0.92 * math.sin(a))
            ctx.stroke()
    crank = (x + wb * 0.42, y)
    seat = (x + wb * 0.30, y - 108 * s)
    head = (x + wb * 0.80, y - 96 * s)
    ctx.set_source_rgb(*rgb(color))
    ctx.set_line_width(11 * s)
    ctx.move_to(x, y)
    ctx.line_to(*crank)
    ctx.line_to(*seat)
    ctx.close_path()
    ctx.stroke()
    ctx.move_to(*crank)
    ctx.curve_to(crank[0] + 40 * s, y - 20 * s, head[0] - 40 * s, head[1] + 30 * s, *head)
    ctx.stroke()
    ctx.move_to(*head)
    ctx.line_to(x + wb, y)
    ctx.stroke()
    ctx.set_source_rgb(*rgb("#2b2f36"))
    ctx.set_line_width(8 * s)
    ctx.move_to(seat[0], seat[1])
    ctx.line_to(seat[0] - 6 * s, seat[1] - 18 * s)
    ctx.stroke()
    ctx.rectangle(seat[0] - 36 * s, seat[1] - 28 * s, 54 * s, 12 * s)
    ctx.fill()
    ctx.move_to(*head)
    ctx.line_to(head[0] - 10 * s, head[1] - 30 * s)
    ctx.line_to(head[0] - 40 * s, head[1] - 34 * s)
    ctx.stroke()
    ctx.set_source_rgb(*rgb("#7a6a55"))
    ctx.rectangle(head[0] + 4 * s, head[1] - 38 * s, 62 * s, 44 * s)
    ctx.fill()
    ctx.set_source_rgb(*rgb("#2b2f36"))
    ctx.arc(crank[0], crank[1], 14 * s, 0, 2 * math.pi)
    ctx.fill()


def sign(ctx, x, base, text):
    ctx.set_source_rgb(*rgb("#8c9096"))
    ctx.rectangle(x + 34, base - 70, 12, 70)
    ctx.fill()
    ctx.set_source_rgb(*rgb("#f8c21a"))
    ctx.rectangle(x, base - 210, 80, 140)
    ctx.fill()
    ctx.set_source_rgb(*rgb("#2b2f36"))
    ctx.select_font_face("sans-serif", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
    ctx.set_font_size(22)
    for i, line in enumerate(text.split("\n")):
        x_advance = ctx.text_extents(line)[4]
        ctx.move_to(x + 40 - x_advance / 2, base - 170 + i * 30)
        ctx.show_text(line)


def shopfront(ctx, x, w, base, wall, awning, rnd):
    """商店街の店1軒（壁・2階の窓・日よけの縞・ガラス戸）"""
    ctx.set_source_rgb(*rgb(wall))
    ctx.rectangle(x, base - 300, w, 300)
    ctx.fill()
    ctx.set_source_rgba(1, 1, 1, 0.6)
    for wx in range(int(x + 22), int(x + w - 40), 56):
        ctx.rectangle(wx, base - 270, 34, 44)
        ctx.fill()
    # 日よけ（縞）
    top, depth = base - 190, 46
    n = 6
    for i in range(n):
        ctx.set_source_rgb(*rgb(awning if i % 2 == 0 else "#f7f4ee"))
        x0, x1 = x + w * i / n, x + w * (i + 1) / n
        ctx.move_to(x0, top)
        ctx.line_to(x1, top)
        ctx.line_to(x1 + 6, top + depth)
        ctx.line_to(x0 + 6, top + depth)
        ctx.close_path()
        ctx.fill()
    # ガラス戸と品物の箱
    ctx.set_source_rgb(*rgb("#bfd6e3"))
    ctx.rectangle(x + 16, top + depth + 10, w - 32, base - top - depth - 10)
    ctx.fill()
    for _ in range(4):
        ctx.set_source_rgb(rnd.uniform(0.5, 0.95), rnd.uniform(0.45, 0.85), rnd.uniform(0.35, 0.7))
        bx = x + 24 + rnd.uniform(0, w - 90)
        ctx.rectangle(bx, base - 46, 40, 46)
        ctx.fill()


def arcade_gate(ctx, cx, base, text):
    """商店街の入口のアーチ（看板の文字は架空）"""
    ctx.set_source_rgb(*rgb("#7d8590"))
    ctx.rectangle(cx - 311, base - 230, 22, 230)
    ctx.rectangle(cx + 289, base - 230, 22, 230)
    ctx.fill()
    ctx.set_line_width(22)
    ctx.arc(cx, base - 230, 300, math.pi, 2 * math.pi)
    ctx.stroke()
    ctx.set_source_rgb(*rgb("#2f6f9f"))
    ctx.rectangle(cx - 170, base - 560, 340, 64)
    ctx.fill()
    ctx.set_source_rgb(1, 1, 1)
    ctx.select_font_face("sans-serif", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
    ctx.set_font_size(40)
    xb, yb, tw, th, xa, ya = ctx.text_extents(text)
    ctx.move_to(cx - tw / 2 - xb, base - 528 - th / 2 - yb)
    ctx.show_text(text)


def campus(ctx, horizon):
    """大学の門と校舎（れんがの壁・時計の塔・門柱）"""
    ctx.set_source_rgb(*rgb("#b5654a"))
    ctx.rectangle(120, horizon - 300, 960, 300)
    ctx.fill()
    ctx.set_source_rgb(*rgb("#a35a41"))
    ctx.rectangle(500, horizon - 470, 200, 470)
    ctx.fill()
    ctx.set_source_rgb(*rgb("#8e4c37"))
    ctx.move_to(480, horizon - 470)
    ctx.line_to(600, horizon - 560)
    ctx.line_to(720, horizon - 470)
    ctx.close_path()
    ctx.fill()
    # 時計
    ctx.set_source_rgb(*rgb("#f6f2e9"))
    ctx.arc(600, horizon - 390, 48, 0, 2 * math.pi)
    ctx.fill()
    ctx.set_source_rgb(*rgb("#3b3b3b"))
    ctx.set_line_width(6)
    ctx.move_to(600, horizon - 390)
    ctx.line_to(600, horizon - 424)
    ctx.move_to(600, horizon - 390)
    ctx.line_to(624, horizon - 378)
    ctx.stroke()
    # 窓
    ctx.set_source_rgba(1, 1, 1, 0.55)
    for wx in list(range(150, 480, 60)) + list(range(740, 1060, 60)):
        for wy in (horizon - 260, horizon - 160):
            ctx.rectangle(wx, wy, 30, 52)
            ctx.fill()
    # 門柱と低い塀
    ctx.set_source_rgb(*rgb("#d9d4ca"))
    ctx.rectangle(0, horizon - 40, 330, 40)
    ctx.rectangle(870, horizon - 40, 330, 40)
    ctx.fill()
    ctx.set_source_rgb(*rgb("#c9c3b7"))
    ctx.rectangle(300, horizon - 150, 50, 150)
    ctx.rectangle(850, horizon - 150, 50, 150)
    ctx.fill()


def draw(kind, seed):
    rnd = random.Random(seed)
    surf = cairo.ImageSurface(cairo.FORMAT_RGB24, W, H)
    ctx = cairo.Context(surf)
    horizon = 560
    if kind == "station":
        sky(ctx, "#8ec5ef", "#e6f2fb")
        cloud(ctx, 180, 120, 1.2)
        cloud(ctx, 820, 90, 0.9)
        building(ctx, 60, 260, 300, horizon, "#c9ccd2")
        building(ctx, 340, 200, 220, horizon, "#dfe1e5")
        building(ctx, 760, 380, 340, horizon, "#cfd3d9")
        ctx.set_source_rgb(*rgb("#9aa0a8"))
        ctx.rectangle(560, horizon - 150, 180, 150)
        ctx.fill()
        ground(ctx, horizon, "#b9b2a6")
        frame = "#e9eaec"
    elif kind == "park":
        sky(ctx, "#9fd0f2", "#eef7fd")
        cloud(ctx, 260, 110, 1.0)
        for i, x in enumerate([40, 170, 300, 880, 1010, 1150]):
            tree(ctx, x, horizon + 10, rnd.uniform(300, 380), "#5f9a52" if i % 2 else "#6fae5d", rnd)
        ctx.set_source_rgb(*rgb("#9cc58a"))
        ctx.rectangle(0, horizon - 10, W, 60)
        ctx.fill()
        ground(ctx, horizon + 40, "#c2b49c")
        frame = "#f1f1f1"
    elif kind == "shops":
        sky(ctx, "#a6cdea", "#eaf3fa")
        cloud(ctx, 760, 100, 1.0)
        for i, (wall, awn) in enumerate([("#e9d8c4", "#d2553f"), ("#dfe3e8", "#2f7d5b"), ("#efe1cf", "#e0a12e"), ("#e2dcd2", "#3a6ea5")]):
            shopfront(ctx, i * 300, 300, horizon, wall, awn, rnd)
        arcade_gate(ctx, 600, horizon, "DEMO SHOPS")
        ground(ctx, horizon, "#c4bcb0")
        frame = "#eceff1"
    elif kind == "campus":
        sky(ctx, "#93c7ee", "#e8f3fb")
        cloud(ctx, 220, 130, 1.0)
        cloud(ctx, 930, 90, 0.8)
        tree(ctx, 70, horizon + 10, 330, "#5f9a52", rnd)
        tree(ctx, 1140, horizon + 10, 350, "#6fae5d", rnd)
        campus(ctx, horizon)
        ground(ctx, horizon, "#bfb8ab")
        frame = "#e7e9ec"
    else:
        sky(ctx, "#b5d6ee", "#f0f5f9")
        cloud(ctx, 900, 120, 1.1)
        building(ctx, 160, 880, 260, horizon, "#e3dccd", windows=False)
        ctx.set_source_rgb(*rgb("#cfc5b1"))
        ctx.move_to(130, horizon - 260)
        ctx.line_to(600, horizon - 360)
        ctx.line_to(1070, horizon - 260)
        ctx.close_path()
        ctx.fill()
        ctx.set_source_rgb(*rgb("#f5f1e8"))
        for i in range(7):
            ctx.rectangle(230 + i * 120, horizon - 230, 34, 230)
            ctx.fill()
        ground(ctx, horizon, "#bdb8ae")
        frame = "#e6e7ea"
    rack(ctx, 230, horizon + 190, 6)
    bicycle(ctx, 250, horizon + 200, 1.0, frame)
    bicycle(ctx, 620, horizon + 205, 1.0, frame)
    sign(ctx, 1000, horizon + 230, "DEMO\nSTA\nTION")
    return surf


def main(out):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    stations = [("ST-01", "station", 1), ("ST-02", "park", 2), ("ST-03", "library", 3),
                ("ST-04", "shops", 4), ("ST-05", "campus", 5)]  # ST-04・05 は T62 で足した（ADR-056）
    only = set(sys.argv[2:])  # 番号を並べると、その分だけ作る（例: ST-04 ST-05）
    for sid, kind, seed in [x for x in stations if not only or x[0] in only]:
        surf = draw(kind, seed)
        png = out / f"_tmp_{sid}.png"
        surf.write_to_png(str(png))
        Image.open(png).convert("RGB").save(out / f"station-{sid}.jpg", quality=82)
        png.unlink()
        print("wrote", out / f"station-{sid}.jpg")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "StationPhotos")
