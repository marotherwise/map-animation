/**
 * Geodesy on the WGS84 ellipsoid (GeographicLib, Karney 2013) plus Web Mercator
 * and unit-sphere helpers. All coordinates are [longitude, latitude] in degrees
 * (GeoJSON order). Runs in Node and the browser.
 */
// @ts-ignore - geographiclib-geodesic ships without types
import geodesicLib from 'geographiclib-geodesic';

export type LngLat = [number, number];

const { Geodesic } = geodesicLib as any;
const WGS84 = Geodesic.WGS84;
const DEG = Math.PI / 180;
export const MERCATOR_MAX_LAT = 85.0511287798066;
export const EARTH_RADIUS_M = 6371008.8;

export class CoordinateError extends Error {
  code = 'INVALID_COORDINATE';
}

/** Throws unless [lon, lat] is a valid WGS84 coordinate in GeoJSON order. */
export function assertLngLat(p: LngLat, what = 'coordinate'): void {
  const [lon, lat] = p;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new CoordinateError(`${what}: not a finite number (${p})`);
  if (lat < -90 || lat > 90) throw new CoordinateError(`${what}: latitude ${lat} out of range; coordinates must be [lon, lat]`);
  if (lon < -540 || lon > 540) throw new CoordinateError(`${what}: longitude ${lon} out of range`);
}

export function wrapLon(lon: number): number {
  const w = ((((lon + 180) % 360) + 360) % 360) - 180;
  return w === -180 && lon > 0 ? 180 : w;
}

export interface Inverse {
  distanceM: number;
  /** Initial azimuth at a, degrees clockwise from north. */
  azimuth1: number;
  azimuth2: number;
}

export function geodesicInverse(a: LngLat, b: LngLat): Inverse {
  const r = WGS84.Inverse(a[1], a[0], b[1], b[0]);
  return { distanceM: r.s12, azimuth1: r.azi1, azimuth2: r.azi2 };
}

export function geodesicDistanceKm(a: LngLat, b: LngLat): number {
  return geodesicInverse(a, b).distanceM / 1000;
}

/** Destination point from `a` along azimuth (deg) for distance (m) on WGS84. */
export function geodesicDirect(a: LngLat, azimuthDeg: number, distanceM: number): LngLat {
  const r = WGS84.Direct(a[1], a[0], azimuthDeg, distanceM);
  return [r.lon2, r.lat2];
}

/**
 * Dense geodesic polyline from a to b (shortest path on the ellipsoid, i.e. the
 * ellipsoidal equivalent of the great circle). Longitudes are unwrapped so the
 * line is continuous across the antimeridian (values may exceed ±180).
 */
export function geodesicPath(a: LngLat, b: LngLat, maxSegmentKm = 10, maxPoints = 2048): LngLat[] {
  const inv = WGS84.Inverse(a[1], a[0], b[1], b[0], Geodesic.STANDARD | Geodesic.DISTANCE_IN);
  const total = inv.s12 as number;
  if (total < 1) return [a, [...b] as LngLat];
  const n = Math.min(maxPoints, Math.max(2, Math.ceil(total / 1000 / maxSegmentKm) + 1));
  const line = WGS84.InverseLine(a[1], a[0], b[1], b[0], Geodesic.LATITUDE | Geodesic.LONGITUDE | Geodesic.DISTANCE_IN | Geodesic.LONG_UNROLL);
  const pts: LngLat[] = [];
  for (let i = 0; i < n; i++) {
    const s = (total * i) / (n - 1);
    const p = line.Position(s, Geodesic.LATITUDE | Geodesic.LONGITUDE | Geodesic.LONG_UNROLL);
    pts.push([p.lon2, p.lat2]);
  }
  return unwrapLongitudes(pts);
}

