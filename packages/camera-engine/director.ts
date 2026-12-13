/**
 * Camera director: turns a route + theme personality + duration + viewport
 * into a smooth, deterministic camera track (lon, lat, zoom, bearing, pitch, roll)
 * sampled at sub-frame resolution, plus the route-progress curve.
 *
 * Choreography (6 s reference, scaled adaptively):
 *   establish origin -> zoom-out reveal -> route with tracking -> approach -> reveal.
 * Centre motion is tied to zoom (van Wijk & Nuij style: the anchor stays on screen
 * while the scale changes), all channels are Gaussian-smoothed (C-infinity), and
 * zoom is clamped per sample to where installed data stays sharp.
 */
import {
  toVec3, fromVec3, slerp, mercator, alongPolyline, angleDiff, nearestLon, type LngLat, type Vec3,
} from '../geo-engine/geodesy.ts';
import { ease, gaussianSmooth, progress, clamp01, lerp, type Easing } from './easing.ts';
import { fitZoom, project, screenFootprint, screenWorldYRange, type Camera, type ProjectionMode, type Viewport } from './projection.ts';
import type { CameraStyle, CameraTrack, DistanceClass, Phases, RoutePlan, TimelineCurve } from '../animation-engine/types.ts';

export interface CameraPersonality {
  projection: ProjectionMode;
  closeZoom: Record<DistanceClass, number>;
  closePitch: number;
  overviewPitch: number;
  globePitch: number;
  /** Max deviation of bearing from north (degrees). 0 = always north-up. */
  maxRotation: number;
  /** Orbit sweep during establish/reveal (degrees). */
  orbit: number;
  /** Max banking roll (degrees). 0 disables. */
  roll: number;
  /** How strongly the camera follows the route head mid-flight (0..1). */
  track: Record<DistanceClass, number>;
  /** Zoom boost while tracking mid-route. */
  trackZoom: Record<DistanceClass, number>;
  easing: { out: Easing; route: Easing; in: Easing };
  /** Arrival zoom overshoot in zoom levels. */
  overshoot: number;
  /** Gaussian smoothing sigma in seconds. */
  smoothing: number;
  establishPush: number;
  revealPush: number;
  /** Fit margin as a fraction of the safe rectangle's smaller side. */
  fitMargin: number;
  /** Minimum zoom gap between close-ups and the overview. */
  minZoomGap: number;
  minZoom: number;
}

export interface DirectorInput {
  route: RoutePlan;
  origin: LngLat;
  destination: LngLat;
  stops: LngLat[];
  durationSec: number;
  fps: number;
  samplesPerFrame: number;
  viewport: Viewport;
  personality: CameraPersonality;
  style: CameraStyle;
  /** Highest sharp zoom for data under a point (theme-dependent coverage). */
  zoomLimitAt: (p: LngLat) => number;
  /**
   * Zoom levels of overzoom tolerated at the screen edges (the centre always keeps the
   * strict limit). Vector tiles overzoom cleanly (less detail, never blur), raster
   * imagery does not. Default 0.
   */
  footprintSlack?: number;
}

export interface DirectorOutput {
  camera: CameraTrack;
  routeProgress: TimelineCurve;
  phases: Phases;
  keyframes: Record<string, Camera>;
  warnings: string[];
}

function phasesFor(D: number): Phases {
  // Reference 6 s timeline from the brief; extra time favours the journey itself.
  const base = { establish: 0.8, zoomOut: 1.2, route: 1.8, approach: 1.4, reveal: 0.8 };
  const share = { establish: 0.1, zoomOut: 0.2, route: 0.45, approach: 0.15, reveal: 0.1 };
  const len: Record<keyof typeof base, number> = { ...base };
  if (D >= 6) for (const k of Object.keys(base) as (keyof typeof base)[]) len[k] = base[k] + share[k] * (D - 6);
  else for (const k of Object.keys(base) as (keyof typeof base)[]) len[k] = (base[k] * D) / 6;
  let t = 0;
  const seg = (k: keyof typeof base): [number, number] => {
    const s: [number, number] = [t, t + len[k]];
    t += len[k];
    return s;
  };
  return { establish: seg('establish'), zoomOut: seg('zoomOut'), route: seg('route'), approach: seg('approach'), reveal: seg('reveal') };
}

