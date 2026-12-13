/**
 * City location audit: compares each GeoNames city point (what the videos pin)
 * with the OpenStreetMap place node of the same city in the installed vector
 * tiles (what the map's own city label marks). The two are independent
 * sources; a large gap means one of them is not at the city centre.
 *
 * npx tsx scripts/audit-places.ts [--min-pop 500000] [--warn-km 8] [--json out.json]
 *
 * Runs offline. Exit code 1 flags a discrepancy above the threshold that has not
 * been reviewed. A name and proximity match alone cannot establish the intended
 * city centre: reviewed fixes go in assets/place-corrections.json (marked
 * [corrected] below); ambiguous ones stay on GeoNames.
 * (@mapbox/vector-tile and pbf come with maplibre-gl; nothing extra is installed.)
 */
import { writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader as Pbf } from 'pbf';
import { geodesicDistanceKm, type LngLat } from '../packages/geo-engine/geodesy.ts';
import { CITY_DB } from '../packages/data-manager/paths.ts';
import { placeCorrections } from '../packages/geo-engine/city-search.ts';
import { installNetworkGuard, setOffline } from '../packages/data-manager/offline.ts';
import { startDataServer } from '../packages/render-engine/data-server.ts';

const { values } = parseArgs({
  options: {
    'min-pop': { type: 'string', default: '500000' },
    'warn-km': { type: 'string', default: '8' },
    zoom: { type: 'string', default: '7' },
    json: { type: 'string' },
  },
});
const minPop = Number(values['min-pop']);
const warnKm = Number(values['warn-km']);
const Z = Number(values.zoom);

setOffline(true);
installNetworkGuard();

const norm = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function tileOf([lon, lat]: LngLat, z: number): [number, number] {
  const n = 2 ** z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const r = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return [Math.min(n - 1, Math.max(0, x)), Math.min(n - 1, Math.max(0, y))];
}

interface OsmPlace { names: Set<string>; lngLat: LngLat; kind: string }
const tileCache = new Map<string, OsmPlace[]>();
const server = await startDataServer({ port: 0 });

async function placesInTile(z: number, x: number, y: number): Promise<OsmPlace[]> {
  const key = `${z}/${x}/${y}`;
  const hit = tileCache.get(key);
  if (hit) return hit;
  const out: OsmPlace[] = [];
  const res = await fetch(`${server.url}/tiles/osm/${key}`);
  if (res.ok) {
    let buf = Buffer.from(await res.arrayBuffer());
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
    const layer = new VectorTile(new Pbf(buf)).layers.places;
    for (let i = 0; layer && i < layer.length; i++) {
      const f = layer.feature(i);
      const kind = String(f.properties.kind ?? '');
      if (kind !== 'locality') continue;
      const g = f.toGeoJSON(x, y, z).geometry;
      if (g.type !== 'Point') continue;
      const names = new Set<string>();
      for (const [k, v] of Object.entries(f.properties)) if (k === 'name' || k.startsWith('name:') || k.startsWith('pgf:name')) names.add(norm(String(v)));
      out.push({ names, lngLat: g.coordinates as LngLat, kind });
    }
  }
  tileCache.set(key, out);
  return out;
}

interface Row { id: number; name: string; cc: string; population: number; geonames: LngLat; osm: LngLat | null; km: number | null }
const db = new DatabaseSync(CITY_DB, { readOnly: true });
const places = db
  .prepare('SELECT id, name_en, name, cc, population, lat, lon FROM places WHERE population >= ? ORDER BY population DESC')
  .all(minPop) as { id: number; name_en: string; name: string; cc: string; population: number; lat: number; lon: number }[];
const rows: Row[] = [];
for (const p of places) {
  const pt: LngLat = [p.lon, p.lat];
  const [tx, ty] = tileOf(pt, Z);
  const wanted = new Set([norm(p.name_en), norm(p.name)]);
  let best: { lngLat: LngLat; km: number } | null = null;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      for (const o of await placesInTile(Z, tx + dx, ty + dy)) {
        if (![...wanted].some((w) => o.names.has(w))) continue;
        const km = geodesicDistanceKm(pt, o.lngLat);
        if (km < 60 && (!best || km < best.km)) best = { lngLat: o.lngLat, km };
      }
    }
  rows.push({ id: p.id, name: p.name_en, cc: p.cc, population: p.population, geonames: pt, osm: best?.lngLat ?? null, km: best?.km ?? null });
}
db.close();
await server.close();

const matched = rows.filter((r) => r.km != null);
const far = matched.filter((r) => r.km! > warnKm).sort((a, b) => b.km! - a.km!);
const kms = matched.map((r) => r.km!).sort((a, b) => a - b);
const q = (f: number) => kms[Math.min(kms.length - 1, Math.floor(f * kms.length))];
console.log(`${rows.length} cities with population >= ${minPop}; ${matched.length} matched an OSM place node by name within 60 km.`);
if (kms.length) {
  console.log(`GeoNames to OSM: median ${q(0.5).toFixed(1)} km, 90th percentile ${q(0.9).toFixed(1)} km, max ${kms.at(-1)!.toFixed(1)} km.`);
}
console.log(`${far.length} further than ${warnKm} km:`);
for (const r of far) console.log(`  ${r.km!.toFixed(2).padStart(6)} km  ${r.name} (${r.cc}, ${r.id})  GeoNames ${r.geonames[1].toFixed(4)},${r.geonames[0].toFixed(4)}  OSM ${r.osm![1].toFixed(4)},${r.osm![0].toFixed(4)}${placeCorrections().has(r.id) ? '  [corrected]' : ''}`);
if (values.json) writeFileSync(values.json, JSON.stringify({ minPop, warnKm, zoom: Z, rows }, null, 2));
process.exitCode = far.some((r) => !placeCorrections().has(r.id)) ? 1 : 0;
