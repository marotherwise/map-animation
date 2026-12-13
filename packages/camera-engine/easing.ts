/**
 * Easing curves (After Effects style cubic-bezier speed curves) and helpers.
 * Pure functions of time: deterministic.
 */

/** CSS/AE cubic-bezier(x1, y1, x2, y2) solved for y at x (Newton + bisection). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sy = (t: number) => ((ay * t + by) * t + cy) * t;
  const dsx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sx(t) - x;
      if (Math.abs(err) < 1e-7) return sy(t);
      const d = dsx(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 40; i++) {
      const v = sx(t);
      if (Math.abs(v - x) < 1e-7) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return sy(t);
  };
}

export type Easing = (t: number) => number;

export const ease = {
  linear: (t: number) => t,
  /** AE "Easy Ease" (33% influence both sides). */
  easy: cubicBezier(0.33, 0, 0.67, 1),
  /** Strong cinematic in/out (AE 75% influence). */
  cinematic: cubicBezier(0.75, 0, 0.25, 1),
  /** Slow start, long glide in. */
  glide: cubicBezier(0.55, 0, 0.15, 1),
  /** Fast start, soft landing (camera arrivals). */
  arrive: cubicBezier(0.2, 0.6, 0.15, 1),
  /** Gentle departure. */
  depart: cubicBezier(0.6, 0, 0.8, 0.4),
  /** Editorial snap: quick, decisive. */
  snap: cubicBezier(0.85, 0, 0.1, 1),
  inOutSine: (t: number) => -(Math.cos(Math.PI * t) - 1) / 2,
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2),
  outQuint: (t: number) => 1 - (1 - t) ** 5,
  outExpo: (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)),
  inOutExpo: (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 2 ** (20 * t - 10) / 2 : (2 - 2 ** (-20 * t + 10)) / 2),
  /** Back-out with configurable overshoot (s=1.70158 is the classic 10%). */
  outBack: (s = 1.2) => (t: number) => 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2,
  /** Damped spring settle, deterministic (used for marker pops). */
  spring: (damping = 7, freq = 2.2) => (t: number) => (t >= 1 ? 1 : 1 - Math.exp(-damping * t) * Math.cos(freq * 2 * Math.PI * t)),
};

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Normalised position of t within [a, b], clamped. */
export function progress(t: number, a: number, b: number): number {
  if (b <= a) return t >= b ? 1 : 0;
  return clamp01((t - a) / (b - a));
}

/** Smoothstep window: 0 outside [a-fade, b+fade], 1 inside [a, b]. */
export function windowed(t: number, a: number, b: number, fadeIn: number, fadeOut = fadeIn): number {
  if (t < a) return fadeIn > 0 ? ease.inOutSine(clamp01((t - (a - fadeIn)) / fadeIn)) : 0;
  if (t > b) return fadeOut > 0 ? ease.inOutSine(clamp01(1 - (t - b) / fadeOut)) : 0;
  return 1;
}

/** Gaussian smoothing of a sampled signal with edge replication. sigma in samples. */
export function gaussianSmooth(values: number[], sigma: number): number[] {
  if (sigma <= 0.01) return values.slice();
  const r = Math.ceil(sigma * 3);
  const k: number[] = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    k.push(w);
    sum += w;
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const n = values.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = -r; j <= r; j++) {
      const idx = Math.min(n - 1, Math.max(0, i + j));
      acc += values[idx] * k[j + r];
    }
    out[i] = acc;
  }
  return out;
}
