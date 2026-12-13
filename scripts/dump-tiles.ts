/** Dev helper: dump raster tiles from the MBTiles pack to PNG/JPG for inspection. */
import { MBTilesReader } from '../packages/data-manager/mbtiles.ts';
import { writeFileSync, mkdirSync } from 'node:fs';
const r = new MBTilesReader('data/global/bluemarble.mbtiles');
console.log(JSON.stringify(r.metadata));
mkdirSync('output/test/tiles', { recursive: true });
for (const [z, x, y] of [[0, 0, 0], [2, 2, 1], [3, 4, 3], [5, 19, 13], [7, 77, 54], [8, 155, 110]]) {
  const t = r.getTile(z, x, y);
  console.log(z, x, y, t ? t.length : 'none');
  if (t) writeFileSync(`output/test/tiles/${z}-${x}-${y}.jpg`, t);
}
r.close();
