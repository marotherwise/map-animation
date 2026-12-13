/**
 * Build data/cities/cities.sqlite from GeoNames (cities1000, alternate names,
 * admin1 codes, country info) and Natural Earth country names (Arabic).
 */
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RAW_DIR, CITY_DB, CITIES_DIR } from '../packages/data-manager/paths.ts';
import { normalizeName, consonantSkeleton, hasArabic, articleVariants } from '../packages/geo-engine/text.ts';
import { formatBytes } from '../packages/data-manager/download.ts';
import { recordInstalledPack } from '../packages/data-manager/manifest.ts';

const G = join(RAW_DIR, 'geonames');
function unzip(zip: string, member: string) {
  const out = join(G, member);
  if (existsSync(out) && statSync(out).mtimeMs >= statSync(join(G, zip)).mtimeMs) return out;
  const r = spawnSync('tar', ['-xf', zip, member], { cwd: G, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`failed to extract ${member} from ${zip}`);
  return out;
}

const t0 = Date.now();
const citiesTxt = unzip('cities1000.zip', 'cities1000.txt');
const altTxt = unzip('alternateNamesV2.zip', 'alternateNamesV2.txt');

// ---- countries ----
interface Country { cc: string; iso3: string; nameEn: string; nameAr?: string; capital: string; continent: string; geonameid: number; population: number; }
const countries = new Map<string, Country>();
const countryByGeonameId = new Map<number, string>();
for (const line of readFileSync(join(G, 'countryInfo.txt'), 'utf8').split('\n')) {
  if (!line || line.startsWith('#')) continue;
  const f = line.split('\t');
  const c: Country = { cc: f[0], iso3: f[1], nameEn: f[4], capital: f[5], population: Number(f[7]) || 0, continent: f[8], geonameid: Number(f[16]) };
  countries.set(c.cc, c);
  if (c.geonameid) countryByGeonameId.set(c.geonameid, c.cc);
}
// Natural Earth Arabic country names (authoritative cartographic names)
const ne = JSON.parse(readFileSync(join(RAW_DIR, 'naturalearth', 'ne_10m_admin_0_countries.geojson'), 'utf8'));
for (const feat of ne.features) {
  const p = feat.properties;
  const cc = p.ISO_A2_EH && p.ISO_A2_EH !== '-99' ? p.ISO_A2_EH : p.ISO_A2;
  const c = countries.get(cc);
  if (c && p.NAME_AR) c.nameAr = p.NAME_AR;
}

// ---- admin1 ----
const admin1 = new Map<string, { name: string; geonameid: number; nameAr?: string }>();
const admin1ByGeonameId = new Map<number, string>();
for (const line of readFileSync(join(G, 'admin1CodesASCII.txt'), 'utf8').split('\n')) {
  if (!line) continue;
  const f = line.split('\t');
  admin1.set(f[0], { name: f[1], geonameid: Number(f[3]) });
  admin1ByGeonameId.set(Number(f[3]), f[0]);
}

// ---- places ----
interface Place {
  id: number; name: string; ascii: string; lat: number; lon: number; fclass: string; fcode: string; cc: string; admin1: string;
  population: number; elevation: number | null; timezone: string; modified: string;
  aliases: Map<string, { alias: string; lang: string; preferred: number; short: number; historic: number; colloquial: number }>;
  enPref?: string; enShort?: string; arPref?: string; arShort?: string; arAny?: string;
}
const places = new Map<number, Place>();
const keepScript = (s: string) => hasArabic(s) || /^[\p{Script=Latin}\p{N}\s\-'’.,()]+$/u.test(s);
function addAlias(p: Place, alias: string, lang: string, preferred = 0, short = 0, historic = 0, colloquial = 0) {
  const a = alias.trim();
  if (!a || a.length > 80) return;
  const norm = normalizeName(a);
  if (!norm) return;
  const prev = p.aliases.get(norm);
  if (prev) {
    if (preferred && !prev.preferred) prev.preferred = 1;
    if (lang && !prev.lang) prev.lang = lang;
    return;
  }
  p.aliases.set(norm, { alias: a, lang, preferred, short, historic, colloquial });
}
const rl = createInterface({ input: createReadStream(citiesTxt, 'utf8'), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line) continue;
  const f = line.split('\t');
  const p: Place = {
    id: Number(f[0]), name: f[1], ascii: f[2], lat: Number(f[4]), lon: Number(f[5]), fclass: f[6], fcode: f[7], cc: f[8], admin1: f[10],
    population: Number(f[14]) || 0, elevation: f[15] ? Number(f[15]) : f[16] ? Number(f[16]) : null, timezone: f[17], modified: f[18], aliases: new Map(),
  };
  if (!(Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180)) throw new Error(`bad coordinates for ${p.id}`);
  addAlias(p, p.name, '', 1);
  addAlias(p, p.ascii, '');
  for (const a of f[3] ? f[3].split(',') : []) if (keepScript(a)) addAlias(p, a, '');
  places.set(p.id, p);
}
console.log(`places: ${places.size}`);

// ---- alternate names ----
const LANGS = new Set(['ar', 'arz', 'en', 'tr', 'fr', 'de', 'es', 'it', 'ur', 'fa', 'ms', 'id', 'abbr', '']);
const countryAr = new Map<string, string>();
const admin1Ar = new Map<string, string>();
const rl2 = createInterface({ input: createReadStream(altTxt, 'utf8'), crlfDelay: Infinity });
let altRows = 0;
for await (const line of rl2) {
  const f = line.split('\t');
  const gid = Number(f[1]);
  const lang = f[2];
  if (!LANGS.has(lang)) continue;
  const name = f[3];
  const preferred = f[4] === '1' ? 1 : 0;
  const short = f[5] === '1' ? 1 : 0;
  const colloquial = f[6] === '1' ? 1 : 0;
  const historic = f[7] === '1' ? 1 : 0;
  const p = places.get(gid);
  if (p) {
    if (lang === '' && !keepScript(name)) continue;
    addAlias(p, name, lang, preferred, short, historic, colloquial);
    altRows++;
    if (!historic && !colloquial) {
      if (lang === 'en') {
        if (preferred && !p.enPref) p.enPref = name;
        if (short && !p.enShort) p.enShort = name;
      } else if (lang === 'ar') {
        if (preferred && !p.arPref) p.arPref = name;
        if (short && !p.arShort) p.arShort = name;
        if (!p.arAny) p.arAny = name;
      }
    }
    continue;
  }
  if (lang === 'ar' && !historic && !colloquial) {
    const cc = countryByGeonameId.get(gid);
    if (cc && (preferred || !countryAr.has(cc))) countryAr.set(cc, name);
    const a1 = admin1ByGeonameId.get(gid);
    if (a1 && (preferred || !admin1Ar.has(a1))) admin1Ar.set(a1, name);
  }
}
console.log(`alternate names attached: ${altRows}`);

// ---- write sqlite ----
mkdirSync(CITIES_DIR, { recursive: true });
const tmp = `${CITY_DB}.building`;
if (existsSync(tmp)) rmSync(tmp);
const db = new DatabaseSync(tmp);
db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE countries (cc TEXT PRIMARY KEY, iso3 TEXT, name_en TEXT, name_ar TEXT, capital TEXT, continent TEXT, population INTEGER);
CREATE TABLE country_aliases (cc TEXT, norm TEXT);
CREATE TABLE places (id INTEGER PRIMARY KEY, name TEXT, ascii TEXT, name_en TEXT, name_ar TEXT, lat REAL, lon REAL, fclass TEXT, fcode TEXT,
  cc TEXT, admin1 TEXT, admin1_name TEXT, admin1_ar TEXT, population INTEGER, elevation INTEGER, timezone TEXT, modified TEXT);
CREATE TABLE aliases (place_id INTEGER, alias TEXT, norm TEXT, skel TEXT, first TEXT, len INTEGER, lang TEXT, preferred INTEGER, short INTEGER, historic INTEGER, colloquial INTEGER);`);
db.exec('BEGIN');
const insC = db.prepare('INSERT INTO countries VALUES (?,?,?,?,?,?,?)');
const insCA = db.prepare('INSERT INTO country_aliases VALUES (?,?)');
for (const c of countries.values()) {
  const ar = c.nameAr ?? countryAr.get(c.cc) ?? null;
  insC.run(c.cc, c.iso3, c.nameEn, ar, c.capital, c.continent, c.population);
  const names = new Set([c.cc.toLowerCase(), c.iso3.toLowerCase(), normalizeName(c.nameEn)]);
  if (ar) names.add(normalizeName(ar));
  if (c.cc === 'TR') ['turkiye', 'turkey', 'تركيا'].forEach((n) => names.add(normalizeName(n)));
  if (c.cc === 'SA') ['ksa', 'saudi', 'السعودية', 'المملكة العربية السعودية'].forEach((n) => names.add(normalizeName(n)));
  if (c.cc === 'AE') ['uae', 'emirates', 'الإمارات'].forEach((n) => names.add(normalizeName(n)));
  if (c.cc === 'US') ['usa', 'united states', 'america', 'امريكا', 'الولايات المتحدة'].forEach((n) => names.add(normalizeName(n)));
  if (c.cc === 'GB') ['uk', 'britain', 'england', 'بريطانيا'].forEach((n) => names.add(normalizeName(n)));
  for (const n of names) for (const v of articleVariants(n)) insCA.run(c.cc, v);
}
const insP = db.prepare('INSERT INTO places VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
const insA = db.prepare('INSERT INTO aliases VALUES (?,?,?,?,?,?,?,?,?,?,?)');
let aliasCount = 0;
for (const p of places.values()) {
  const a1key = `${p.cc}.${p.admin1}`;
  const a1 = admin1.get(a1key);
  const nameEn = p.enPref ?? p.enShort ?? p.name;
  const nameAr = p.arPref ?? p.arShort ?? p.arAny ?? null;
  insP.run(p.id, p.name, p.ascii, nameEn, nameAr, p.lat, p.lon, p.fclass, p.fcode, p.cc, p.admin1, a1?.name ?? null, admin1Ar.get(a1key) ?? null, p.population, p.elevation, p.timezone, p.modified);
  const seen = new Set<string>();
  for (const [norm, a] of p.aliases) {
    for (const v of articleVariants(norm)) {
      if (seen.has(v)) continue;
      seen.add(v);
      insA.run(p.id, a.alias, v, consonantSkeleton(v), v.slice(0, 1), v.length, a.lang, a.preferred, a.short, a.historic, a.colloquial);
      aliasCount++;
    }
  }
}
db.exec('COMMIT');
db.exec(`CREATE INDEX aliases_norm ON aliases(norm); CREATE INDEX aliases_skel ON aliases(skel); CREATE INDEX aliases_first_len ON aliases(first, len);
CREATE INDEX aliases_place ON aliases(place_id); CREATE INDEX country_aliases_norm ON country_aliases(norm); CREATE INDEX places_cc ON places(cc);`);
const meta = db.prepare('INSERT INTO meta VALUES (?,?)');
meta.run('built_at', new Date().toISOString());
meta.run('source', 'GeoNames cities1000 + alternateNamesV2 (CC BY 4.0); Natural Earth v5.1.2 country names (public domain)');
meta.run('geonames_snapshot', statSync(citiesTxt).mtime.toISOString());
meta.run('places', String(places.size));
meta.run('aliases', String(aliasCount));
db.exec('VACUUM; ANALYZE;');
db.close();
if (existsSync(CITY_DB)) rmSync(CITY_DB);
renameSync(tmp, CITY_DB);
await recordInstalledPack('core', CITY_DB, { places: places.size, aliases: aliasCount, geonamesSnapshot: statSync(citiesTxt).mtime.toISOString() });
console.log(`Wrote ${CITY_DB} (${formatBytes(statSync(CITY_DB).size)}): ${places.size} places, ${aliasCount} aliases in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
