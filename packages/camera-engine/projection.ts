/**
 * Camera projection model matching MapLibre GL's perspective camera
 * (512 px tiles, vertical fov 36.87°, padding-shifted principal point) for
 * Mercator, plus MapLibre's globe ("vertical-perspective") at low zoom.
 * Used by the director for framing, label layout and validation in Node.
 */
import { mercator, inverseMercator, nearestLon, type LngLat } from '../geo-engine/geodesy.ts';

const DEG = Math.PI / 180;
export const FOV_DEG = 36.87;

export interface Camera {
  lon: number;
  lat: number;
  zoom: number;
  bearing: number;
  pitch: number;
}

export interface Viewport {
  width: number;
  height: number;
  /** MapLibre padding: the camera centre is the centre of the padded rectangle. */
  padding: { top: number; right: number; bottom: number; left: number };
}

/** Projection used at a zoom level, mirroring the themes' projection settings. */
export type ProjectionMode = 'mercator' | 'globe';

export function globeWeight(mode: ProjectionMode, zoom: number): number {
  if (mode === 'mercator') return 0;
  // MapLibre "globe" = interpolate(zoom, 10: vertical-perspective, 12: mercator)
  if (zoom <= 10) return 1;
  if (zoom >= 12) return 0;
  return 1 - (zoom - 10) / 2;
}

export function principalPoint(vp: Viewport): [number, number] {
  const p = vp.padding;
  return [p.left + (vp.width - p.left - p.right) / 2, p.top + (vp.height - p.top - p.bottom) / 2];
}

export interface ScreenPoint {
  x: number;
  y: number;
  visible: boolean;
}

function cameraDistance(vp: Viewport): number {
  return (0.5 * vp.height) / Math.tan((FOV_DEG / 2) * DEG);
}

/** Project ground-frame offsets (px, x right / y down after bearing rotation, z up) through the pitched camera. */
function perspective(gx: number, gy: number, gz: number, pitch: number, D: number): { sx: number; sy: number; depth: number } {
  const sp = Math.sin(pitch * DEG);
  const cp = Math.cos(pitch * DEG);
  const depth = D - gy * sp - gz * cp;
  return { sx: (gx * D) / depth, sy: ((gy * cp - gz * sp) * D) / depth, depth };
}


