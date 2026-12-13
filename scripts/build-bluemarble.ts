/**
 * Build data/global/bluemarble.mbtiles (Web Mercator, 256 px JPEG tiles, z0-8)
 * from the eight NASA Blue Marble NG 21600x21600 source tiles (500 m/pixel).
 *
 * z8 (611 m/px at the equator) is the native-resolution level; nothing finer is
 * generated, so the renderer can never present upscaled imagery as real detail.
 */
import { join } from 'node:path';
import { existsSync, statSync, renameSync, rmSync } from 'node:fs';
import { MBTilesWriter } from '../packages/data-manager/mbtiles.ts';
import { tileEquirectSources, buildOverviews, type EquirectSource } from '../packages/data-manager/raster-tiler.ts';
import { RAW_DIR, GLOBAL_DIR } from '../packages/data-manager/paths.ts';
import { formatBytes } from '../packages/data-manager/download.ts';
import { recordInstalledPack } from '../packages/data-manager/manifest.ts';

const Z = 8;
const QUALITY = 88;
const final = join(GLOBAL_DIR, 'bluemarble.mbtiles');
const tmp = `${final}.building`;
const overviewsOnly = process.argv.includes('--overviews-only') && existsSync(tmp);
if (!overviewsOnly && existsSync(tmp)) rmSync(tmp);

const cols = ['A', 'B', 'C', 'D'];
const sources: EquirectSource[] = [];
for (const [ri, row] of ['1', '2'].entries()) {
  for (const [ci, col] of cols.entries()) {
    const file = join(RAW_DIR, 'bluemarble', `world.topo.bathy.200407.3x21600x21600.${col}${row}.jpg`);
    if (!existsSync(file)) throw new Error(`Missing source ${file}; run setup first.`);
    sources.push({ file, lon0: -180 + ci * 90, lat0: 90 - ri * 90, spanLon: 90, spanLat: 90 });
  }
}

const t0 = Date.now();
if (!overviewsOnly) {
const writer = new MBTilesWriter(tmp, true);
writer.setMetadata({
  name: 'NASA Blue Marble NG (topography + bathymetry, July 2004)',
  format: 'jpg',
  minzoom: 0,
  maxzoom: Z,
  bounds: [-180, -85.0511, 180, 85.0511],
  attribution: 'Imagery: NASA Blue Marble',
  description: 'Reprojected from 3x21600x21600 equirectangular tiles; native ~500 m/pixel',
  type: 'baselayer',
  native_resolution_m: 500,
  source_ids: 'bluemarble',
});
console.log(`Tiling z${Z} from ${sources.length} source images…`);
const n = await tileEquirectSources({ sources, out: writer, z: Z, format: 'jpg', quality: QUALITY, channels: 3 });
writer.close();
console.log(`z${Z} done: ${n} tiles. Building overviews…`);
}
await buildOverviews(tmp, Z, 'jpg', QUALITY, 3);
if (existsSync(final)) rmSync(final);
renameSync(tmp, final);
await recordInstalledPack('imagery-world', final, { source: 'NASA BMNG 2004-07 topo.bathy 3x21600x21600', maxzoom: Z });
console.log(`Wrote ${final} (${formatBytes(statSync(final).size)}) in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