/** Bearing that aligns the route with the frame's long axis, limited to ±maxRotation. */
function routeBearing(route: LngLat[], vp: Viewport, maxRotation: number): number {
  if (maxRotation <= 0) return 0;
  const a = mercator(route[0]);
  const b = mercator(route[route.length - 1]);
  const az = (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI; // 0 = up/north
  const safeW = vp.width - vp.padding.left - vp.padding.right;
  const safeH = vp.height - vp.padding.top - vp.padding.bottom;
  const options = safeH > safeW * 1.15 ? [az, az + 180] : safeW > safeH * 1.15 ? [az - 90, az + 90] : [az, az + 180, az - 90, az + 90];
  let best = 0;
  let bestAbs = Infinity;
  for (const o of options) {
    const d = angleDiff(0, o);
    if (Math.abs(d) < bestAbs) {
      bestAbs = Math.abs(d);
      best = d;
    }
  }
  return Math.max(-maxRotation, Math.min(maxRotation, best));
}

const scaleW = (z: number) => 2 ** -z;

/** Weight in [0,1] for centre motion while zoom moves from zA to zB (anchor-preserving). */
function zoomTiedWeight(z: number, zA: number, zB: number): number {
  const d = scaleW(zB) - scaleW(zA);
  if (Math.abs(d) < 1e-12) return 1;
  return clamp01((scaleW(z) - scaleW(zA)) / d);
}

function styleScale(style: CameraStyle): { orbit: number; push: number; track: number } {
  switch (style) {
    case 'calm':
      return { orbit: 0.4, push: 0.6, track: 0.6 };
    case 'dynamic':
      return { orbit: 1.3, push: 1.2, track: 1.2 };
    case 'dramatic':
      return { orbit: 1.7, push: 1.5, track: 1.3 };
    default:
      return { orbit: 1, push: 1, track: 1 };
  }
}

/** Extra zoom above the exact world-fill zoom, so smoothing never dips below it. */
const WORLD_FILL_MARGIN = 0.06;

/** Latitude of a Mercator world-y (0 = top edge, 1 = bottom edge). */
function mercatorLat(y: number): number {
  return (360 / Math.PI) * Math.atan(Math.exp(((180 - y * 360) * Math.PI) / 180)) - 90;
}

export function directCamera(input: DirectorInput): DirectorOutput {
  const { route, viewport: vp, personality: P, fps, samplesPerFrame: spf } = input;
  const warnings: string[] = [];
  const D = input.durationSec;
  const ph = phasesFor(D);
  const cls = route.distanceClass;
  const S = styleScale(input.style);
  const pts = route.coordinates;
  const O = pts[0];
  const Dst = pts[pts.length - 1];
  const safeMin = Math.min(vp.width - vp.padding.left - vp.padding.right, vp.height - vp.padding.top - vp.padding.bottom);
  const margin = P.fitMargin * safeMin;

  // ---- key framing ----
  const bRoute = routeBearing(pts, vp, P.maxRotation);
  const limitO = input.zoomLimitAt(O);
  const limitD = input.zoomLimitAt(Dst);
  let zcO = Math.min(P.closeZoom[cls], limitO - 0.05);
  let zcD = Math.min(P.closeZoom[cls], limitD - 0.05);

  // Overview: whole route, centred on its Mercator bbox (flat) or along-route midpoint (globe).
  const sample = pts.filter((_, i) => i % Math.max(1, Math.floor(pts.length / 160)) === 0).concat([Dst]);
  const cum = route.cumulativeKm;
  const mid = alongPolyline(pts, cum, 0.5).point;
  let cov: LngLat;
  const globeOverview = P.projection === 'globe' && (cls === 'intercontinental' || cls === 'very-long');
  if (globeOverview) cov = mid;
  else {
    const xs = sample.map((p) => mercator(p));
    const mx = (Math.min(...xs.map((v) => v[0])) + Math.max(...xs.map((v) => v[0]))) / 2;
    const my = (Math.min(...xs.map((v) => v[1])) + Math.max(...xs.map((v) => v[1]))) / 2;
    const c = [mx * 360 - 180, (360 / Math.PI) * Math.atan(Math.exp(((180 - my * 360) * Math.PI) / 180)) - 90] as LngLat;
    cov = c;
  }
  const overviewPitch = globeOverview ? P.globePitch : P.overviewPitch;
  const fit = fitZoom(sample, cov, bRoute, overviewPitch, vp, P.projection, margin, P.minZoom, 16);
  if (!fit.fits) warnings.push('Route could not be fully framed at the minimum zoom; framing is best effort.');
  let zOv = fit.zoom;
  // Keep the overview inside sharp data along the route.
  const routeLimit = Math.min(...sample.map((p) => input.zoomLimitAt(p)));
  if (zOv > routeLimit - 0.05) zOv = routeLimit - 0.05;
  const gap = P.minZoomGap * (cls === 'local' ? 0.8 : 1);
  if (zOv > Math.min(zcO, zcD) - gap) {
    zOv = Math.min(zcO, zcD) - gap;
  }
  if (zcO < zOv + gap * 0.5) zcO = zOv + gap * 0.5;
  if (zcD < zOv + gap * 0.5) zcD = zOv + gap * 0.5;
  zcO = Math.min(zcO, limitO - 0.02);
  zcD = Math.min(zcD, limitD - 0.02);
  const trackZoom = P.trackZoom[cls] * S.push;
  const track = clamp01(P.track[cls] * S.track);
  const orbit = P.orbit * S.orbit;
  const push = S.push;

  // ---- route progress ----
  const f = D / 6;
  const rStart = ph.route[0] - 0.12 * f;
  const rEnd = ph.route[1] + 0.12 * f;
  const routeP = (t: number) => P.easing.route(progress(t, rStart, rEnd));

  // ---- raw channels ----
  const total = Math.round(D * fps);
  const N = total * spf + 1;
  const vO = toVec3(O);
  const vD = toVec3(Dst);
  const vC = toVec3(cov);
  const zoom: number[] = new Array(N);
  const pitch: number[] = new Array(N);
  const bearing: number[] = new Array(N);
  const cx: number[] = new Array(N);
  const cy: number[] = new Array(N);
  const cz: number[] = new Array(N);
  const prog: number[] = new Array(N);
  const pClose = P.closePitch;
  for (let i = 0; i < N; i++) {
    const t = i / (fps * spf);
    const p = routeP(t);
    prog[i] = p;
    let z: number;
    let c: Vec3;
    let pt: number;
    let b: number;
    const uE = progress(t, ph.establish[0], ph.establish[1]);
    const uO = progress(t, ph.zoomOut[0], ph.zoomOut[1]);
    if (t < ph.zoomOut[0]) {
      // establish: slow breathing pull-back from a slightly closer framing
      z = zcO + P.establishPush * push * (1 - ease.inOutSine(uE));
      c = vO;
      pt = pClose;
      b = bRoute + orbit;
      b = bRoute + orbit * (1 - 0.15 * ease.inOutSine(uE));
    } else if (t < ph.route[0]) {
      const e = P.easing.out(uO);
      z = lerp(zcO, zOv, e);
      c = slerp(vO, vC, zoomTiedWeight(z, zcO, zOv));
      pt = lerp(pClose, overviewPitch, ease.inOutSine(uO));
      b = bRoute + orbit * 0.85 * (1 - ease.inOutCubic(uO));
    } else if (t < ph.approach[0]) {
      const u = progress(t, ph.route[0], ph.approach[0]);
      const head = toVec3(alongPolyline(pts, cum, p).point);
      const tw = track * Math.sin(Math.PI * clamp01(p)) ** 0.8;
      c = slerp(vC, head, tw);
      z = zOv + trackZoom * Math.sin(Math.PI * clamp01(p));
      pt = overviewPitch + 3 * Math.sin(Math.PI * u);
      b = bRoute;
    } else {
      // Approach + reveal as ONE move: a front-loaded zoom-in that glides to rest on
      // the last frame. The camera never stops before the end (no dead hold), and the
      // final drift stays below the sharp-data zoom limit, so clamping cannot flatten it.
      const u = progress(t, ph.approach[0], D);
      const s = u * u * (3 - 2 * u);
      const e = 1 - (1 - s) ** (1.6 + 0.6 * push);
      z = lerp(zOv, zcD, e);
      c = slerp(vC, vD, zoomTiedWeight(z, zOv, zcD));
      pt = lerp(overviewPitch, pClose + 2, ease.inOutSine(u));
      b = bRoute - orbit * 0.8 * ease.inOutSine(u);
    }
    zoom[i] = z;
    pitch[i] = pt;
    bearing[i] = b;
    cx[i] = c[0];
    cy[i] = c[1];
    cz[i] = c[2];
  }

  // ---- flat (Mercator) themes: never show the empty space beyond the world ----
  // A portrait frame of a very long route would otherwise zoom out until the
  // world square is shorter than the screen, leaving bands above the Arctic and
  // below Antarctica. Floor the zoom where the rotated, pitched screen is still
  // covered by the world; the centre is kept inside it further below.
  const flat = P.projection === 'mercator';
  const fillZoom = (b: number, pt: number): number => {
    const r = screenWorldYRange({ lon: 0, lat: 0, zoom: 0, bearing: b, pitch: pt }, vp);
    return r ? Math.log2(r[1] - r[0]) + WORLD_FILL_MARGIN : -Infinity;
  };
  if (flat) for (let i = 0; i < N; i++) zoom[i] = Math.max(zoom[i], fillZoom(bearing[i], pitch[i]));

  // ---- coverage clamp + smoothing ----
  const sigma = P.smoothing * fps * spf;
  const centers = () => {
    const out: LngLat[] = [];
    let prevLon = NaN;
    for (let i = 0; i < N; i++) {
      const ll = fromVec3([cx[i], cy[i], cz[i]]);
      if (!Number.isNaN(prevLon)) ll[0] = nearestLon(ll[0], prevLon);
      prevLon = ll[0];
      out.push(ll);
    }
    return out;
  };
  const limitFor = (cam: Camera): number => {
    let lim = input.zoomLimitAt([cam.lon, cam.lat]) + (input.footprintSlack ?? 0);
    for (const g of screenFootprint(cam, vp, P.projection)) lim = Math.min(lim, input.zoomLimitAt(g.p) - g.dz + (input.footprintSlack ?? 0));
    return lim;
  };
  let zs = zoom.slice();
  let cs = centers();
  const sx = gaussianSmooth(cx, sigma);
  const sy = gaussianSmooth(cy, sigma);
  const sz = gaussianSmooth(cz, sigma);
  for (let i = 0; i < N; i++) {
    const n = Math.hypot(sx[i], sy[i], sz[i]);
    cx[i] = sx[i] / n;
    cy[i] = sy[i] / n;
    cz[i] = sz[i] / n;
  }
  cs = centers();
  const pitchS = gaussianSmooth(pitch, sigma);
  const bearingS = gaussianSmooth(bearing, sigma);

  // Zoom-in/zoom-out moves must keep their anchor point on a straight screen path.
  // Smoothing centre and zoom separately breaks that relation (the destination can
  // swing out of frame mid-approach), so the centre of those moves is recomputed from
  // the FINAL zoom curve, then lightly blended at the seams.
  const baseX = cx.slice();
  const baseY = cy.slice();
  const baseZ = cz.slice();
  const iOf = (t: number) => Math.min(N - 1, Math.max(0, Math.round(t * fps * spf)));
  const segs = [
    { i0: iOf(ph.zoomOut[0]), i1: iOf(ph.route[0]), toEnd: false },
    { i0: iOf(ph.approach[0]), i1: N - 1, toEnd: true },
  ];
  const anchorCenters = (zArr: number[]) => {
    const x = baseX.slice();
    const y = baseY.slice();
    const zc = baseZ.slice();
    for (const s of segs) {
      const from: Vec3 = [baseX[s.i0], baseY[s.i0], baseZ[s.i0]];
      const to: Vec3 = s.toEnd ? vD : [baseX[s.i1], baseY[s.i1], baseZ[s.i1]];
      const zA = zArr[s.i0];
      const zB = zArr[s.i1];
      for (let i = s.i0; i <= s.i1; i++) {
        const v = slerp(from, to, zoomTiedWeight(zArr[i], zA, zB));
        x[i] = v[0];
        y[i] = v[1];
        zc[i] = v[2];
      }
    }
    const k = sigma * 0.3;
    const ax = gaussianSmooth(x, k);
    const ay = gaussianSmooth(y, k);
    const az = gaussianSmooth(zc, k);
    for (let i = 0; i < N; i++) {
      const n = Math.hypot(ax[i], ay[i], az[i]);
      cx[i] = ax[i] / n;
      cy[i] = ay[i] / n;
      cz[i] = az[i] / n;
    }
    return centers();
  };

  let limits = new Array<number>(N).fill(Infinity);
  const LIMIT_ITERS = 16;
  for (let iter = 0; iter < LIMIT_ITERS; iter++) {
    zs = gaussianSmooth(zoom.map((z, i) => Math.min(z, limits[i])), sigma);
    cs = anchorCenters(zs);
    let worst = 0;
    const newLimits = limits.slice();
    for (let i = 0; i < N; i += 2) {
      const cam: Camera = { lon: cs[i][0], lat: cs[i][1], zoom: zs[i], bearing: bearingS[i], pitch: pitchS[i] };
      const lim = limitFor(cam);
      const excess = zs[i] - lim;
      if (excess > 0.01) {
        worst = Math.max(worst, excess);
        const r = Math.ceil(sigma * 2);
        // small headroom against Gaussian overshoot; never a proportional over-correction
        const headroom = 0.05 + Math.min(0.25, excess * 0.15);
        for (let j = Math.max(0, i - r); j <= Math.min(N - 1, i + r); j++) newLimits[j] = Math.min(newLimits[j], lim - headroom);
      }
    }
    limits = newLimits;
    if (worst <= 0.01) break;
    if (iter === LIMIT_ITERS - 1 && worst > 0.15) warnings.push(`Camera zoom exceeds sharp data coverage by up to ${worst.toFixed(2)} zoom levels in places.`);
  }

  if (flat) {
    // Keep the whole screen on the world square: clamp the centre's Mercator y,
    // soften the seams of the clamp, then clamp once more (exact).
    const pitchC = pitchS.map((p) => Math.max(0, Math.min(75, p)));
    const bounds = (i: number): [number, number] => {
      zs[i] = Math.max(zs[i], fillZoom(bearingS[i], pitchC[i]) - WORLD_FILL_MARGIN * 0.5);
      const r = screenWorldYRange({ lon: 0, lat: 0, zoom: zs[i], bearing: bearingS[i], pitch: pitchC[i] }, vp);
      if (!r) return [0, 1];
      const lo = -r[0];
      const hi = 1 - r[1];
      return lo <= hi ? [lo, hi] : [(lo + hi) / 2, (lo + hi) / 2];
    };
    const clampY = (ys: number[]) => ys.map((y, i) => {
      const [lo, hi] = bounds(i);
      return Math.min(hi, Math.max(lo, y));
    });
    const ys = clampY(cs.map((c) => mercator(c)[1]));
    const soft = clampY(gaussianSmooth(ys, sigma * 0.3));
    cs = cs.map((c, i) => [c[0], mercatorLat(soft[i])] as LngLat);
    // say so when the flat map cannot hold both ends at once (e.g. over the pole)
    const i0 = Math.min(N - 1, Math.round(ph.route[0] * fps * spf));
    const cam0: Camera = { lon: cs[i0][0], lat: cs[i0][1], zoom: zs[i0], bearing: bearingS[i0], pitch: pitchC[i0] };
    const onScreen = (p: LngLat) => {
      const s = project(p, cam0, vp, 'mercator');
      return s.visible && s.x >= 0 && s.x <= vp.width && s.y >= 0 && s.y <= vp.height;
    };
    if (!onScreen(O) || !onScreen(Dst)) warnings.push('This route is too wide for one flat-map frame at this aspect ratio, so the camera pans along it instead of showing both ends at once. The realistic theme (globe) shows it whole.');
  }

  // ---- roll from bearing angular velocity (banking) ----
  const roll = new Array<number>(N).fill(0);
  if (P.roll > 0) {
    const dt = 1 / (fps * spf);
    for (let i = 1; i < N - 1; i++) {
      const w = (bearingS[i + 1] - bearingS[i - 1]) / (2 * dt);
      roll[i] = Math.max(-P.roll, Math.min(P.roll, -0.18 * w));
    }
  }
  const rollS = gaussianSmooth(roll, sigma);

  const camera: CameraTrack = {
    samplesPerFrame: spf,
    lon: cs.map((c) => c[0]),
    lat: cs.map((c) => c[1]),
    zoom: zs,
    bearing: bearingS,
    pitch: pitchS.map((p) => Math.max(0, Math.min(75, p))),
    roll: rollS,
  };

  // ---- validation ----
  warnings.push(...validateTrack(camera, fps, input, ph));
  const at = (t: number): Camera => {
    const i = Math.min(N - 1, Math.round(t * fps * spf));
    return { lon: camera.lon[i], lat: camera.lat[i], zoom: camera.zoom[i], bearing: camera.bearing[i], pitch: camera.pitch[i] };
  };
  return {
    camera,
    routeProgress: { values: prog },
    phases: ph,
    keyframes: { establish: at(0), overview: at(ph.route[0]), arrival: at(ph.reveal[0]), end: at(D) },
    warnings,
  };
}

/** Sample camera state at time t (seconds) with linear interpolation between sub-frame samples. */
export function sampleTrack(track: CameraTrack, fps: number, t: number): Camera & { roll: number } {
  const x = t * fps * track.samplesPerFrame;
  const n = track.zoom.length;
  const i0 = Math.max(0, Math.min(n - 1, Math.floor(x)));
  const i1 = Math.min(n - 1, i0 + 1);
  const f = Math.max(0, Math.min(1, x - i0));
  const L = (a: number[]) => a[i0] + (a[i1] - a[i0]) * f;
  return { lon: L(track.lon), lat: L(track.lat), zoom: L(track.zoom), bearing: L(track.bearing), pitch: L(track.pitch), roll: L(track.roll) };
}

export function sampleCurve(curve: TimelineCurve, fps: number, spf: number, t: number): number {
  const x = t * fps * spf;
  const n = curve.values.length;
  const i0 = Math.max(0, Math.min(n - 1, Math.floor(x)));
  const i1 = Math.min(n - 1, i0 + 1);
  const f = Math.max(0, Math.min(1, x - i0));
  return curve.values[i0] + (curve.values[i1] - curve.values[i0]) * f;
}

/** Automated checks: no jumps, endpoints framed, route framed at overview. */
export function validateTrack(track: CameraTrack, fps: number, input: DirectorInput, ph: Phases): string[] {
  const issues: string[] = [];
  const spf = track.samplesPerFrame;
  const N = track.zoom.length;
  for (let i = 0; i < N; i++) {
    if (![track.lon[i], track.lat[i], track.zoom[i], track.bearing[i], track.pitch[i]].every(Number.isFinite)) {
      issues.push(`camera sample ${i} is not finite`);
      return issues;
    }
  }
  let maxDz = 0;
  let maxDb = 0;
  let maxPx = 0;
  for (let i = spf; i < N; i += spf) {
    maxDz = Math.max(maxDz, Math.abs(track.zoom[i] - track.zoom[i - spf]));
    maxDb = Math.max(maxDb, Math.abs(track.bearing[i] - track.bearing[i - spf]));
    if (Math.abs(track.lon[i] - track.lon[i - spf]) > 90) issues.push(`longitude jump at frame ${i / spf}`);
    const cam: LngLat = [track.lon[i - spf], track.lat[i - spf]];
    const s = project([track.lon[i], track.lat[i]], { lon: cam[0], lat: cam[1], zoom: track.zoom[i], bearing: track.bearing[i], pitch: 0 }, { width: input.viewport.width, height: input.viewport.height, padding: { top: 0, right: 0, bottom: 0, left: 0 } }, 'mercator');
    maxPx = Math.max(maxPx, Math.hypot(s.x - input.viewport.width / 2, s.y - input.viewport.height / 2));
  }
  const per60 = 60 / fps;
  if (maxDz / per60 > 0.25) issues.push(`zoom changes ${maxDz.toFixed(3)} levels in one frame (possible jump)`);
  if (maxDb / per60 > 3) issues.push(`bearing changes ${maxDb.toFixed(2)}° in one frame (possible spin)`);
  const vp = input.viewport;
  const inSafe = (p: LngLat, i: number) => {
    const cam: Camera = { lon: track.lon[i], lat: track.lat[i], zoom: track.zoom[i], bearing: track.bearing[i], pitch: track.pitch[i] };
    const s = project(p, cam, vp, input.personality.projection);
    return s.visible && s.x >= vp.padding.left && s.x <= vp.width - vp.padding.right && s.y >= vp.padding.top && s.y <= vp.height - vp.padding.bottom;
  };
  const idx = (t: number) => Math.min(N - 1, Math.round(t * fps * spf));
  if (!inSafe(input.origin, idx(ph.establish[0] + 0.1))) issues.push('origin is not inside the safe area while establishing');
  if (!inSafe(input.destination, idx(input.durationSec - 0.05))) issues.push('destination is not inside the safe area at the end');
  return issues;
}
