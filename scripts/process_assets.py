#!/usr/bin/env python3
"""
Process Nano Banana generated cabin scene & firewood spritesheet into
lightweight transparent WebP assets + exact scene layout metadata.
"""
import json
import os
from collections import deque
from pathlib import Path
from PIL import Image, ImageFilter

PROJECT_ROOT = Path("/Users/wind/Desktop/Github 项目/gravity-hearth")
RAW_SCENE = Path("/Users/wind/.gemini/antigravity/brain/619e4fc4-33e2-42e5-99c0-d37801a32aef/cozy_cabin_fireplace_scene_1798454015263.jpg")
RAW_LOGS = Path("/Users/wind/.gemini/antigravity/brain/619e4fc4-33e2-42e5-99c0-d37801a32aef/firewood_logs_spritesheet_v2_1798454026728.jpg")
SCRATCH_DIR = Path("/Users/wind/.gemini/antigravity/brain/619e4fc4-33e2-42e5-99c0-d37801a32aef/scratch")

ASSETS_DIR = PROJECT_ROOT / "public" / "assets"
RAW_BACKUP_DIR = PROJECT_ROOT / "raw-assets"
ASSETS_DIR.mkdir(parents=True, exist_ok=True)
RAW_BACKUP_DIR.mkdir(parents=True, exist_ok=True)
SCRATCH_DIR.mkdir(parents=True, exist_ok=True)


def flood_mask(img_rgb, seeds, predicate, bbox):
    """4-connected flood fill inside bbox returning a set of (x, y) coordinates."""
    w, h = img_rgb.size
    px = img_rgb.load()
    x0, y0, x1, y1 = bbox
    visited = set()
    matched = set()
    q = deque()

    for sx, sy in seeds:
        if x0 <= sx < x1 and y0 <= sy < y1 and (sx, sy) not in visited:
            if predicate(*px[sx, sy]):
                visited.add((sx, sy))
                q.append((sx, sy))

    while q:
        x, y = q.popleft()
        matched.add((x, y))
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if x0 <= nx < x1 and y0 <= ny < y1 and (nx, ny) not in visited:
                visited.add((nx, ny))
                if predicate(*px[nx, ny]):
                    q.append((nx, ny))
    return matched


