/**
 * Prepare Natural Earth layers for local serving: keep only the attributes the
 * renderer uses and round coordinates to 1e-4° (~11 m), far below the 1:10m
 * source accuracy, so no geographic precision is lost. Also installs fonts.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAW_DIR, GLOBAL_DIR, FONTS_DIR } from '../packages/data-manager/paths.ts';
import { NATURAL_EARTH_LAYERS } from '../packages/data-manager/sources.ts';
import { formatBytes } from '../packages/data-manager/download.ts';

const KEEP: Record<string, string[]> = {
  ne_10m_admin_0_countries: ['ADM0_A3', 'ISO_A2_EH', 'ISO_A3_EH', 'NAME', 'NAME_EN', 'NAME_AR', 'NAME_TR', 'SOVEREIGNT', 'TYPE', 'CONTINENT', 'LABEL_X', 'LABEL_Y', 'MIN_LABEL', 'MAX_LABEL', 'LABELRANK', 'POP_EST'],
  ne_50m_admin_0_countries: ['ADM0_A3', 'ISO_A2_EH', 'NAME', 'NAME_EN', 'NAME_AR', 'LABEL_X', 'LABEL_Y', 'LABELRANK', 'MIN_LABEL'],
  ne_10m_admin_0_boundary_lines_land: ['FEATURECLA', 'MIN_ZOOM', 'ADM0_LEFT', 'ADM0_RIGHT'],
  ne_10m_admin_0_boundary_lines_disputed_areas: ['FEATURECLA', 'NAME', 'MIN_ZOOM'],
  ne_10m_admin_1_states_provinces_lines: ['ADM0_A3', 'MIN_ZOOM', 'FEATURECLA'],
  ne_10m_coastline: ['min_zoom', 'scalerank'],
  ne_10m_lakes: ['name', 'name_en', 'name_ar', 'scalerank', 'min_zoom'],
  ne_10m_rivers_lake_centerlines: ['name', 'name_en', 'name_ar', 'scalerank', 'min_zoom'],
  ne_10m_geography_marine_polys: ['name', 'name_en', 'name_ar', 'featurecla', 'scalerank', 'min_zoom', 'label', 'namealt'],
  ne_10m_populated_places: ['NAME', 'NAME_EN', 'NAME_AR', 'ADM0_A3', 'ISO_A2', 'POP_MAX', 'SCALERANK', 'LABELRANK', 'MIN_ZOOM', 'FEATURECLA', 'GEONAMEID', 'LATITUDE', 'LONGITUDE'],
};

function roundCoords(c: unknown, d: number): unknown {
  if (typeof c === 'number') return Math.round(c * d) / d;
  if (Array.isArray(c)) {
    const out = c.map((x) => roundCoords(x, d));
    // drop consecutive duplicate vertices created by rounding
    if (Array.isArray(out[0]) && typeof (out[0] as unknown[])[0] === 'number') {
      return out.filter((p, i) => i === 0 || i === out.length - 1 || (p as number[])[0] !== (out[i - 1] as number[])[0] || (p as number[])[1] !== (out[i - 1] as number[])[1]);
    }
    return out;
  }
  return c;
}

const outDir = join(GLOBAL_DIR, 'naturalearth');
mkdirSync(outDir, { recursive: true });
let total = 0;
for (const layer of NATURAL_EARTH_LAYERS) {
  const src = join(RAW_DIR, 'naturalearth', `${layer}.geojson`);
  const fc = JSON.parse(readFileSync(src, 'utf8'));
  const keep = KEEP[layer];
  const isPoint = fc.features[0]?.geometry?.type === 'Point';
  const features = fc.features
    .filter((f: any) => f.geometry)
    .map((f: any) => {
      const props: Record<string, unknown> = {};
      for (const k of keep) if (f.properties[k] !== undefined && f.properties[k] !== null) props[k] = f.properties[k];
      return { type: 'Feature', properties: props, geometry: { type: f.geometry.type, coordinates: roundCoords(f.geometry.coordinates, isPoint ? 1e5 : 1e4) } };
    });
  const dest = join(outDir, `${layer}.geojson`);
  writeFileSync(dest, JSON.stringify({ type: 'FeatureCollection', features }));
  total += statSync(dest).size;
  console.log(`${layer}: ${features.length} features, ${formatBytes(statSync(dest).size)}`);
}
console.log(`Natural Earth total ${formatBytes(total)}`);

mkdirSync(FONTS_DIR, { recursive: true });
const fontSrc = join(RAW_DIR, 'fonts');
if (existsSync(fontSrc)) for (const f of readdirSync(fontSrc)) copyFileSync(join(fontSrc, f), join(FONTS_DIR, f));
console.log('Fonts installed.');
