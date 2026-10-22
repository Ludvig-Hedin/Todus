#!/usr/bin/env python3
"""
Build macOS AppIcon assets from the iOS 1024 master.

macOS icons are not full-bleed squares. Apple's grid puts an 824px rounded tile in the
middle of the 1024 canvas with transparent margin around it. A full square makes the Dock
treat the icon as legacy art and squeeze it into its own tile, which crops the mark.

So: scale the whole iOS square (white background + mark, same proportions as iPhone) to
824px, clip it to a continuous-corner tile, and add Apple's soft drop shadow. The tile itself
stays opaque white so Dock backgrounds never show through the logo counter.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

try:
    from PIL import Image, ImageFilter
    import numpy as np
except ImportError as e:
    print("error: need Pillow and numpy: pip install pillow numpy", file=sys.stderr)
    raise e

CANVAS = 1024
# Apple macOS icon grid: 824px tile centered on the 1024 canvas.
TILE = 824
# Superellipse exponent approximating Apple's continuous corner.
SQUIRCLE_N = 5.0
# Supersampling factor for smooth tile edges.
SS = 4


def squircle_mask(size: int, n: float) -> Image.Image:
    big = size * SS
    c = (big - 1) / 2
    ys, xs = np.mgrid[0:big, 0:big].astype(np.float64)
    nx = np.abs((xs - c) / c)
    ny = np.abs((ys - c) / c)
    inside = (nx**n + ny**n) <= 1.0
    mask = Image.fromarray((inside * 255).astype(np.uint8), "L")
    return mask.resize((size, size), Image.Resampling.LANCZOS)


def compose(source: Path, out1024: Path) -> None:
    src = Image.open(source).convert("RGB")
    if src.size != (CANVAS, CANVAS):
        print(f"warning: expected 1024^2, got {src.size}", file=sys.stderr)
    tile_rgb = src.resize((TILE, TILE), Image.Resampling.LANCZOS)
    mask = squircle_mask(TILE, SQUIRCLE_N)
    offset = (CANVAS - TILE) // 2

    out = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))

    # Soft shadow below the tile, as in Apple's macOS icon template.
    shadow_alpha = Image.new("L", (CANVAS, CANVAS), 0)
    shadow_alpha.paste(mask.point(lambda v: int(v * 0.28)), (offset, offset + 10))
    shadow_alpha = shadow_alpha.filter(ImageFilter.GaussianBlur(12))
    shadow = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    shadow.putalpha(shadow_alpha)
    out = Image.alpha_composite(out, shadow)

    tile = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    tile.paste(tile_rgb.convert("RGBA"), (offset, offset), mask)
    out = Image.alpha_composite(out, tile)

    out1024.parent.mkdir(parents=True, exist_ok=True)
    out.save(out1024, "PNG")


def sips_to_size(src: Path, size: int, out: Path) -> None:
    subprocess.run(
        ["sips", "-z", str(size), str(size), str(src), "--out", str(out)],
        check=True,
        capture_output=True,
    )


def write_contents_json(out_dir: Path) -> None:
    contents = {
        "images": [
            {"filename": "icon_16x16.png", "idiom": "mac", "scale": "1x", "size": "16x16"},
            {"filename": "icon_32x32.png", "idiom": "mac", "scale": "2x", "size": "16x16"},
            {"filename": "icon_32x32.png", "idiom": "mac", "scale": "1x", "size": "32x32"},
            {"filename": "icon_64x64.png", "idiom": "mac", "scale": "2x", "size": "32x32"},
            {"filename": "icon_128x128.png", "idiom": "mac", "scale": "1x", "size": "128x128"},
            {"filename": "icon_256x256.png", "idiom": "mac", "scale": "2x", "size": "128x128"},
            {"filename": "icon_256x256.png", "idiom": "mac", "scale": "1x", "size": "256x256"},
            {"filename": "icon_512x512.png", "idiom": "mac", "scale": "2x", "size": "256x256"},
            {"filename": "icon_512x512.png", "idiom": "mac", "scale": "1x", "size": "512x512"},
            {"filename": "icon_1024x1024.png", "idiom": "mac", "scale": "2x", "size": "512x512"},
        ],
        "info": {"author": "xcode", "version": 1},
    }
    out = json.dumps(contents, indent=2).replace("\n    {", "\n    {")
    out = out.replace('"images":', '"images" :').replace('"info":', '"info" :')
    out = out.replace('"filename":', '"filename" :')
    out = out.replace('"idiom":', '"idiom" :')
    out = out.replace('"scale":', '"scale" :')
    out = out.replace('"size":', '"size" :')
    out = out.replace('"author":', '"author" :')
    out = out.replace('"version":', '"version" :')
    (out_dir / "Contents.json").write_text(out + "\n")


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    ios = root.parent / "ios" / "Todus" / "Todus" / "Resources" / "Assets.xcassets" / "AppIcon.appiconset" / "App-Icon-1024x1024@1x.png"
    if not ios.exists():
        ios = Path(
            "/Users/ludvighedin/Programming/personal/mail/apps/ios/Todus/Todus/Resources/Assets.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png"
        )
    if not ios.exists():
        print("error: iOS source icon not found", file=sys.stderr)
        sys.exit(1)

    script_dir = Path(__file__).resolve().parent
    out_dir = root / "TodusMac" / "Resources" / "Assets.xcassets" / "AppIcon.appiconset"
    master = script_dir / "AppIcon-macos-master.png"
    print(f"composing {master} from {ios} ({TILE}px tile on {CANVAS}px canvas)")
    compose(ios, master)
    for stale in out_dir.glob("mac_*.png"):
        stale.unlink()
        print("removed stale", stale)

    for sz, name in [
        (16, "icon_16x16.png"),
        (32, "icon_32x32.png"),
        (64, "icon_64x64.png"),
        (128, "icon_128x128.png"),
        (256, "icon_256x256.png"),
        (512, "icon_512x512.png"),
        (1024, "icon_1024x1024.png"),
    ]:
        sips_to_size(master, sz, out_dir / name)
        print("wrote", out_dir / name)
    write_contents_json(out_dir)
    print("wrote", out_dir / "Contents.json")


if __name__ == "__main__":
    main()