/** True when the segment camera->point does not pass through the sphere of radius R centred at (0,0,-R). */
function segmentClearsSphere(a: number[], b: number[], R: number): boolean {
  const c = [0, 0, -R];
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const f = [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const t = Math.max(0, Math.min(1, -(f[0] * d[0] + f[1] * d[1] + f[2] * d[2]) / dd));
  const q = [f[0] + d[0] * t, f[1] + d[1] * t, f[2] + d[2] * t];
  return q[0] * q[0] + q[1] * q[1] + q[2] * q[2] > R * R;
}

/**
 * Project a point (optionally raised `altitudeM` metres above the ground, used
 * for cinematic flight arcs) to screen pixels.
 */
export function project(p: LngLat, cam: Camera, vp: Viewport, mode: ProjectionMode, altitudeM = 0): ScreenPoint {
  const [px, py] = principalPoint(vp);
  const D = cameraDistance(vp);
  const b = cam.bearing * DEG;
  const gw = globeWeight(mode, cam.zoom);
  const ws = 512 * 2 ** cam.zoom;

  // Mercator ground offsets
  const lon = nearestLon(p[0], cam.lon);
  const [mx, my] = mercator([lon, p[1]]);
  const [cx, cy] = mercator([cam.lon, cam.lat]);
  const dx = (mx - cx) * ws;
  const dy = (my - cy) * ws;
  let gx = dx * Math.cos(b) + dy * Math.sin(b);
  let gy = -dx * Math.sin(b) + dy * Math.cos(b);
  // metres -> px on the Mercator plane at this latitude
  const altMerc = altitudeM > 0 ? (altitudeM * ws) / (2 * Math.PI * 6378137 * Math.cos(p[1] * DEG)) : 0;
  let gz = altMerc;
  let visible = true;

  if (gw > 0) {
    const R = ws / (2 * Math.PI) / Math.cos(cam.lat * DEG);
    const phc = cam.lat * DEG;
    const ph = p[1] * DEG;
    const dl = (lon - cam.lon) * DEG;
    const e = Math.cos(ph) * Math.sin(dl);
    const n = Math.cos(phc) * Math.sin(ph) - Math.sin(phc) * Math.cos(ph) * Math.cos(dl);
    const u = Math.sin(phc) * Math.sin(ph) + Math.cos(phc) * Math.cos(ph) * Math.cos(dl);
    const Ra = R + (altitudeM > 0 ? (altitudeM * R) / 6371008.8 : 0);
    const ex = Ra * e;
    const ny = -Ra * n;
    const sgx = ex * Math.cos(b) + ny * Math.sin(b);
    const sgy = -ex * Math.sin(b) + ny * Math.cos(b);
    const sgz = Ra * u - R;
    // Horizon test against the sphere (centre at z = -R): the point is visible when
    // it faces the camera, or (raised points) when the sight line clears the sphere.
    const camPos = [0, D * Math.sin(cam.pitch * DEG), D * Math.cos(cam.pitch * DEG)];
    const normal = [sgx, sgy, sgz + R];
    const toCam = [camPos[0] - sgx, camPos[1] - sgy, camPos[2] - sgz];
    visible = normal[0] * toCam[0] + normal[1] * toCam[1] + normal[2] * toCam[2] > 0;
    if (!visible && altitudeM > 0) visible = segmentClearsSphere(camPos, [sgx, sgy, sgz], R);
    gx = gw * sgx + (1 - gw) * gx;
    gy = gw * sgy + (1 - gw) * gy;
    gz = gw * sgz + (1 - gw) * gz;
  }
  const { sx, sy, depth } = perspective(gx, gy, gz, cam.pitch, D);
  return { x: px + sx, y: py + sy, visible: visible && depth > 1 };
}

/** Inverse projection of a screen point onto the Mercator ground plane (pitch-aware). Undefined beyond the horizon. */
export function unprojectMercator(sx: number, sy: number, cam: Camera, vp: Viewport): LngLat | undefined {
  const [px, py] = principalPoint(vp);
  const D = cameraDistance(vp);
  const x = sx - px;
  const y = sy - py;
  const sp = Math.sin(cam.pitch * DEG);
  const cp = Math.cos(cam.pitch * DEG);
  const den = D * cp + y * sp;
  if (den <= 1e-6) return undefined;
  const gy = (y * D) / den;
  const gx = (x * (D - gy * sp)) / D;
  const b = cam.bearing * DEG;
  const dx = gx * Math.cos(b) - gy * Math.sin(b);
  const dy = gx * Math.sin(b) + gy * Math.cos(b);
  const ws = 512 * 2 ** cam.zoom;
  const [cx, cy] = mercator([cam.lon, cam.lat]);
  const my = cy + dy / ws;
  if (my < 0 || my > 1) return undefined;
  return inverseMercator([cx + dx / ws, my]);
}

/**
 * Vertical extent of the screen on the Mercator world square: the world-y offsets
 * (in world widths, relative to the camera centre) of the four screen corners,
 * as [min, max]. Undefined when a corner lies above the horizon. Scales as
 * 2^-zoom, so `log2(max - min)` at zoom 0 is the zoom at which the screen is
 * exactly as tall as the world.
 */
export function screenWorldYRange(cam: Camera, vp: Viewport): [number, number] | undefined {
  const [px, py] = principalPoint(vp);
  const D = cameraDistance(vp);
  const sp = Math.sin(cam.pitch * DEG);
  const cp = Math.cos(cam.pitch * DEG);
  const b = cam.bearing * DEG;
  const ws = 512 * 2 ** cam.zoom;
  let lo = Infinity;
  let hi = -Infinity;
  for (const [sx, sy] of [[0, 0], [vp.width, 0], [0, vp.height], [vp.width, vp.height]]) {
    const x = sx - px;
    const y = sy - py;
    const den = D * cp + y * sp;
    if (den <= 1e-6) return undefined;
    const gy = (y * D) / den;
    const gx = (x * (D - gy * sp)) / D;
    const dy = (gx * Math.sin(b) + gy * Math.cos(b)) / ws;
    lo = Math.min(lo, dy);
    hi = Math.max(hi, dy);
  }
  return [lo, hi];
}

/**
 * Geographic sample points covering the whole screen (for data-coverage checks).
 * `dz` is the tile-zoom offset MapLibre uses at that point of a pitched view:
 * ground farther than the centre is drawn from lower-zoom tiles (dz < 0), nearer
 * ground from higher-zoom tiles (dz > 0). A point only needs sharp data up to
 * camera zoom + dz.
 */
export function screenFootprint(cam: Camera, vp: Viewport, mode: ProjectionMode): { p: LngLat; dz: number }[] {
  const pts: { p: LngLat; dz: number }[] = [];
  if (globeWeight(mode, cam.zoom) >= 1 && cam.zoom < 4) return pts; // whole-globe views are covered by world packs only
  const [px, py] = principalPoint(vp);
  const D = cameraDistance(vp);
  const sp = Math.sin(cam.pitch * DEG);
  const cp = Math.cos(cam.pitch * DEG);
  for (const fy of [0.02, 0.25, 0.5, 0.75, 0.98]) {
    for (const fx of [0.02, 0.5, 0.98]) {
      const sx = fx * vp.width;
      const sy = fy * vp.height;
      const g = unprojectMercator(sx, sy, cam, vp);
      if (!g) continue;
      // distance from the camera to this ground point relative to the centre distance
      const y = sy - py;
      const x = sx - px;
      const gy = (y * D) / (D * cp + y * sp);
      const gx = (x * (D - gy * sp)) / D;
      const camY = D * sp;
      const camZ = D * cp;
      const dist = Math.hypot(gx, gy - camY, camZ);
      // MapLibre never loads tiles above the centre zoom, so nearer ground needs no more than the centre.
      pts.push({ p: g, dz: Math.min(0, -Math.log2(dist / D)) });
    }
  }
  return pts;
}

export interface FitResult {
  zoom: number;
  fits: boolean;
}

/**
 * Highest zoom (<= maxZoom) at which every point projects inside the padded
 * rectangle shrunk by `margin` px, for the given centre/bearing/pitch.
 */
export function fitZoom(points: LngLat[], center: LngLat, bearing: number, pitch: number, vp: Viewport, mode: ProjectionMode, margin: number, minZoom = 0, maxZoom = 18): FitResult {
  const inside = (z: number) => {
    const cam: Camera = { lon: center[0], lat: center[1], zoom: z, bearing, pitch };
    for (const p of points) {
      const s = project(p, cam, vp, mode);
      if (!s.visible) return false;
      if (s.x < vp.padding.left + margin || s.x > vp.width - vp.padding.right - margin) return false;
      if (s.y < vp.padding.top + margin || s.y > vp.height - vp.padding.bottom - margin) return false;
    }
    return true;
  };
  if (!inside(minZoom)) return { zoom: minZoom, fits: false };
  let lo = minZoom;
  let hi = maxZoom;
  if (inside(hi)) return { zoom: hi, fits: true };
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (inside(mid)) lo = mid;
    else hi = mid;
  }
  return { zoom: lo, fits: true };
}
