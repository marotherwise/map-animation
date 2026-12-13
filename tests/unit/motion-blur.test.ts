import { describe, expect, it } from 'vitest';
import { planBlur } from '../../packages/effects/frame-fx.ts';

describe('motion-blur sampling', () => {
  it('never spaces copies further apart than pxPerSample (no stepped ghosts)', () => {
    for (const motion of [0, 1, 3, 9, 30, 120, 400])
      for (const [max, step] of [[6, 2.4], [10, 2.4], [16, 1.6]]) {
        const b = planBlur(motion, 0.5 / 60, max, step, 8.64);
        expect(b.n % 2).toBe(1);
        expect(b.n).toBeLessThanOrEqual(max);
        if (b.n > 1) expect(b.blurPx / b.n).toBeLessThanOrEqual(step + 1e-9);
      }
  });

  it('caps the streak on fast zooms and shortens the shutter to match', () => {
    const b = planBlur(120, 0.5 / 60, 10, 2.4, 8.64);
    expect(b.blurPx).toBeCloseTo(8.64);
    expect(b.shutterSec).toBeCloseTo((0.5 / 60) * 8.64 / 120);
  });

  it('skips blur when motion is below one sample step', () => {
    expect(planBlur(1, 0.5 / 60, 10, 2.4, 8.64)).toEqual({ n: 1, shutterSec: 0, blurPx: 0 });
  });
});
