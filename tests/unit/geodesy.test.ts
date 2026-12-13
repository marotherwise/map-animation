import { describe, expect, it } from 'vitest';
import {
  geodesicDistanceKm,
  geodesicPath,
  unwrapLongitudes,
  wrapLon,
  initialBearing,
  mercator,
  inverseMercator,
  assertLngLat,
  type LngLat,
} from '../../packages/geo-engine/geodesy.ts';
import { classifyDistance } from '../../packages/route-engine/routes.ts';

// Reference distances: WGS84 geodesics between the GeoNames city points.
const JEDDAH: LngLat = [39.18624, 21.49012];
const ISTANBUL: LngLat = [28.94966, 41.01384];
const LONDON: LngLat = [-0.12574, 51.50853];
const PARIS: LngLat = [2.3488, 48.85341];
const SYDNEY: LngLat = [151.20732, -33.86785];
const LOS_ANGELES: LngLat = [-118.24368, 34.05223];

describe('geodesy', () => {
  it('measures WGS84 geodesic distances', () => {
    expect(geodesicDistanceKm(LONDON, PARIS)).toBeCloseTo(343.9, 0);
    expect(geodesicDistanceKm(JEDDAH, ISTANBUL)).toBeGreaterThan(2360);
    expect(geodesicDistanceKm(JEDDAH, ISTANBUL)).toBeLessThan(2380);
    expect(geodesicDistanceKm(SYDNEY, LOS_ANGELES)).toBeGreaterThan(12040);
    expect(geodesicDistanceKm(SYDNEY, LOS_ANGELES)).toBeLessThan(12080);
    expect(geodesicDistanceKm(PARIS, PARIS)).toBe(0);
  });

  it('is symmetric', () => {
    expect(geodesicDistanceKm(LONDON, PARIS)).toBeCloseTo(geodesicDistanceKm(PARIS, LONDON), 6);
  });

  it('builds a dense path that starts and ends on the cities', () => {
    const p = geodesicPath(JEDDAH, ISTANBUL, 10);
    expect(p[0][0]).toBeCloseTo(JEDDAH[0], 6);
    expect(p[p.length - 1][1]).toBeCloseTo(ISTANBUL[1], 6);
    expect(p.length).toBeGreaterThan(200);
  });

  it('keeps longitudes continuous across the antimeridian', () => {
    const p = unwrapLongitudes(geodesicPath(SYDNEY, LOS_ANGELES, 25));
    for (let i = 1; i < p.length; i++) expect(Math.abs(p[i][0] - p[i - 1][0])).toBeLessThan(5);
    expect(p[p.length - 1][0]).toBeGreaterThan(180); // went east past 180
  });

  it('wraps longitudes into [-180, 180]', () => {
    expect(wrapLon(190)).toBeCloseTo(-170);
    expect(wrapLon(-190)).toBeCloseTo(170);
    expect(wrapLon(540)).toBeCloseTo(180);
    expect(Math.abs(wrapLon(-180))).toBeCloseTo(180); // the antimeridian, either sign
  });

  it('computes initial bearings', () => {
    expect(initialBearing([0, 0], [0, 10])).toBeCloseTo(0, 3);
    expect(initialBearing([0, 0], [10, 0])).toBeCloseTo(90, 3);
  });

  it('round-trips Web Mercator', () => {
    const back = inverseMercator(mercator(JEDDAH));
    expect(back[0]).toBeCloseTo(JEDDAH[0], 8);
    expect(back[1]).toBeCloseTo(JEDDAH[1], 8);
  });

  it('rejects invalid coordinates', () => {
    expect(() => assertLngLat([0, 95])).toThrow();
    expect(() => assertLngLat([Number.NaN, 0])).toThrow();
  });

  it('classifies distances', () => {
    expect(classifyDistance(66)).toBe('local');
    expect(classifyDistance(344)).toBe('regional');
    expect(classifyDistance(2370)).toBe('international');
    expect(classifyDistance(6000)).toBe('intercontinental');
    expect(classifyDistance(12063)).toBe('very-long');
  });
});
