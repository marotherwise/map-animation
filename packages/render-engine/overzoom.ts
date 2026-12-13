/**
 * Server-side vector tile overzoom.
 *
 * Packs have different max zooms (world z6, Middle East z12, city boxes z15).
 * MapLibre asks for tiles at the camera's zoom, so a request can be deeper
 * than the best pack covering that place. Instead of answering with an empty
 * tile (a blank map), we cut the requested child out of the deepest available
 * parent: decode -> clip/rescale with geojson-vt -> re-encode as MVT.
 * Same data, honest detail level, no gaps.
 */
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { geoJSONToTile, type GeoJSONVTTile } from '@maplibre/geojson-vt';
import { fromGeojsonVt } from '@maplibre/vt-pbf';

class Lru<V> {
  private m = new Map<string, V>();
  constructor(private max: number) {}
  get(k: string): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) {
      this.m.delete(k);
      this.m.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): void {
    this.m.delete(k);
    this.m.set(k, v);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
}

type Layers = Record<string, GeoJSON.Feature[]>;
const parentCache = new Lru<Layers>(48);
const childCache = new Lru<Uint8Array>(1500);

function decodeParent(key: string, data: Uint8Array, z: number, x: number, y: number): Layers {
  const hit = parentCache.get(key);
  if (hit) return hit;
  const vt = new VectorTile(new PbfReader(data));
  const layers: Layers = {};
  for (const name of Object.keys(vt.layers)) {
    const l = vt.layers[name];
    const feats: GeoJSON.Feature[] = [];
    for (let i = 0; i < l.length; i++) feats.push(l.feature(i).toGeoJSON(x, y, z) as GeoJSON.Feature);
    layers[name] = feats;
  }
  parentCache.set(key, layers);
  return layers;
}

/** Cut tile (z, x, y) out of its ancestor (pz, px, py). */
export function overzoomTile(packId: string, parent: Uint8Array, pz: number, px: number, py: number, z: number, x: number, y: number): Uint8Array {
  const key = `${packId}/${z}/${x}/${y}`;
  const hit = childCache.get(key);
  if (hit) return hit;
  const layers = decodeParent(`${packId}/${pz}/${px}/${py}`, parent, pz, px, py);
  const out: Record<string, GeoJSONVTTile> = {};
  for (const [name, features] of Object.entries(layers)) {
    if (!features.length) continue;
    const t = geoJSONToTile({ type: 'FeatureCollection', features }, z, x, y, { extent: 4096, buffer: 80, tolerance: 1 } as never);
    if (t && t.features.length) out[name] = t;
  }
  const pbf = fromGeojsonVt(out, { version: 2, extent: 4096 });
  childCache.set(key, pbf);
  return pbf;
}
