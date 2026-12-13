/**
 * Drawing helpers shared by the theme runtimes: route geometry (flat or raised
 * flight arcs), head position/tangent, marker phases, ripples.
 * All inputs are plan data + time; nothing is stateful.
 */
import type { OverlayContext } from './types.ts';
import { pointAt } from '../effects/route-draw.ts';
import { clamp01, ease, progress } from '../camera-engine/easing.ts';
import type { LngLat } from '../geo-engine/geodesy.ts';

export type Pt = { x: number; y: number };

export interface PathGeom {
  runs: Pt[][];
  head: (Pt & { angle: number; visible: boolean; altitude: number }) | null;
  /** Ground position under the head (for shadows). */
  ground: (Pt & { visible: boolean }) | null;
}

/** Peak arc height (metres) for a route length; exaggerated for readability. */
export function arcHeightM(totalKm: number): number {
  return Math.max(3000, Math.min(1_100_000, totalKm * 1000 * 0.14));
}

export function arcProfile(p: number): number {
  return Math.pow(Math.sin(Math.PI * clamp01(p)), 0.85);
}

/**
 * Screen geometry of the route between fractions p0..p1. `peakM` = 0 gives the
 * ground track; > 0 raises it as a flight arc. Splits runs at the horizon.
 */
export function routeGeometry(o: OverlayContext, p0: number, p1: number, peakM: number, maxSegments = 420): PathGeom {
  const { coordinates: coords, cumulativeKm: cum } = o.plan.route;
  const runs: Pt[][] = [];
  if (p1 <= p0) return { runs, head: null, ground: null };
  const total = cum[cum.length - 1] || 1;
  const a = pointAt(coords, cum, p0);
  const b = pointAt(coords, cum, p1);
  const pts: { p: LngLat; f: number }[] = [{ p: a.pt, f: p0 }];
  const step = Math.max(1, Math.ceil((b.i - a.i) / maxSegments));
  for (let i = a.i + 1; i <= b.i; i += step) pts.push({ p: coords[i], f: cum[i] / total });
  pts.push({ p: b.pt, f: p1 });
  let cur: Pt[] = [];
  for (const { p, f } of pts) {
    const s = peakM > 0 ? o.projectRaised(p, peakM * arcProfile(f)) : o.project(p);
    if (!s.visible || !Number.isFinite(s.x) || !Number.isFinite(s.y)) {
      if (cur.length > 1) runs.push(cur);
      cur = [];
      continue;
    }
    cur.push({ x: s.x, y: s.y });
  }
  if (cur.length > 1) runs.push(cur);

  const headAt = (f: number) => {
    const q = pointAt(coords, cum, f).pt;
    return peakM > 0 ? o.projectRaised(q, peakM * arcProfile(f)) : o.project(q);
  };
  const hs = headAt(p1);
  const back = headAt(Math.max(0, p1 - 0.006));
  const fwd = headAt(Math.min(1, p1 + 0.006));
  const dx = fwd.x - back.x;
  const dy = fwd.y - back.y;
  const angle = Math.atan2(dy, dx);
  const g = o.project(b.pt);
  return {
    runs,
    head: Number.isFinite(hs.x) ? { x: hs.x, y: hs.y, angle, visible: hs.visible, altitude: peakM * arcProfile(p1) } : null,
    ground: Number.isFinite(g.x) ? { x: g.x, y: g.y, visible: g.visible } : null,
  };
}

/** Timeline helpers in seconds. */
export function phaseInfo(o: OverlayContext) {
  const ph = o.plan.phases;
  const D = o.plan.durationSec;
  return {
    /** markers & ghost route appear during the zoom-out */
    intro: ease.outCubic(progress(o.t, ph.establish[0] + 0.05, ph.establish[0] + 0.55)),
    ghost: ease.inOutSine(progress(o.t, ph.zoomOut[0], ph.zoomOut[0] + (ph.zoomOut[1] - ph.zoomOut[0]) * 0.7)),
    /** 0..1 arrival accent after the head lands */
    arrival: progress(o.t, arrivalTime(o), arrivalTime(o) + 0.9),
    /** icon presence: fades in before departure, fades out after landing */
    icon: Math.min(ease.outCubic(progress(o.t, ph.zoomOut[0] + 0.1, ph.route[0])), 1 - ease.inOutSine(progress(o.t, arrivalTime(o) + 0.05, arrivalTime(o) + 0.45))),
    end: D,
  };
}

/** First time (s) the route progress reaches 1 (cached per plan). */
const arrivalCache = new WeakMap<object, number>();
export function arrivalTime(o: Pick<OverlayContext, 'plan'>): number {
  const hit = arrivalCache.get(o.plan);
  if (hit !== undefined) return hit;
  const v = o.plan.routeProgress.values;
  const spf = o.plan.camera.samplesPerFrame;
  let t = o.plan.durationSec;
  for (let i = 0; i < v.length; i++)
    if (v[i] >= 0.9995) {
      t = i / (o.plan.fps * spf);
      break;
    }
  arrivalCache.set(o.plan, t);
  return t;
}

/** Expanding ring ripple; `k` in 0..1. */
export function ripple(ctx: CanvasRenderingContext2D, x: number, y: number, k: number, r0: number, r1: number, color: string, width: number, squash = 1): void {
  if (k <= 0 || k >= 1) return;
  const e = ease.outCubic(k);
  ctx.save();
  ctx.globalAlpha *= (1 - k) * (1 - k);
  ctx.strokeStyle = color;
  ctx.lineWidth = width * (1 - 0.5 * k);
  ctx.beginPath();
  ctx.ellipse(x, y, r0 + (r1 - r0) * e, (r0 + (r1 - r0) * e) * squash, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Vertical squash of ground-plane circles for a pitched camera. */
export function groundSquash(pitch: number): number {
  return Math.max(0.35, Math.cos((pitch * Math.PI) / 180));
}
