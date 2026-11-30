#!/usr/bin/env python3
"""Slim local synthetic benchmarks for services/pixels/ hot paths.

Emits JSON on stdout:
  { "benchmarks": { "<name>": { "medianMs": ..., "iqrMs": ..., "p95Ms": ..., "samplesMs": [...] } } }
"""
import argparse
import gc
import json
import os
import statistics
import sys
import tempfile
import time
import types

import cv2
import numpy as np
from PIL import Image, ImageDraw

# Single-threaded OpenCV keeps timings consistent across 2-vCPU CI runners and multi-core dev VMs.
cv2.setNumThreads(1)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "services", "pixels"))

import box_print  # noqa: E402
import headline  # noqa: E402
import pack_check  # noqa: E402
import photo_finish  # noqa: E402
import product_lock  # noqa: E402


def find_font():
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf",
    ]
    for path in candidates:
        if os.path.isfile(path):
            return path
    raise RuntimeError("No TrueType font found for headline benchmark")


def measure(fn, warmup=1, rounds=7):
    for _ in range(warmup):
        fn()
    samples = []
    for _ in range(rounds):
        gc.collect()
        t0 = time.process_time()
        fn()
        samples.append((time.process_time() - t0) * 1000.0)
    ordered = sorted(samples)
    med = statistics.median(ordered)
    q1 = ordered[max(0, len(ordered) // 4)]
    q3 = ordered[min(len(ordered) - 1, (3 * len(ordered)) // 4)]
    p95 = ordered[min(len(ordered) - 1, int(round(0.95 * (len(ordered) - 1))))]
    return {
        "medianMs": round(med, 3),
        "iqrMs": round(q3 - q1, 3),
        "p95Ms": round(p95, 3),
        "samplesMs": [round(s, 3) for s in samples],
    }


def make_cutout_fixture(tmp_dir):
    """Synthetic 1024x1280 4:5 packshot with white backdrop, dark border notches, white label + outline, and specks."""
    W, H = 1024, 1280
    rng = np.random.default_rng(42)
    img = np.full((H, W, 3), 248, dtype=np.uint8)
    # Dark border notches that create multiple disconnected dark border backdrop regions.
    for x in range(16, W - 16, 48):
        img[0:10, x:x + 20] = 18
        img[H - 10:H, x:x + 20] = 18
    # Main product body (coloured pouch with a white upper label behind a thin dark outline).
    img[220:1060, 260:764] = (210, 140, 40)
    img[228:460, 268:756] = (250, 250, 250)  # white label inside outline
    cv2.rectangle(img, (260, 220), (764, 1060), (45, 35, 25), 4)
    # 30 disconnected foreground specks (dust / prop crumbs) outside the pack.
    for _ in range(30):
        sx = int(rng.integers(30, W - 30))
        sy = int(rng.integers(30, H - 30))
        if not (240 <= sx <= 784 and 200 <= sy <= 1080):
            img[sy:sy + 9, sx:sx + 9] = (120, 70, 50)
    src = os.path.join(tmp_dir, "packshot.png")
    out = os.path.join(tmp_dir, "cutout_alpha.png")
    Image.fromarray(img).save(src)
    return src, out


def make_box_print_fixtures():
    """Synthetic tilted/sheared text alpha map + 1200x1500 packshot/render pair with 4 print blocks."""
    # 1. Text alpha map (~18k ink pixels) tilted by +7.3 deg with stem shear.
    H, W = 240, 800
    canvas = Image.new("L", (W, H), 0)
    draw = ImageDraw.Draw(canvas)
    font = headline.load_font(find_font(), 56, 700)
    draw.text((80, 85), "SALMON SKIN", font=font, fill=255)
    a = np.asarray(canvas, dtype=np.float32) / 255.0
    M_rot = cv2.getRotationMatrix2D((W / 2.0, H / 2.0), -7.3, 1.0)
    a_tilted = cv2.warpAffine(a, M_rot, (W, H), flags=cv2.INTER_LINEAR)
    a_tilted = box_print.set_tilt(a_tilted, 7.3, 14.5)

    # 2. Packshot & render pair (1200x1500) with 4 print blocks and slight affine shift.
    rh, rw = 1500, 1200
    pg_u8 = np.full((rh, rw), 220, dtype=np.uint8)
    blocks = [
        (220, 240, 960, 360),
        (240, 420, 940, 540),
        (260, 620, 920, 740),
        (280, 820, 900, 940),
    ]
    for i, (x0, y0, x1, y1) in enumerate(blocks):
        cv2.putText(pg_u8, f"BATCH BLOCK {i + 1} TEXT", (x0 + 20, y1 - 30), cv2.FONT_HERSHEY_SIMPLEX, 1.6, 35, 4, cv2.LINE_AA)
    pg = pg_u8.astype(np.float32)
    H0 = np.array([[1.0, 0.008, 12.0], [-0.006, 1.0, 18.0], [0.0, 0.0, 1.0]], dtype=np.float64)
    gF = cv2.warpPerspective(pg, H0, (rw, rh), flags=cv2.INTER_LINEAR)
    # Apply a tiny 1.5px local shift so ECC actually iterates and converges.
    gF = cv2.warpAffine(gF, np.array([[1.0, 0.0, 1.5], [0.0, 1.0, -1.0]], dtype=np.float32), (rw, rh))
    return a_tilted, H0, blocks, gF, pg


def make_pack_check_mask():
    """Synthetic 1200x1500 binary mask with a 480x860 product silhouette and thin lettering holes."""
    H, W = 1500, 1200
    mask = np.zeros((H, W), dtype=bool)
    mask[300:1160, 360:840] = True
    # Rounded-ish top clip and thin horizontal lettering cutouts inside pack.
    mask[300:340, 360:420] = False
    mask[300:340, 780:840] = False
    for y in range(440, 960, 60):
        mask[y:y + 4, 420:780] = False
    return mask, 600, 730


def make_headline_fixture():
    """Synthetic 1200x1500 textured ad canvas + 400x120 RGBA logo with superscript TM mark."""
    H, W = 1500, 1200
    rng = np.random.default_rng(7)
    arr = np.full((H, W, 3), 235, dtype=np.uint8)
    # Add realistic textured region inside the measurement box.
    noise = rng.integers(-25, 25, size=(340, 520, 3))
    arr[120:460, 600:1120] = np.clip(arr[120:460, 600:1120].astype(int) + noise, 0, 255).astype(np.uint8)
    im = Image.fromarray(arr, "RGB")
    draw = ImageDraw.Draw(im)

    logo = Image.new("RGBA", (400, 120), (0, 0, 0, 0))
    ld = ImageDraw.Draw(logo)
    f_main = headline.load_font(find_font(), 72, 700)
    f_tm = headline.load_font(find_font(), 18, 700)
    ld.text((20, 20), "BRAND", font=f_main, fill=(20, 20, 20, 255))
    ld.text((340, 16), "TM", font=f_tm, fill=(20, 20, 20, 255))
    return im, draw, logo, find_font()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rounds", type=int, default=5)
    args = ap.parse_args()

    results = {}
    with tempfile.TemporaryDirectory() as tmp_dir:
        # 1. product_lock.cutout (with --outline to exercise inside_outline + backdrop + largest CC)
        src, out = make_cutout_fixture(tmp_dir)
        cutout_args = types.SimpleNamespace(
            packshot=src,
            out=out,
            dark_max=40,
            light_min=230,
            light_sat=0.12,
            smooth=0.0,
            outline=12.0,
            edges="top,bottom,left,right",
            open=5,
            erode=1,
        )
        # Suppress stdout print from cutout/refine during benchmark rounds.
        devnull = open(os.devnull, "w")
        old_stdout = sys.stdout
        try:
            sys.stdout = devnull
            results["pixels.product_lock.cutout"] = measure(lambda: product_lock.cutout(cutout_args), warmup=1, rounds=args.rounds)

            # 2a. box_print baseline_angle + stem_tilt + set_tilt
            a_tilted, H0, blocks, gF, pg = make_box_print_fixtures()

            def run_box_angles():
                now = box_print.stem_tilt(a_tilted)
                return box_print.set_tilt(a_tilted, now, 10.0)

            results["pixels.box_print.angles"] = measure(run_box_angles, warmup=1, rounds=args.rounds)

            # 2b. box_print refine across 4 blocks
            def run_box_refine():
                return [box_print.refine(H0, b, gF, pg) for b in blocks]

            results["pixels.box_print.refine"] = measure(run_box_refine, warmup=1, rounds=args.rounds)

            # 3. pack_check.region
            mask, cx, cy = make_pack_check_mask()
            results["pixels.pack_check.region"] = measure(lambda: pack_check.region(mask, cx, cy), warmup=1, rounds=args.rounds)

            # 4. headline.layout + busy_share + body_centre
            im, draw, logo, font_path = make_headline_fixture()

            def run_headline():
                # Clear font cache each round to mirror a fresh per-job directory in Lambda.
                headline._load_font_cached.cache_clear()
                headline.layout(
                    draw,
                    font_path,
                    font_path,
                    "Ten flavours, one crisp box for every table.",
                    "Made fresh daily in Singapore.",
                    520,
                    340,
                    700,
                    400,
                    0.34,
                    0.18,
                    1.05,
                    True,
                )
                headline.busy_share(im, (600, 120, 1120, 460))
                headline.body_centre(logo)

            results["pixels.headline.layout_and_measure"] = measure(run_headline, warmup=1, rounds=args.rounds)

            # 5. photo_finish.finish on 1024x1280 4:5 synthetic ad photo
            rng_pf = np.random.default_rng(7)
            yy = np.linspace(0.0, 1.0, 1280, dtype=np.float32)[:, None]
            xx = np.linspace(0.0, 1.0, 1024, dtype=np.float32)[None, :]
            pf_arr = np.stack([
                np.clip(0.25 + 0.72 * xx + 0.05 * rng_pf.standard_normal((1280, 1024), dtype=np.float32), 0, 1),
                np.clip(0.18 + 0.65 * yy + 0.05 * rng_pf.standard_normal((1280, 1024), dtype=np.float32), 0, 1),
                np.clip(0.30 + 0.50 * (1 - xx) * yy, 0, 1),
            ], axis=-1)
            pf_arr[120:260, 740:920] = np.array([0.96, 0.84, 0.22], dtype=np.float32)  # brand-colour swatch
            pf_arr[300:420, 420:560] = 0.99  # specular highlight for halation
            pf_img = Image.fromarray((pf_arr * 255).astype(np.uint8), "RGB")

            def run_photo_finish():
                return photo_finish.finish(
                    pf_img,
                    strength=1.0,
                    sharp_boxes=[(0.05, 0.04, 0.25, 0.12)],
                    seed=42,
                    keep=[(0.96, 0.84, 0.22)],
                )

            results["pixels.photo_finish.finish"] = measure(run_photo_finish, warmup=1, rounds=args.rounds)

            # 6. product_lock.widen_neck on 1024x1280 synthetic RGB jar image
            neck_img = np.asarray(pf_img, dtype=np.uint8).copy()
            results["pixels.product_lock.widen_neck"] = measure(
                lambda: product_lock.widen_neck(neck_img, 120, 340, 560, 1.18, 512.0),
                warmup=1,
                rounds=args.rounds,
            )
        finally:
            sys.stdout = old_stdout
            devnull.close()

    print(json.dumps({"benchmarks": results}, indent=2))


if __name__ == "__main__":
    main()