def process_cabin_scene():
    img = Image.open(RAW_SCENE).convert("RGBA")
    # Save raw backup copy
    img.convert("RGB").save(RAW_BACKUP_DIR / "cabin-scene-raw.jpg", quality=92)

    # Target crisp 1600x900 (16:9) for sharp 4K/TV upscale + tiny WebP footprint
    target_w, target_h = 1600, 900
    img = img.resize((target_w, target_h), Image.Resampling.LANCZOS)
    rgb = img.convert("RGB")
    px = rgb.load()

    # 1. Detect & flood-fill firebox interior (pure pitch-black opening around center-left)
    fb_bbox = (int(target_w * 0.18), int(target_h * 0.44), int(target_w * 0.48), int(target_h * 0.85))
    fb_seeds = [
        (int(target_w * 0.33), int(target_h * 0.65)),
        (int(target_w * 0.30), int(target_h * 0.68)),
        (int(target_w * 0.36), int(target_h * 0.62)),
    ]
    # Firebox void is very dark neutral black (r, g, b all <= 18)
    fb_pixels = flood_mask(
        rgb,
        fb_seeds,
        lambda r, g, b: r <= 20 and g <= 20 and b <= 22 and (r + g + b) <= 50,
        fb_bbox,
    )

    # 2. Detect & flood-fill window panes (deep midnight blue inside wooden window frame)
    win_bbox = (int(target_w * 0.63), int(target_h * 0.14), int(target_w * 0.86), int(target_h * 0.59))
    # Scan grid inside window bbox to seed every dark-navy pane automatically
    win_seeds = []
    for gy in range(win_bbox[1] + 10, win_bbox[3] - 10, 14):
        for gx in range(win_bbox[0] + 10, win_bbox[2] - 10, 14):
            r, g, b = px[gx, gy]
            if r <= 22 and g <= 30 and b <= 48 and (b >= r + 4 or (r + g + b) <= 55):
                win_seeds.append((gx, gy))

    win_pixels = flood_mask(
        rgb,
        win_seeds,
        lambda r, g, b: r <= 26 and g <= 36 and b <= 56 and (b >= r + 2 or (r + g + b) <= 58),
        win_bbox,
    )

    # Build smooth anti-aliased alpha mask (255 = opaque cabin, 0 = transparent cutout)
    cutout_mask = Image.new("L", (target_w, target_h), 0)
    cm_px = cutout_mask.load()
    for x, y in fb_pixels:
        cm_px[x, y] = 255
    for x, y in win_pixels:
        cm_px[x, y] = 255

    # Expand by 1px lightly & blur slightly so JPEG edge pixels blend cleanly without dark halo
    cutout_expanded = cutout_mask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(1.1))
    alpha = Image.eval(cutout_expanded, lambda v: max(0, min(255, 255 - v)))
    img.putalpha(alpha)

    out_scene = ASSETS_DIR / "cabin-scene.webp"
    img.save(out_scene, format="WEBP", quality=82, method=6, alpha_quality=90)

    # Compute exact normalized bounds
    fb_xs = [p[0] for p in fb_pixels]
    fb_ys = [p[1] for p in fb_pixels]
    win_xs = [p[0] for p in win_pixels]
    win_ys = [p[1] for p in win_pixels]

    # Detect exact candle flame/wick peaks on the mantel (y in 8%..24%, x in 18%..56%)
    def find_bright_peak(rx0, ry0, rx1, ry1):
        best = (0, (rx0 + rx1) / 2, (ry0 + ry1) / 2)
        for y in range(int(ry0 * target_h), int(ry1 * target_h)):
            for x in range(int(rx0 * target_w), int(rx1 * target_w)):
                r, g, b = px[x, y]
                lum = 0.299 * r + 0.587 * g + 0.114 * b
                if lum > best[0]:
                    best = (lum, x / target_w, y / target_h)
        return {"x": round(best[1], 4), "y": round(best[2], 4)}

    candles = [
        find_bright_peak(0.20, 0.08, 0.24, 0.16),  # Left tall candle
        find_bright_peak(0.45, 0.12, 0.49, 0.20),  # Right-inner shorter candle
        find_bright_peak(0.50, 0.09, 0.53, 0.17),  # Right-outer tall candle
    ]

    meta = {
        "width": target_w,
        "height": target_h,
        "firebox": {
            "x": round(min(fb_xs) / target_w, 4),
            "y": round(min(fb_ys) / target_h, 4),
            "w": round((max(fb_xs) - min(fb_xs)) / target_w, 4),
            "h": round((max(fb_ys) - min(fb_ys)) / target_h, 4),
            "cx": round(((min(fb_xs) + max(fb_xs)) / 2) / target_w, 4),
            "cy": round(((min(fb_ys) + max(fb_ys)) / 2) / target_h, 4),
            "bottom": round(max(fb_ys) / target_h, 4),
        },
        "window": {
            "x": round(min(win_xs) / target_w, 4),
            "y": round(min(win_ys) / target_h, 4),
            "w": round((max(win_xs) - min(win_xs)) / target_w, 4),
            "h": round((max(win_ys) - min(win_ys)) / target_h, 4),
        },
        "candles": candles,
        "props": {
            "mug": {"x": 0.160, "y": 0.215, "r": 0.042},
            "stockingLeft": {"x": 0.172, "y": 0.435, "r": 0.065},
            "stockingRight": {"x": 0.495, "y": 0.435, "r": 0.065},
            "book": {"x": 0.192, "y": 0.835, "r": 0.068},
            "armchair": {"x": 0.840, "y": 0.720, "r": 0.135},
        },
    }

    return img, meta


