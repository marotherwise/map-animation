/**
 * Natural Earth lookups in Node: which countries and seas a route crosses,
 * with authoritative English/Arabic names and label anchor points.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import bbox from '@turf/bbox';
import type { Feature, MultiPolygon, Polygon } from 'geojson';
import { GLOBAL_DIR } from '../data-manager/paths.ts';
import { wrapLon, type LngLat } from './geodesy.ts';

interface Indexed {
  feature: Feature<Polygon | MultiPolygon, Record<string, any>>;
  bbox: [number, number, number, number];
}

const cache = new Map<string, Indexed[]>();

function load(layer: string): Indexed[] {
  const hit = cache.get(layer);
  if (hit) return hit;
  const file = join(GLOBAL_DIR, 'naturalearth', `${layer}.geojson`);
  if (!existsSync(file)) throw new Error(`Natural Earth layer missing: ${file}. Run setup.bat.`);
  const fc = JSON.parse(readFileSync(file, 'utf8'));
  const out: Indexed[] = fc.features.map((f: any) => ({ feature: f, bbox: bbox(f) as [number, number, number, number] }));
  cache.set(layer, out);
  return out;
}

function hit(list: Indexed[], p: LngLat): Indexed | undefined {
  const q: LngLat = [wrapLon(p[0]), p[1]];
  for (const it of list) {
    const [w, s, e, n] = it.bbox;
    if (q[0] < w || q[0] > e || q[1] < s || q[1] > n) continue;
    if (booleanPointInPolygon(q, it.feature)) return it;
  }
  return undefined;
}

export interface CountryHit {
  a3: string;
  a2: string;
  nameEn: string;
  nameAr: string | null;
  label: LngLat;
  labelRank: number;
}

export function countryAt(p: LngLat): CountryHit | undefined {
  const h = hit(load('ne_10m_admin_0_countries'), p);
  if (!h) return undefined;
  const pr = h.feature.properties;
  return { a3: pr.ADM0_A3, a2: pr.ISO_A2_EH, nameEn: pr.NAME_EN ?? pr.NAME, nameAr: pr.NAME_AR ?? null, label: [pr.LABEL_X, pr.LABEL_Y], labelRank: pr.LABELRANK ?? 5 };
}

function toHit(h: Indexed): CountryHit {
  const pr = h.feature.properties;
  return { a3: pr.ADM0_A3, a2: pr.ISO_A2_EH, nameEn: pr.NAME_EN ?? pr.NAME, nameAr: pr.NAME_AR ?? null, label: [pr.LABEL_X, pr.LABEL_Y], labelRank: pr.LABELRANK ?? 5 };
}

/** Country by ISO 3166-1 alpha-2 code (the code GeoNames gives each city). */
export function countryByCode(a2: string): CountryHit | undefined {
  const h = load('ne_10m_admin_0_countries').find((it) => it.feature.properties.ISO_A2_EH === a2);
  return h ? toHit(h) : undefined;
}

/**
 * Ordered list of countries the polyline passes over (sampled every ~step points).
 * endCodes are the ISO codes of the first and last city: a city on the coast can
 * fall just outside the generalised Natural Earth outline (Dubai Creek does), and
 * the origin and destination countries must never go missing.
 */
export function countriesAlong(coords: LngLat[], samples = 120, endCodes?: [string, string]): CountryHit[] {
  const out: CountryHit[] = [];
  const first = countryAt(coords[0]) ?? (endCodes ? countryByCode(endCodes[0]) : undefined);
  if (first) out.push(first);
  const step = Math.max(1, Math.floor(coords.length / samples));
  for (let i = 0; i < coords.length; i += step) {
    const c = countryAt(coords[i]);
    if (c && !out.some((o) => o.a3 === c.a3)) out.push(c);
  }
  const last = countryAt(coords[coords.length - 1]) ?? (endCodes ? countryByCode(endCodes[1]) : undefined);
  if (last && !out.some((o) => o.a3 === last.a3)) out.push(last);
  else if (last && out.at(-1)!.a3 !== last.a3 && out.length > 1 && out[0].a3 !== last.a3) {
    // re-entered earlier: the destination country still goes last
    out.splice(out.findIndex((o) => o.a3 === last.a3), 1);
    out.push(last);
  }
  return out;
}

export interface SeaHit {
  nameEn: string;
  nameAr: string | null;
  label: LngLat;
  scalerank: number;
  featurecla: string;
}

export function seasAlong(coords: LngLat[], samples = 80): SeaHit[] {
  const list = load('ne_10m_geography_marine_polys');
  const out: SeaHit[] = [];
  const step = Math.max(1, Math.floor(coords.length / samples));
  for (let i = 0; i < coords.length; i += step) {
    const h = hit(list, coords[i]);
    if (!h) continue;
    const pr = h.feature.properties;
    const nameEn = pr.name_en ?? pr.name;
    if (!nameEn || out.some((o) => o.nameEn === nameEn)) continue;
    // Label anchor: polygon bbox centre when it lies inside the water body, else the crossing point.
    const [w, s, e, n] = h.bbox;
    const centre: LngLat = [(w + e) / 2, (s + n) / 2];
    const label = booleanPointInPolygon(centre, h.feature) ? centre : ([wrapLon(coords[i][0]), coords[i][1]] as LngLat);
    out.push({ nameEn, nameAr: pr.name_ar ?? null, label, scalerank: pr.scalerank ?? 5, featurecla: pr.featurecla ?? 'sea' });
  }
  return out;
}
