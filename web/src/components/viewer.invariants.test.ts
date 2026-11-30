import { describe, expect, it } from "vitest";
import { held, letsGo, onPicture, pinched, pulls } from "@/components/viewer";

/** Deterministic PRNG (mulberry32) so property tests are 100% repeatable across runs. */
function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("viewer geometry invariants", () => {
  it("pinched() always keeps scale in [1, 4] and finite coordinates across 200 random grips", () => {
    const next = rng(42);
    for (let i = 0; i < 200; i += 1) {
      const from = { scale: 1 + next() * 3, x: (next() - 0.5) * 600, y: (next() - 0.5) * 600 };
      const was = { x: (next() - 0.5) * 400, y: (next() - 0.5) * 400, apart: next() * 400 };
      const now = { x: (next() - 0.5) * 400, y: (next() - 0.5) * 400, apart: next() * 600 };
      const out = pinched(from, was, now);
      expect(out.scale).toBeGreaterThanOrEqual(1);
      expect(out.scale).toBeLessThanOrEqual(4);
      expect(Number.isFinite(out.x)).toBe(true);
      expect(Number.isFinite(out.y)).toBe(true);
    }
  });

  it("held() is idempotent, clamps scale to [1, 4], and recentres at scale 1 across 200 viewports", () => {
    const next = rng(99);
    for (let i = 0; i < 200; i += 1) {
      const box = { width: 200 + next() * 1400, height: 200 + next() * 1000 };
      const natural = { width: 100 + next() * 2000, height: 100 + next() * 2000 };
      const lens = { scale: next() * 6, x: (next() - 0.5) * 4000, y: (next() - 0.5) * 4000 };
      const clamped = held(lens, box, natural);
      expect(clamped.scale).toBeGreaterThanOrEqual(1);
      expect(clamped.scale).toBeLessThanOrEqual(4);
      if (clamped.scale === 1) {
        expect(clamped).toEqual({ scale: 1, x: 0, y: 0 });
      }
      // Idempotence: clamping an already-clamped lens changes nothing.
      expect(held(clamped, box, natural)).toEqual(clamped);
    }
  });

  it("onPicture() never closes on unloaded images and always accepts the centre point", () => {
    expect(onPicture({ left: 0, top: 0, width: 1000, height: 800 }, { width: 0, height: 0 }, 5, 5)).toBe(true);
    expect(onPicture({ left: 100, top: 50, width: 800, height: 600 }, { width: 1080, height: 1350 }, 500, 350)).toBe(true);
    expect(onPicture({ left: 0, top: 0, width: 1000, height: 500 }, { width: 500, height: 1000 }, 10, 250)).toBe(false);
  });

  it("pulls() and letsGo() cleanly separate vertical pull-to-close from horizontal swipe", () => {
    expect(pulls(100, 10)).toBe(false);
    expect(pulls(0, -40)).toBe(false);
    expect(pulls(10, 25)).toBe(true);
    expect(letsGo(91, 0.01)).toBe(true);
    expect(letsGo(35, 0.6)).toBe(true);
    expect(letsGo(35, 0.2)).toBe(false);
  });
});
