/**
 * Offline city search over the local GeoNames database (Node only).
 * Exact, prefix, transliteration-skeleton and fuzzy matching, Arabic + English,
 * "City, Country" disambiguation and coordinate input.
 */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CITY_DB, ROOT } from '../data-manager/paths.ts';
import { normalizeName, consonantSkeleton, hasArabic, editDistance, articleVariants } from './text.ts';
import { geodesicDistanceKm, type LngLat } from './geodesy.ts';

export interface City {
  id: number;
  name: string;
  nameEn: string;
  nameAr: string | null;
  lon: number;
  lat: number;
  countryCode: string;
  countryEn: string;
  countryAr: string | null;
  admin1: string | null;
  admin1Ar: string | null;
  population: number;
  featureCode: string;
  timezone: string;
}

export interface CityMatch extends City {
  score: number;
  matchType: 'exact' | 'prefix' | 'transliteration' | 'fuzzy' | 'coordinates';
  matchedAlias: string;
  /** Display names chosen for this query (respects the user's own spelling, e.g. "Makkah" vs "Mecca"). */
  displayEn: string;
  displayAr: string | null;
}

export class CityLookupError extends Error {
  constructor(
    public code: 'CITY_NOT_FOUND' | 'CITY_AMBIGUOUS' | 'DATA_MISSING' | 'INVALID_COORDINATE',
    message: string,
    public candidates: CityMatch[] = [],
  ) {
    super(message);
  }
}

interface AliasRow { place_id: number; alias: string; norm: string; lang: string; preferred: number; historic: number; colloquial: number; }
interface PlaceRow { id: number; name: string; name_en: string; name_ar: string | null; lat: number; lon: number; fcode: string; cc: string; admin1_name: string | null; admin1_ar: string | null; population: number; timezone: string; country_en: string; country_ar: string | null; }

let db: DatabaseSync | undefined;
const stmts: Record<string, StatementSync> = {};

function open(): DatabaseSync {
  if (db) return db;
  if (!existsSync(CITY_DB)) throw new CityLookupError('DATA_MISSING', `City database not installed (${CITY_DB}). Run setup.bat.`);
  db = new DatabaseSync(CITY_DB, { readOnly: true });
  const q = (name: string, sql: string) => (stmts[name] = db!.prepare(sql));
  q('exact', 'SELECT place_id, alias, norm, lang, preferred, historic, colloquial FROM aliases WHERE norm = ? LIMIT 400');
  q('prefix', 'SELECT place_id, alias, norm, lang, preferred, historic, colloquial FROM aliases WHERE norm >= ? AND norm < ? LIMIT 600');
  q('skel', 'SELECT place_id, alias, norm, lang, preferred, historic, colloquial FROM aliases WHERE skel = ? LIMIT 8000');
  q('fuzzy', 'SELECT place_id, alias, norm, lang, preferred, historic, colloquial FROM aliases WHERE first = ? AND len BETWEEN ? AND ?');
  q('place', `SELECT p.id, p.name, p.name_en, p.name_ar, p.lat, p.lon, p.fcode, p.cc, p.admin1_name, p.admin1_ar, p.population, p.timezone,
      c.name_en AS country_en, c.name_ar AS country_ar FROM places p LEFT JOIN countries c ON c.cc = p.cc WHERE p.id = ?`);
  q('country', 'SELECT DISTINCT cc FROM country_aliases WHERE norm = ?');
  q('nearby', `SELECT p.id FROM places p WHERE p.lat BETWEEN ? AND ? AND p.lon BETWEEN ? AND ? ORDER BY p.population DESC LIMIT 50`);
  return db;
}

const FEATURE_BONUS: Record<string, number> = { PPLC: 15, PPLA: 9, PPLA2: 4, PPLA3: 1, PPLG: 6, PPL: 0, PPLX: -12, PPLH: -30, PPLQ: -40, PPLW: -40, PPLF: -8, PPLL: -6 };
const MATCH_BASE = { exact: 100, prefix: 64, transliteration: 58, fuzzy: 50, coordinates: 100 } as const;

function placeById(id: number): PlaceRow | undefined {
  return stmts.place.get(id) as PlaceRow | undefined;
}

/** Current official short names where GeoNames/Natural Earth still carry an older form. */
const COUNTRY_DISPLAY_EN: Record<string, string> = { TR: 'Türkiye', CZ: 'Czechia' };

export interface PlaceCorrection { geonameId: number; name: string; lngLat: LngLat; km: number; reason: string }

let corrections: Map<number, PlaceCorrection> | undefined;

/**
 * Reviewed city points that replace a GeoNames point lying far from the city
 * centre (assets/place-corrections.json, found with scripts/audit-places.ts).
 */
export function placeCorrections(): Map<number, PlaceCorrection> {
  if (corrections) return corrections;
  const file = join(ROOT, 'assets', 'place-corrections.json');
  const list = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { corrections: PlaceCorrection[] }).corrections : [];
  corrections = new Map(list.map((c) => [c.geonameId, c]));
  return corrections;
}