/** Make longitudes continuous (each step < 180°), starting from the first point's canonical longitude. */
export function unwrapLongitudes(pts: LngLat[]): LngLat[] {
  if (pts.length === 0) return pts;
  const out: LngLat[] = [[wrapLon(pts[0][0]), pts[0][1]]];
  for (let i = 1; i < pts.length; i++) {
    const prev = out[i - 1][0];
    let lon = pts[i][0];
    while (lon - prev > 180) lon -= 360;
    while (lon - prev < -180) lon += 360;
    out.push([lon, pts[i][1]]);
  }
  return out;
}

/** Shift a longitude by ±360k so it is within 180° of `ref`. */
export function nearestLon(lon: number, ref: number): number {
  let l = lon;
  while (l - ref > 180) l -= 360;
  while (l - ref < -180) l += 360;
  return l;
}

export function cumulativeDistancesKm(pts: LngLat[]): number[] {
  const out = [0];
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + geodesicDistanceKm(pts[i - 1], pts[i]));
  return out;
}

/** Point at fraction t (0..1) of the polyline's length, with the local bearing. */
export function alongPolyline(pts: LngLat[], cum: number[], t: number): { point: LngLat; index: number; bearing: number } {
  const total = cum[cum.length - 1];
  const target = Math.min(1, Math.max(0, t)) * total;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= target) lo = mid;
    else hi = mid;
  }
  const seg = cum[hi] - cum[lo];
  const f = seg > 0 ? (target - cum[lo]) / seg : 0;
  const a = pts[lo];
  const b = pts[hi];
  const point: LngLat = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  const bearing = pts.length > 1 ? geodesicInverse([wrapLon(a[0]), a[1]], [wrapLon(b[0]), b[1]]).azimuth1 : 0;
  return { point, index: lo, bearing };
}

// ---------- unit sphere ----------
export type Vec3 = [number, number, number];

export function toVec3([lon, lat]: LngLat): Vec3 {
  const l = lon * DEG;
  const p = lat * DEG;
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}

export function fromVec3(v: Vec3): LngLat {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [Math.atan2(v[1], v[0]) / DEG, Math.asin(Math.max(-1, Math.min(1, v[2] / n))) / DEG];
}

export function slerp(a: Vec3, b: Vec3, t: number): Vec3 {
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const om = Math.acos(dot);
  if (om < 1e-9) return [a[0], a[1], a[2]];
  const s = Math.sin(om);
  const wa = Math.sin((1 - t) * om) / s;
  const wb = Math.sin(t * om) / s;
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
}

export function angularDistanceDeg(a: LngLat, b: LngLat): number {
  const va = toVec3(a);
  const vb = toVec3(b);
  return Math.acos(Math.max(-1, Math.min(1, va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2]))) / DEG;
}

// ---------- Web Mercator ----------
/** Mercator world coordinates in [0,1] (x grows east, y grows south). Longitude is not wrapped. */
export function mercator([lon, lat]: LngLat): [number, number] {
  const l = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, lat));
  const x = (lon + 180) / 360;
  const y = (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (l * DEG) / 2))) / 360;
  return [x, y];
}

export function inverseMercator([x, y]: [number, number]): LngLat {
  const lon = x * 360 - 180;
  const y2 = 180 - y * 360;
  const lat = (360 / Math.PI) * Math.atan(Math.exp(y2 * DEG)) - 90;
  return [lon, lat];
}

/** Meters per screen pixel at a latitude for MapLibre zoom (512 px tiles). */
export function metersPerPixel(zoom: number, lat: number): number {
  return (Math.cos(lat * DEG) * 2 * Math.PI * 6378137) / (512 * 2 ** zoom);
}

export function bboxOf(pts: LngLat[]): [number, number, number, number] {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [x, y] of pts) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

export function initialBearing(a: LngLat, b: LngLat): number {
  return geodesicInverse(a, b).azimuth1;
}

/** Signed smallest difference b - a in degrees (-180, 180]. */
export function angleDiff(a: number, b: number): number {
  let d = (((b - a) % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
}
