/**
 * Data coverage detection: which installed packs cover a location, and the
 * highest zoom at which the theme's data is genuinely sharp there.
 */
import { PACKS, type PackDefinition } from './packs.ts';
import { isPackInstalled } from './manifest.ts';
import type { LngLat } from '../geo-engine/geodesy.ts';
import { wrapLon } from '../geo-engine/geodesy.ts';

export interface InstalledCoverage {
  imagery: PackDefinition[];
  vector: PackDefinition[];
  terrain: PackDefinition[];
}

let cache: InstalledCoverage | undefined;

export function installedCoverage(refresh = false): InstalledCoverage {
  if (cache && !refresh) return cache;
  const installed = PACKS.filter((p) => isPackInstalled(p.id));
  cache = {
    imagery: installed.filter((p) => p.kind === 'raster'),
    vector: installed.filter((p) => p.kind === 'vector'),
    terrain: installed.filter((p) => p.kind === 'terrain'),
  };
  return cache;
}

export function packCovers(pack: PackDefinition, p: LngLat): boolean {
  if (pack.coverage === 'world') return true;
  const lon = wrapLon(p[0]);
  return pack.coverage.some(({ bbox: [w, s, e, n] }) => lon >= w && lon <= e && p[1] >= s && p[1] <= n);
}

/** Highest sharp zoom among packs of a kind covering p; -Infinity if none. */
export function sharpZoomAt(packs: PackDefinition[], p: LngLat): number {
  let z = -Infinity;
  for (const pack of packs) if (packCovers(pack, p)) z = Math.max(z, pack.sharpZoom);
  return z;
}

export function zoomLimiter(kind: 'imagery' | 'vector' | 'naturalearth', themeMaxZoom: number): (p: LngLat) => number {
  const cov = installedCoverage();
  if (kind === 'naturalearth') return () => themeMaxZoom;
  const packs = kind === 'imagery' ? cov.imagery : cov.vector;
  return (p) => Math.min(themeMaxZoom, sharpZoomAt(packs, p));
}

export function coveringPackIds(p: LngLat): string[] {
  const cov = installedCoverage();
  return [...cov.imagery, ...cov.vector, ...cov.terrain].filter((pk) => packCovers(pk, p)).map((pk) => pk.id);
}
