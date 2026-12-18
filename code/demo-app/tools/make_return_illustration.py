"""返却完了の画面（SA-14）に出す絵を作る（T44。資料38 4.14）。

HELLO CYCLING の返却完了の絵は他社のものなので使わず、自分たちで描いた絵にする（資料38 1章 No.1）。
丘の道に止めた自転車と、太陽・雲・木。線はオレンジ、塗りは黄色と淡い緑（アプリの色に合わせる）。

使い方: python3 code/demo-app/tools/make_return_illustration.py <出力ファイル>
必要: pip install cairocffi
"""
import math
import sys

import cairocffi as cairo

W, H = 900, 760
LINE = (0.82, 0.38, 0.16)
YELLOW = (0.98, 0.86, 0.45)
YELLOW_DEEP = (0.95, 0.74, 0.20)
GREEN = (0.86, 0.91, 0.76)
GREEN_DEEP = (0.74, 0.84, 0.62)
WHITE = (1, 1, 1)


def stroke_fill(ctx, fill, width=5):
    if fill is not None:
        ctx.set_source_rgb(*fill)
        ctx.fill_preserve()
    ctx.set_source_rgb(*LINE)
    ctx.set_line_width(width)
    ctx.stroke()


def cloud(ctx, x, y, s):
    """丸を重ねた雲。先に太い線を描き、上から白で塗って外側の線だけを残す"""
    circles = [(0, 0, 30), (34, -16, 36), (74, -4, 30), (100, 8, 22), (40, 10, 30)]
    ctx.set_source_rgb(*LINE)
    for dx, dy, r in circles:
        ctx.new_path()
        ctx.arc(x + dx * s, y + dy * s, r * s + 4, 0, 2 * math.pi)
        ctx.fill()
    ctx.set_source_rgb(*WHITE)
    for dx, dy, r in circles:
        ctx.new_path()
        ctx.arc(x + dx * s, y + dy * s, r * s, 0, 2 * math.pi)
        ctx.fill()


def bird(ctx, x, y, s):
    ctx.new_path()
    ctx.move_to(x - 16 * s, y)
    ctx.curve_to(x - 8 * s, y - 10 * s, x - 2 * s, y - 8 * s, x, y)
    ctx.curve_to(x + 2 * s, y - 8 * s, x + 8 * s, y - 10 * s, x + 16 * s, y)
    ctx.set_source_rgb(*LINE)
    ctx.set_line_width(4)
    ctx.stroke()


def tree(ctx, x, base, h):
    ctx.new_path()
    ctx.rectangle(x - 7, base - h * 0.42, 14, h * 0.42)
    stroke_fill(ctx, (0.95, 0.86, 0.70), 4)
    ctx.new_path()
    ctx.arc(x, base - h * 0.68, h * 0.30, 0, 2 * math.pi)
    stroke_fill(ctx, GREEN_DEEP, 5)


def bicycle(ctx, x, y, s):
    r = 64 * s
    wb = 196 * s
    ctx.set_line_cap(cairo.LINE_CAP_ROUND)
    ctx.set_line_join(cairo.LINE_JOIN_ROUND)
    for cx in (x, x + wb):
        ctx.new_path()
        ctx.arc(cx, y, r, 0, 2 * math.pi)
        stroke_fill(ctx, WHITE, 8 * s)
        ctx.set_line_width(2.5 * s)
        for k in range(10):
            a = k * math.pi / 5
            ctx.move_to(cx, y)
            ctx.line_to(cx + r * 0.95 * math.cos(a), y + r * 0.95 * math.sin(a))
        ctx.stroke()
    crank = (x + wb * 0.42, y)
    seat = (x + wb * 0.30, y - 110 * s)
    head = (x + wb * 0.80, y - 98 * s)
    ctx.set_source_rgb(*LINE)
    ctx.set_line_width(10 * s)
    ctx.new_path()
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
    ctx.move_to(*seat)
    ctx.line_to(seat[0] - 4 * s, seat[1] - 16 * s)
    ctx.stroke()
    ctx.new_path()
    ctx.rectangle(seat[0] - 34 * s, seat[1] - 28 * s, 52 * s, 12 * s)
    stroke_fill(ctx, YELLOW_DEEP, 4)
    ctx.set_source_rgb(*LINE)
    ctx.set_line_width(8 * s)
    ctx.move_to(*head)
    ctx.line_to(head[0] - 10 * s, head[1] - 30 * s)
    ctx.line_to(head[0] - 40 * s, head[1] - 34 * s)
    ctx.stroke()
    ctx.new_path()
    ctx.rectangle(head[0] + 4 * s, head[1] - 40 * s, 64 * s, 46 * s)
    stroke_fill(ctx, YELLOW, 5)
    ctx.set_line_width(2.5)
    for k in range(1, 4):
        ctx.move_to(head[0] + 4 * s + k * 16 * s, head[1] - 40 * s)
        ctx.line_to(head[0] + 4 * s + k * 16 * s, head[1] + 6 * s)
    ctx.stroke()
    # スタンド
    ctx.set_line_width(7 * s)
    ctx.move_to(x + wb * 0.42, y)
    ctx.line_to(x + wb * 0.34, y + 58 * s)
    ctx.stroke()


def main(out):
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    ctx = cairo.Context(surf)
    cx, cy, R = W / 2, 400, 330
    # 丸い背景（中だけに描く）
    ctx.save()
    ctx.arc(cx, cy, R, 0, 2 * math.pi)
    ctx.clip()
    ctx.set_source_rgb(1.0, 0.97, 0.86)
    ctx.paint()
    ctx.new_path()
    ctx.arc(640, 210, 58, 0, 2 * math.pi)
    stroke_fill(ctx, YELLOW, 5)
    ctx.new_path()
    ctx.move_to(0, 470)
    ctx.curve_to(180, 360, 330, 380, 470, 450)
    ctx.curve_to(610, 520, 760, 420, W, 440)
    ctx.line_to(W, H)
    ctx.line_to(0, H)
    ctx.close_path()
    stroke_fill(ctx, GREEN, 5)
    ctx.new_path()
    ctx.move_to(0, 560)
    ctx.curve_to(220, 500, 420, 520, 560, 560)
    ctx.curve_to(700, 600, 820, 560, W, 560)
    ctx.line_to(W, H)
    ctx.line_to(0, H)
    ctx.close_path()
    stroke_fill(ctx, YELLOW, 5)
    # 道
    ctx.new_path()
    ctx.move_to(300, H)
    ctx.curve_to(380, 640, 470, 560, 560, 520)
    ctx.line_to(600, 522)
    ctx.curve_to(540, 580, 500, 660, 520, H)
    ctx.close_path()
    stroke_fill(ctx, YELLOW_DEEP, 4)
    tree(ctx, 200, 520, 220)
    tree(ctx, 730, 470, 170)
    bicycle(ctx, 300, 600, 1.0)
    ctx.restore()
    ctx.new_path()
    ctx.arc(cx, cy, R, 0, 2 * math.pi)
    ctx.set_source_rgb(*LINE)
    ctx.set_line_width(6)
    ctx.stroke()
    cloud(ctx, 110, 150, 1.0)
    cloud(ctx, 640, 90, 0.9)
    bird(ctx, 330, 110, 1.2)
    bird(ctx, 380, 140, 0.9)
    surf.write_to_png(out)
    print("wrote", out)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "return-complete.png")
