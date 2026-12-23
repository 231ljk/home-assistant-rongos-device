"""Generate brand icon.png / logo.png for the rongos_device integration (Pillow)."""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 1024
TEAL = (31, 138, 112)
WHITE = (255, 255, 255)


def draw_icon() -> Image.Image:
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((112, 112, 912, 912), radius=200, fill=TEAL)

    center = (512, 512)
    leaves = [(330, 330), (694, 330), (512, 700)]

    for leaf in leaves:
        d.line([center, leaf], fill=WHITE, width=44)

    for x, y in leaves:
        d.ellipse((x - 48, y - 48, x + 48, y + 48), fill=WHITE)
    d.ellipse((center[0] - 72, center[1] - 72, center[0] + 72, center[1] + 72), fill=WHITE)
    return img


def draw_logo() -> Image.Image:
    img = Image.new("RGBA", (640, 180), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((20, 30, 140, 150), radius=30, fill=TEAL)
    center = (80, 90)
    leaves = [(52, 60), (108, 60), (80, 118)]
    for leaf in leaves:
        d.line([center, leaf], fill=WHITE, width=9)
    for x, y in leaves:
        d.ellipse((x - 10, y - 10, x + 10, y + 10), fill=WHITE)
    d.ellipse((center[0] - 16, center[1] - 16, center[0] + 16, center[1] + 16), fill=WHITE)
    return img


def main() -> None:
    root = Path(r"C:\Users\86182\.doubao\lark-chats\2026-12-23\new-chat-1\rongos-home-assistant")
    icon = draw_icon().resize((256, 256), Image.LANCZOS)
    logo = draw_logo()

    targets = [
        root / "custom_components" / "rongos_device" / "brand",
        root / "brand" / "rongos_device",
    ]
    for t in targets:
        t.mkdir(parents=True, exist_ok=True)
        icon.save(t / "icon.png")
        logo.save(t / "logo.png")
        print("wrote", t / "icon.png", icon.size, "logo.png", logo.size)


if __name__ == "__main__":
    main()