function toCity(p: PlaceRow): City {
  const fix = placeCorrections().get(p.id);
  return {
    id: p.id, name: p.name, nameEn: p.name_en, nameAr: p.name_ar, lon: fix ? fix.lngLat[0] : p.lon, lat: fix ? fix.lngLat[1] : p.lat, countryCode: p.cc, countryEn: COUNTRY_DISPLAY_EN[p.cc] ?? p.country_en ?? p.cc,
    countryAr: p.country_ar, admin1: p.admin1_name, admin1Ar: p.admin1_ar, population: p.population, featureCode: p.fcode, timezone: p.timezone,
  };
}

function titleCase(s: string): string {
  return s.replace(/(^|[\s\-'])(\p{Ll})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}

function parseCoordinates(q: string): LngLat | null {
  const m = q.trim().replace(/^@/, '').match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  // Convention: "lat, lon" (as typed in most map apps). Unambiguous lon-first input is accepted.
  if (Math.abs(a) <= 90 && Math.abs(b) <= 180) return [b, a];
  if (Math.abs(b) <= 90 && Math.abs(a) <= 180) return [a, b];
  throw new CityLookupError('INVALID_COORDINATE', `Coordinates out of range: ${q}`);
}

export function nearestPlace(p: LngLat, maxKm = 30): City | undefined {
  open();
  const d = maxKm / 111;
  const rows = stmts.nearby.all(p[1] - d, p[1] + d, p[0] - d / Math.max(0.1, Math.cos((p[1] * Math.PI) / 180)), p[0] + d / Math.max(0.1, Math.cos((p[1] * Math.PI) / 180))) as { id: number }[];
  let best: { city: City; score: number } | undefined;
  for (const r of rows) {
    const c = toCity(placeById(r.id)!);
    const km = geodesicDistanceKm(p, [c.lon, c.lat]);
    if (km > maxKm) continue;
    const score = Math.log10(c.population + 10) * 10 - km;
    if (!best || score > best.score) best = { city: c, score };
  }
  return best?.city;
}

/** Closest place by distance alone (no population weighting). */
function closestPlace(p: LngLat, maxKm: number): City | undefined {
  open();
  const d = maxKm / 111;
  const k = Math.max(0.1, Math.cos((p[1] * Math.PI) / 180));
  const rows = stmts.nearby.all(p[1] - d, p[1] + d, p[0] - d / k, p[0] + d / k) as { id: number }[];
  let best: { city: City; km: number } | undefined;
  for (const r of rows) {
    const c = toCity(placeById(r.id)!);
    const km = geodesicDistanceKm(p, [c.lon, c.lat]);
    if (km <= maxKm && (!best || km < best.km)) best = { city: c, km };
  }
  return best?.city;
}

export function searchCities(query: string, limit = 10): CityMatch[] {
  open();
  const raw = query.trim();
  if (!raw) return [];

  const coords = parseCoordinates(raw);
  if (coords) {
    // Name the point after the closest gazetteer place within 3 km (e.g. a district),
    // otherwise after the most prominent place within 25 km.
    const close = closestPlace(coords, 3);
    const near = close ?? nearestPlace(coords, 25);
    const prefixEn = close ? '' : 'Near ';
    const prefixAr = close ? '' : 'قرب ';
    const base: City = near ?? {
      id: 0, name: raw, nameEn: raw, nameAr: null, lon: coords[0], lat: coords[1], countryCode: '', countryEn: '', countryAr: null, admin1: null, admin1Ar: null, population: 0, featureCode: 'COORD', timezone: '',
    };
    return [{ ...base, lon: coords[0], lat: coords[1], score: 100, matchType: 'coordinates', matchedAlias: raw, displayEn: near ? prefixEn + near.nameEn : raw, displayAr: near?.nameAr ? prefixAr + near.nameAr : null }];
  }

  // "City, Country" or "City، الدولة"
  const parts = raw.split(/[,،]/).map((s) => s.trim()).filter(Boolean);
  const namePart = parts[0];
  let countryFilter: Set<string> | undefined;
  let admin1Hint: string | undefined;
  if (parts.length > 1) {
    const qualifier = normalizeName(parts.slice(1).join(' '));
    const ccs = new Set<string>();
    for (const v of articleVariants(qualifier)) for (const r of stmts.country.all(v) as { cc: string }[]) ccs.add(r.cc);
    if (ccs.size) countryFilter = ccs;
    else admin1Hint = qualifier;
  }

  const norm = normalizeName(namePart);
  if (!norm) return [];
  const arabicQuery = hasArabic(namePart);
  const candidates = new Map<number, { type: CityMatch['matchType']; alias: AliasRow; quality: number }>();
  const consider = (rows: AliasRow[], type: CityMatch['matchType'], quality = 0) => {
    for (const r of rows) {
      const prev = candidates.get(r.place_id);
      const q = quality + (r.preferred ? 4 : 0) - (r.historic ? 20 : 0) - (r.colloquial ? 6 : 0) + (arabicQuery && r.lang === 'ar' ? 4 : 0) + (r.lang === 'en' ? 2 : 0);
      if (!prev || MATCH_BASE[type] + q > MATCH_BASE[prev.type] + prev.quality) candidates.set(r.place_id, { type, alias: r, quality: q });
    }
  };

  for (const v of articleVariants(norm)) consider(stmts.exact.all(v) as unknown as AliasRow[], 'exact', v === norm ? 0 : -3);
  if (norm.length >= 2) {
    const rows = stmts.prefix.all(norm, norm + '￿') as unknown as AliasRow[];
    consider(rows.filter((r) => r.norm !== norm), 'prefix', Math.round((norm.length / 24) * 20) - 10);
  }
  if (candidates.size < limit && norm.length >= 3) {
    const skel = consonantSkeleton(norm);
    if (skel.length >= 2) {
      // Arabic queries may legitimately match a Latin alias only through the skeleton;
      // Latin queries must also stay close in spelling, so nonsense input finds nothing.
      const rows = (stmts.skel.all(skel) as unknown as AliasRow[]).filter(
        (r) => (arabicQuery ? true : !hasArabic(r.norm) && editDistance(norm, r.norm, 3) <= Math.max(2, Math.floor(norm.length / 3))),
      );
      consider(rows, 'transliteration');
    }
  }
  if (candidates.size === 0 && norm.length >= 4) {
    const max = norm.length >= 8 ? 2 : 1;
    const rows = stmts.fuzzy.all(norm[0], norm.length - max, norm.length + max) as unknown as AliasRow[];
    const fuzzy = rows.filter((r) => editDistance(norm, r.norm, max) <= max);
    for (const r of fuzzy) consider([r], 'fuzzy', -10 * editDistance(norm, r.norm, max));
  }

  const out: CityMatch[] = [];
  for (const [id, c] of candidates) {
    const p = placeById(id);
    if (!p) continue;
    if (countryFilter && !countryFilter.has(p.cc)) continue;
    const city = toCity(p);
    let score = MATCH_BASE[c.type] + c.quality + 12 * Math.log10(city.population + 10) + (FEATURE_BONUS[city.featureCode] ?? 0);
    if (admin1Hint && city.admin1 && normalizeName(city.admin1).includes(admin1Hint)) score += 25;
    const aliasIsLatin = !hasArabic(c.alias.alias);
    // Keep the user's own spelling only when it is an accepted English name ("Makkah") or a
    // preferred ASCII name ("Madinah"); variant spellings ("Istambul", "Jedda") show the standard name.
    const acceptedSpelling = c.alias.lang === 'en' || (c.alias.preferred === 1 && /^[A-Za-z' -]+$/.test(c.alias.alias));
    const userSpelling = c.type === 'exact' && aliasIsLatin && !arabicQuery && acceptedSpelling && !c.alias.historic && normalizeName(c.alias.alias) === norm;
    const displayEn = userSpelling ? (c.alias.alias === c.alias.alias.toLowerCase() ? titleCase(c.alias.alias) : c.alias.alias) : city.nameEn;
    const displayAr = c.type === 'exact' && arabicQuery ? namePart.trim() : city.nameAr;
    out.push({ ...city, score: Math.round(score * 10) / 10, matchType: c.type, matchedAlias: c.alias.alias, displayEn, displayAr });
  }
  out.sort((a, b) => b.score - a.score || b.population - a.population);
  if (admin1Hint) {
    // "Paris, Texas": a qualifier that is not a country restricts to matching first-level divisions.
    const inAdmin = out.filter((c) => (c.admin1 && normalizeName(c.admin1).includes(admin1Hint!)) || (c.admin1Ar && normalizeName(c.admin1Ar).includes(admin1Hint!)));
    if (inAdmin.length) return inAdmin.slice(0, limit);
  }
  return out.slice(0, limit);
}

/** Resolve a query to exactly one city or throw a structured error. */
export function resolveCity(query: string, opts: { strict?: boolean } = {}): CityMatch {
  const results = searchCities(query, 8);
  if (results.length === 0) throw new CityLookupError('CITY_NOT_FOUND', `No city matches "${query}" in the installed gazetteer.`);
  const [a, b] = results;
  if (b && b.id !== a.id) {
    const close = a.score - b.score < 5;
    const bothBig = a.population >= 100000 && b.population >= 100000;
    const far = geodesicDistanceKm([a.lon, a.lat], [b.lon, b.lat]) > 50;
    if ((opts.strict ?? true) && close && bothBig && far) {
      throw new CityLookupError('CITY_AMBIGUOUS', `"${query}" is ambiguous: ${results.slice(0, 4).map((r) => `${r.displayEn}, ${r.countryEn}`).join(' | ')}. Add the country, e.g. "${a.displayEn}, ${a.countryEn}".`, results.slice(0, 6));
    }
  }
  return a;
}

export function cityDatabaseInfo(): Record<string, string> {
  const d = open();
  const rows = d.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[];
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