def extract_logs():
    sheet = Image.open(RAW_LOGS).convert("RGBA")
    sheet.convert("RGB").save(RAW_BACKUP_DIR / "logs-spritesheet-raw.jpg", quality=92)
    w, h = sheet.size
    src = sheet.load()

    # Build foreground alpha mask by measuring distance from pure magenta (255, 0, 255)
    # and despill any purplish anti-aliased edge pixels.
    fg = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    dst = fg.load()

    for y in range(h):
        for x in range(w):
            r, g, b, _ = src[x, y]
            # Magenta excess: high R & B, low G
            m_excess = min(r, b) - g
            if m_excess > 110 and g < 95:
                # Pure magenta background
                continue
            elif m_excess > 35:
                # Semi-transparent edge pixel: soft alpha + despill purple cast
                t = max(0.0, min(1.0, (110.0 - m_excess) / 75.0))
                a = int(round(t * 255))
                if a <= 4:
                    continue
                # Despill: pull blue down to warm neutral wood tone and clamp excessive pink
                new_b = min(b, int(g * 0.95 + 8))
                new_r = min(r, int(max(g * 1.45, new_b * 1.55) + 28))
                dst[x, y] = (new_r, g, new_b, a)
            else:
                # Solid wood pixel; also gently clean subtle magenta fringe if B > G + 15
                if b > g + 18 and r > g + 18:
                    new_b = int(g * 0.9)
                    dst[x, y] = (r, g, new_b, 255)
                else:
                    dst[x, y] = (r, g, b, 255)

    # Split vertically into 3 log bands by scanning row alpha sums
    row_has_px = []
    for y in range(h):
        count = 0
        for x in range(0, w, 2):
            if dst[x, y][3] > 40:
                count += 1
        row_has_px.append(count > 8)

    bands = []
    in_band = False
    start = 0
    for y, active in enumerate(row_has_px):
        if active and not in_band:
            start = y
            in_band = True
        elif not active and in_band:
            if y - start > 40:
                bands.append((start, y))
            in_band = False
    if in_band and h - start > 40:
        bands.append((start, h))

    print(f"Detected {len(bands)} log bands:", bands)
    log_imgs = []
    for idx, (y0, y1) in enumerate(bands[:3], start=1):
        pad = 6
        crop_band = fg.crop((0, max(0, y0 - pad), w, min(h, y1 + pad)))
        bbox = crop_band.getbbox()
        if not bbox:
            continue
        sprite = crop_band.crop(bbox)
        # Resize to crisp 480px width (tiny WebP, plenty sharp inside firebox)
        target_sw = 480
        target_sh = max(1, int(round(sprite.height * (target_sw / sprite.width))))
        sprite = sprite.resize((target_sw, target_sh), Image.Resampling.LANCZOS)
        out_path = ASSETS_DIR / f"log-{idx}.webp"
        sprite.save(out_path, format="WEBP", quality=84, method=6, alpha_quality=92)
        log_imgs.append(sprite)
        print(f"Saved {out_path.name}: {sprite.size}, {out_path.stat().st_size / 1024:.1f} KB")

    return log_imgs


def build_diagnostic_preview(scene_img, log_imgs):
    # Create vivid warm/blue diagnostic backdrop behind transparent cutouts
    w, h = scene_img.size
    diag = Image.new("RGBA", (w, h), (20, 40, 120, 255))
    # Draw orange patch behind firebox and sky-blue stripes behind window
    dpx = diag.load()
    for y in range(h):
        for x in range(w):
            if x < w * 0.55:
                checker = ((x // 24) + (y // 24)) % 2 == 0
                dpx[x, y] = (255, 110, 20, 255) if checker else (255, 195, 50, 255)
            else:
                checker = ((x // 24) + (y // 24)) % 2 == 0
                dpx[x, y] = (40, 150, 255, 255) if checker else (130, 210, 255, 255)

    comp = Image.alpha_composite(diag, scene_img)
    comp.convert("RGB").save(SCRATCH_DIR / "cutout-check-scene.png")

    # Logs diagnostic preview on dark charcoal background
    lw = 540
    lh = sum(im.height + 24 for im in log_imgs) + 24
    log_diag = Image.new("RGBA", (lw, lh), (22, 16, 14, 255))
    cy = 24
    for im in log_imgs:
        log_diag.alpha_composite(im, ((lw - im.width) // 2, cy))
        cy += im.height + 24
    log_diag.convert("RGB").save(SCRATCH_DIR / "cutout-check-logs.png")


def main():
    scene_img, meta = process_cabin_scene()
    log_imgs = extract_logs()
    build_diagnostic_preview(scene_img, log_imgs)

    meta_path = ASSETS_DIR / "scene-meta.json"
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")

    total_bytes = sum(p.stat().st_size for p in ASSETS_DIR.glob("*.webp"))
    print("\n=== ASSET SUMMARY ===")
    for p in sorted(ASSETS_DIR.glob("*.webp")):
        print(f"  {p.name:18s} {p.stat().st_size / 1024:6.1f} KB")
    print(f"  TOTAL WEBP SIZE:   {total_bytes / 1024:6.1f} KB")
    print("\n=== SCENE META ===")
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
