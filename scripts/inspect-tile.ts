/** Dev helper: print layers, properties and kind values of one vector tile. Usage: tsx scripts/inspect-tile.ts <pmtiles> z x y */
import { PMTiles, type Source, type RangeResponse } from 'pmtiles';
import { openSync, readSync } from 'node:fs';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
const Pbf = PbfReader;

class FS implements Source {
  fd: number;
  constructor(private p: string) { this.fd = openSync(p, 'r'); }
  getKey() { return this.p; }
  async getBytes(o: number, l: number): Promise<RangeResponse> {
    const b = Buffer.alloc(l);
    const n = readSync(this.fd, b, 0, l, o);
    return { data: b.buffer.slice(b.byteOffset, b.byteOffset + n) as ArrayBuffer };
  }
}
const [file, z, x, y] = process.argv.slice(2);
const pm = new PMTiles(new FS(file));
console.log(JSON.stringify(await pm.getMetadata()).slice(0, 600));
const t = await pm.getZxy(+z, +x, +y);
if (!t) { console.log('no tile'); process.exit(0); }
const vt = new VectorTile(new Pbf(new Uint8Array(t.data)));
for (const name of Object.keys(vt.layers)) {
  const l = vt.layers[name];
  const keys = new Map<string, Set<string>>();
  for (let i = 0; i < l.length; i++) {
    const f = l.feature(i);
    for (const [k, v] of Object.entries(f.properties)) {
      if (k.startsWith('name') && k !== 'name' && k !== 'name:ar' && k !== 'name:en') continue;
      if (!keys.has(k)) keys.set(k, new Set());
      const s = keys.get(k)!;
      if (s.size < 14) s.add(String(v).slice(0, 24));
    }
  }
  console.log(`\n## ${name} (${l.length})`);
  for (const [k, s] of keys) console.log(`  ${k}: ${[...s].join(' | ')}`);
}
