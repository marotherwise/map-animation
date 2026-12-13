/**
 * Canvas route rendering: trim-path (progress), glow, dashes with travelling
 * offset, dotted paths, and the route head (position + screen tangent).
 * Geometry comes from map projection of the geodesic polyline every (sub)frame.
 */
import type { Projector } from '../theme-engine/types.ts';
import type { LngLat } from '../geo-engine/geodesy.ts';

export interface ScreenPath {
  /** Visible runs of screen points (split where the line goes behind the globe). */
  runs: { x: number; y: number }[][];
  head: { x: number; y: number; angle: number; visible: boolean } | null;
  /** Total drawn length in px. */
  length: number;
}

/** Interpolated lon/lat at fraction p of the cumulative distances. */
export function pointAt(coords: LngLat[], cum: number[], p: number): { pt: LngLat; i: number } {
  const total = cum[cum.length - 1];
  const target = Math.max(0, Math.min(1, p)) * total;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= target) lo = mid;
    else hi = mid;
  }
  const seg = cum[hi] - cum[lo];
  const f = seg > 0 ? (target - cum[lo]) / seg : 0;
  const a = coords[lo];
  const b = coords[hi];
  return { pt: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], i: lo };
}

/** Project the route from fraction p0 to p1 into screen runs. */
export function projectRoute(coords: LngLat[], cum: number[], p0: number, p1: number, project: Projector): ScreenPath {
  const runs: { x: number; y: number }[][] = [];
  if (p1 <= p0) return { runs, head: null, length: 0 };
  const a = pointAt(coords, cum, p0);
  const b = pointAt(coords, cum, p1);
  const pts: LngLat[] = [a.pt, ...coords.slice(a.i + 1, b.i + 1), b.pt];
  let cur: { x: number; y: number }[] = [];
  let length = 0;
  for (const p of pts) {
    const s = project(p);
    if (!s.visible || !Number.isFinite(s.x) || !Number.isFinite(s.y)) {
      if (cur.length > 1) runs.push(cur);
      cur = [];
      continue;
    }
    const last = cur[cur.length - 1];
    if (last) {
      const d = Math.hypot(s.x - last.x, s.y - last.y);
      if (d > 4000) {
        // projection discontinuity (should not happen with unwrapped longitudes) — break the run
        if (cur.length > 1) runs.push(cur);
        cur = [];
      } else length += d;
    }
    cur.push({ x: s.x, y: s.y });
  }
  if (cur.length > 1) runs.push(cur);
  let head: ScreenPath['head'] = null;
  const hs = project(b.pt);
  if (Number.isFinite(hs.x)) {
    const behind = pointAt(coords, cum, Math.max(0, p1 - 0.004));
    const bs = project(behind.pt);
    let angle = Math.atan2(hs.y - bs.y, hs.x - bs.x);
    if (Math.hypot(hs.y - bs.y, hs.x - bs.x) < 0.01) {
      const ahead = project(pointAt(coords, cum, Math.min(1, p1 + 0.004)).pt);
      angle = Math.atan2(ahead.y - hs.y, ahead.x - hs.x);
    }
    head = { x: hs.x, y: hs.y, angle, visible: hs.visible };
  }
  return { runs, head, length };
}

export function strokeRuns(ctx: CanvasRenderingContext2D, runs: { x: number; y: number }[][]): void {
  ctx.beginPath();
  for (const run of runs) {
    ctx.moveTo(run[0].x, run[0].y);
    for (let i = 1; i < run.length; i++) ctx.lineTo(run[i].x, run[i].y);
  }
  ctx.stroke();
}

export interface GlowStroke {
  color: string;
  width: number;
  glow?: string;
  glowWidth?: number;
  glowBlur?: number;
  dash?: number[];
  dashOffset?: number;
  shadow?: { color: string; dx: number; dy: number; blur: number };
  cap?: CanvasLineCap;
}

export function drawStroke(ctx: CanvasRenderingContext2D, runs: { x: number; y: number }[][], s: GlowStroke): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = s.cap ?? 'round';
  if (s.shadow) {
    ctx.save();
    ctx.strokeStyle = s.shadow.color;
    ctx.lineWidth = s.width;
    ctx.filter = `blur(${s.shadow.blur}px)`;
    ctx.translate(s.shadow.dx, s.shadow.dy);
    if (s.dash) ctx.setLineDash(s.dash);
    ctx.lineDashOffset = s.dashOffset ?? 0;
    strokeRuns(ctx, runs);
    ctx.restore();
  }
  if (s.glow && s.glowWidth) {
    ctx.save();
    ctx.strokeStyle = s.glow;
    ctx.lineWidth = s.glowWidth;
    ctx.filter = `blur(${s.glowBlur ?? s.glowWidth / 2}px)`;
    strokeRuns(ctx, runs);
    ctx.restore();
  }
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.width;
  if (s.dash) ctx.setLineDash(s.dash);
  ctx.lineDashOffset = s.dashOffset ?? 0;
  strokeRuns(ctx, runs);
  ctx.restore();
}

/** Evenly spaced dots along runs (dotted path), with a phase for travelling dots. */
export function drawDots(ctx: CanvasRenderingContext2D, runs: { x: number; y: number }[][], spacing: number, radius: number, color: string, phase = 0): void {
  ctx.save();
  ctx.fillStyle = color;
  for (const run of runs) {
    let carry = ((phase % spacing) + spacing) % spacing;
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1];
      const b = run[i];
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      let s = carry;
      while (s <= d) {
        const f = d > 0 ? s / d : 0;
        ctx.beginPath();
        ctx.arc(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, radius, 0, Math.PI * 2);
        ctx.fill();
        s += spacing;
      }
      carry = s - d;
    }
  }
  ctx.restore();
}
