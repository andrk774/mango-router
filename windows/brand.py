"""Build NSIS artwork from the same icon used by the router panel (Pillow 10+)."""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out"


def main():
    OUT.mkdir(exist_ok=True)
    with Image.open(ROOT / "web" / "icon-512.png") as source:
        logo = source.convert("RGBA")
    logo.save(OUT / "Mango-Router.ico", sizes=[(s, s) for s in (16, 24, 32, 48, 64, 128, 256)])

    # Draw the wizard sidebar at 4x to keep the thin rings smooth at 164 × 314.
    panel = Image.new("RGB", (656, 1256), "#19322e")
    mark = logo.resize((480, 480), Image.Resampling.LANCZOS)
    panel.paste(mark, (88, 388), mark)
    draw = ImageDraw.Draw(panel)
    for radius in (244, 356, 468, 580):
        draw.ellipse((328 - radius, 628 - radius, 328 + radius, 628 + radius),
                     outline="#315049", width=4)
    for x, y, color in [(120, 209, "#88d392"), (542, 344, "#ffa335"),
                         (140, 930, "#ffa335"), (480, 1071, "#88d392")]:
        draw.ellipse((x - 11, y - 11, x + 11, y + 11), fill=color)
    panel.resize((164, 314), Image.Resampling.LANCZOS).save(OUT / "mango-wizard.bmp")


if __name__ == "__main__":
    main()
