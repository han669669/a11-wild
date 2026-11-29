#!/usr/bin/env python3
"""Compare a full-size final against the draft the owner picked.

Resizes both 4:5 pictures to 128x160 and applies a light Gaussian blur to ignore
resolution and grain differences. Checks two things:
  1. Raw pixel change share (max RGB channel delta > `diff`, default 0.12) must
     be <= `tolerance` (default 0.05). Keeping raw RGB catches replaced
     backdrops while tolerating mild global exposure/white-balance shifts.
  2. Mean-centred normalized cross-correlation (NCC) must be >= `min_ncc`
     (default 0.85). This catches moved low-contrast objects whose per-pixel
     delta stays under `diff`, while allowing mild highlight clipping on
     bright-on-bright studio shots.

Exits 0 on pass, 1 on fail.
"""
import argparse
import sys

import numpy as np
from PIL import Image, ImageFilter

COMPARE_SIZE = (128, 160)
BLUR_RADIUS = 1.5
DEFAULT_DIFF = 0.12
DEFAULT_TOLERANCE = 0.05
DEFAULT_MIN_NCC = 0.85


def _prepare(path):
    with Image.open(path) as picture:
        rgb = picture.convert("RGB").resize(COMPARE_SIZE, Image.Resampling.LANCZOS)
        blurred = rgb.filter(ImageFilter.GaussianBlur(radius=BLUR_RADIUS))
        return np.asarray(blurred, dtype=np.float32) / 255.0


def measure(draft_path, final_path, diff=DEFAULT_DIFF):
    a = _prepare(draft_path)
    b = _prepare(final_path)
    delta = np.abs(a - b).max(axis=2)
    changed = float((delta > diff).mean())
    ac = a - a.mean(axis=(0, 1), keepdims=True)
    bc = b - b.mean(axis=(0, 1), keepdims=True)
    denom = float(np.linalg.norm(ac) * np.linalg.norm(bc))
    if denom > 1e-6:
        ncc = float(np.sum(ac * bc) / denom)
    else:
        ncc = 1.0 if np.allclose(ac, bc) else 0.0
    return changed, ncc


def main(argv=None):
    parser = argparse.ArgumentParser(description="Measure whether a final kept its picked draft's scene.")
    parser.add_argument("--draft", required=True, help="Path to the bare picked draft.")
    parser.add_argument("--final", required=True, help="Path to the bare final (or its repair).")
    parser.add_argument("--tolerance", type=float, default=DEFAULT_TOLERANCE, help="Max allowed changed share (default 0.05).")
    parser.add_argument("--diff", type=float, default=DEFAULT_DIFF, help="Per-channel difference threshold (default 0.12).")
    parser.add_argument("--min-ncc", type=float, default=DEFAULT_MIN_NCC, help="Min allowed structural correlation (default 0.85).")
    args = parser.parse_args(argv)

    changed, ncc = measure(args.draft, args.final, diff=args.diff)
    ok = changed <= args.tolerance and ncc >= args.min_ncc
    verdict = "PASS" if ok else "FAIL"
    print(f"pick_check: changed {changed * 100:.1f}% of the picture (correlation {ncc:.3f}) — {verdict} at {args.tolerance * 100:.0f}%")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
