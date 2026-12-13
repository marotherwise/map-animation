/**
 * Install offline data packs (run by setup.bat and `map-animation data install`).
 *
 *   tsx scripts/setup-data.ts                 every default pack that is missing
 *   tsx scripts/setup-data.ts vector-world    named packs (rebuilt even if present with --force)
 *   tsx scripts/setup-data.ts --list          show packs and exit
 *
 * Every step is resumable: downloads continue where they stopped, finished
 * packs are skipped, and nothing is recorded as installed until its file is
 * complete and hashed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PACKS, packById, type PackDefinition } from '../packages/data-manager/packs.ts';
import { isPackInstalled, recordInstalledPack } from '../packages/data-manager/manifest.ts';
import { CITY_DB, GLOBAL_DIR, ROOT, TOOLS_DIR } from '../packages/data-manager/paths.ts';
import { assertOnlineAllowed } from '../packages/data-manager/offline.ts';

const args = process.argv.slice(2);
const force = args.includes('--force');
const names = args.filter((a) => !a.startsWith('--'));

if (args.includes('--list')) {
  for (const p of PACKS) console.log(`${isPackInstalled(p.id) ? 'installed' : 'missing  '}  ${p.id.padEnd(26)} ${p.required ? 'required' : 'optional'}  ${p.title}`);
  process.exit(0);
}

const unknown = names.filter((n) => !packById(n));
if (unknown.length) {
  console.error(`Unknown pack(s): ${unknown.join(', ')}. Known: ${PACKS.map((p) => p.id).join(', ')}`);
  process.exit(2);
}
const wanted: PackDefinition[] = names.length ? names.map((n) => packById(n)!) : PACKS.filter((p) => p.defaultInstall || p.required);
const todo = wanted.filter((p) => force || !isPackInstalled(p.id));
if (todo.length === 0) {
  console.log('All requested data packs are already installed.');
  process.exit(0);
}
assertOnlineAllowed('download data packs');

const tsx = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
function step(title: string, script: string, ...scriptArgs: string[]) {
  console.log(`\n=== ${title} ===`);
  const r = spawnSync(process.execPath, [tsx, join(ROOT, 'scripts', script), ...scriptArgs], { stdio: 'inherit', cwd: ROOT });
  if (r.status !== 0) {
    console.error(`\nStep failed: ${title}. Fix the problem above and run setup again; finished work is kept.`);
    process.exit(r.status ?? 1);
  }
}

console.log(`Installing ${todo.length} pack(s): ${todo.map((p) => p.id).join(', ')}`);
for (const pack of todo) {
  if (pack.id === 'core') {
    step('Download Natural Earth, GeoNames and fonts', 'fetch-raw.ts', 'naturalearth', 'geonames', 'fonts');
    step('Prepare Natural Earth layers and fonts', 'build-naturalearth.ts');
    step('Build the city gazetteer (Arabic + English)', 'build-cities.ts');
    const ne = join(GLOBAL_DIR, 'naturalearth');
    const files = [CITY_DB, ...readdirSync(ne).filter((f) => f.endsWith('.geojson')).map((f) => join(ne, f))];
    await recordInstalledPack('core', files, { note: 'GeoNames gazetteer + Natural Earth layers' });
  } else if (pack.id === 'imagery-world') {
    step('Download NASA Blue Marble (8 tiles, ~2.4 GB)', 'fetch-raw.ts', 'bluemarble');
    step('Tile Blue Marble into Web Mercator z0-8', 'build-bluemarble.ts');
  } else if (pack.kind === 'vector') {
    if (!existsSync(join(TOOLS_DIR, 'pmtiles.exe'))) {
      step('Download the go-pmtiles tool', 'fetch-raw.ts', 'pmtiles-cli');
      const zip = readdirSync(TOOLS_DIR).find((f) => /^go-pmtiles.*\.zip$/.test(f));
      if (!zip) throw new Error('go-pmtiles download missing');
      const r = spawnSync('tar', ['-xf', zip, 'pmtiles.exe'], { cwd: TOOLS_DIR, stdio: 'inherit' });
      if (r.status !== 0) throw new Error('could not unpack pmtiles.exe');
    }
    step(`Extract ${pack.title}`, 'build-vector.ts', pack.id);
  } else {
    console.warn(`No installer for ${pack.id}; skipped.`);
  }
}
console.log('\nData setup complete.');
