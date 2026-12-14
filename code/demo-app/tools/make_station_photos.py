"""デモ用のステーションの画像を作る（T44。資料38 4.3）。

HELLO CYCLING のアプリにあるステーションの写真は使えない（他社の写真・ロゴ。資料38 1章 No.1）ため、
自分たちで描いた絵を使う。メンバーが撮った写真があれば、同じ名前（station-<ステーションの番号>.jpg）で差し替える。

使い方: python3 code/demo-app/tools/make_station_photos.py <出力フォルダ>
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
    for sid, kind, seed in [("ST-01", "station", 1), ("ST-02", "park", 2), ("ST-03", "library", 3)]:
        surf = draw(kind, seed)
        png = out / f"_tmp_{sid}.png"
        surf.write_to_png(str(png))
        Image.open(png).convert("RGB").save(out / f"station-{sid}.jpg", quality=82)
        png.unlink()
        print("wrote", out / f"station-{sid}.jpg")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "StationPhotos")
