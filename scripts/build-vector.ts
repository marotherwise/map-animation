/**
 * Extract OpenStreetMap vector tile packs from a pinned Protomaps daily build
 * using the official go-pmtiles CLI (HTTP range requests; only needed bytes move).
 *
 * Usage: tsx scripts/build-vector.ts [packId...]   (default: all vector packs)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DATA_DIR, TOOLS_DIR, CACHE_DIR } from '../packages/data-manager/paths.ts';
import { PACKS, type PackDefinition } from '../packages/data-manager/packs.ts';
import { PROTOMAPS_BUILD_BASE } from '../packages/data-manager/sources.ts';
import { assertOnlineAllowed } from '../packages/data-manager/offline.ts';
import { formatBytes } from '../packages/data-manager/download.ts';
import { recordInstalledPack } from '../packages/data-manager/manifest.ts';

assertOnlineAllowed('extract vector tiles');
const exe = join(TOOLS_DIR, 'pmtiles.exe');
if (!existsSync(exe)) throw new Error('tools/pmtiles.exe missing; run setup.bat');

/** Find the newest daily build that still exists (builds rotate weekly). */
async function findBuild(): Promise<string> {
  const pinned = process.env.PROTOMAPS_BUILD;
  if (pinned) return pinned;
  const now = new Date();
  for (let back = 0; back < 45; back++) {
    const d = new Date(now.getTime() - back * 86400000);
    const tag = d.toISOString().slice(0, 10).replace(/-/g, '');
    const url = `${PROTOMAPS_BUILD_BASE}/${tag}.pmtiles`;
    const res = await fetch(url, { method: 'HEAD' }).catch(() => undefined);
    if (res?.ok) return tag;
  }
  throw new Error('No Protomaps build found in the last 45 days');
}

const wanted = process.argv.slice(2);
const packs = PACKS.filter((p) => p.kind === 'vector' && (wanted.length === 0 || wanted.includes(p.id)));
const build = await findBuild();
const url = `${PROTOMAPS_BUILD_BASE}/${build}.pmtiles`;
console.log(`Protomaps build ${build}`);

function extract(pack: PackDefinition) {
  const dest = join(DATA_DIR, pack.file);
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.part.pmtiles`;
  if (existsSync(tmp)) rmSync(tmp);
  const args = ['extract', url, tmp, `--maxzoom=${pack.maxzoom}`, '--download-threads=8'];
  if (pack.coverage !== 'world') {
    if (pack.coverage.length === 1) {
      args.push(`--bbox=${pack.coverage[0].bbox.join(',')}`);
    } else {
      const region = {
        type: 'MultiPolygon',
        coordinates: pack.coverage.map(({ bbox: [w, s, e, n] }) => [[[w, s], [e, s], [e, n], [w, n], [w, s]]]),
      };
      mkdirSync(CACHE_DIR, { recursive: true });
      const regionFile = join(CACHE_DIR, `${pack.id}-region.geojson`);
      writeFileSync(regionFile, JSON.stringify(region));
      args.push(`--region=${regionFile}`);
    }
  }
  console.log(`> pmtiles ${args.join(' ')}`);
  const r = spawnSync(exe, args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`pmtiles extract failed for ${pack.id}`);
  if (existsSync(dest)) rmSync(dest);
  renameSync(tmp, dest);
  return dest;
}

for (const pack of packs) {
  const dest = extract(pack);
  const bytes = statSync(dest).size;
  await recordInstalledPack(pack.id, dest, { build, source: url });
  console.log(`OK ${pack.id}: ${formatBytes(bytes)}`);
}
