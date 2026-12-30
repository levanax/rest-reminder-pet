"""Generate a dark rounded-square app icon with a white pause mark."""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "src-tauri" / "icons" / "icon.png"
SIZE = 1024
RADIUS = 220
BG = (13, 17, 23, 255)
FG = (255, 255, 255, 255)

# Pause bars: wide enough to survive 16–32px tray scaling, with margin from the rounded corners.
BAR_W = 176
BAR_H = 500
BAR_GAP = 120
BAR_RADIUS = 40
PAUSED_OUT = ROOT / "src-tauri" / "icons" / "icon-paused.png"
PAUSED_BG = (92, 64, 24, 255)


def rounded_rect_mask(size: int, radius: int) -> Image.Image:
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return m


def draw_play_mark(draw: ImageDraw.ImageDraw) -> None:
    # Right-pointing triangle: paused tray state should read as “可继续”.
    draw.polygon([(392, 268), (392, 756), (748, 512)], fill=FG)


def make_icon(bg: tuple[int, int, int, int], draw_mark) -> Image.Image:
    layer = Image.new("RGBA", (SIZE, SIZE), bg)
    mask = rounded_rect_mask(SIZE, RADIUS)
    base = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    base.paste(layer, (0, 0), mask)
    draw_mark(ImageDraw.Draw(base))
    return base


def draw_pause_mark(draw: ImageDraw.ImageDraw) -> None:
    total_w = BAR_W * 2 + BAR_GAP
    left = (SIZE - total_w) // 2
    top = (SIZE - BAR_H) // 2
    draw.rounded_rectangle(
        (left, top, left + BAR_W, top + BAR_H),
        radius=BAR_RADIUS,
        fill=FG,
    )
    right = left + BAR_W + BAR_GAP
    draw.rounded_rectangle(
        (right, top, right + BAR_W, top + BAR_H),
        radius=BAR_RADIUS,
        fill=FG,
    )


def main() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    working = make_icon(BG, draw_pause_mark)
    paused = make_icon(PAUSED_BG, draw_play_mark)
    working.save(OUT, "PNG")
    paused.save(PAUSED_OUT, "PNG")
    paused.resize((32, 32), Image.Resampling.LANCZOS).save(
        OUT.parent / "32x32-paused.png", "PNG"
    )
    print(f"wrote {OUT}")
    print(f"wrote {PAUSED_OUT}")


if __name__ == "__main__":
    main()
