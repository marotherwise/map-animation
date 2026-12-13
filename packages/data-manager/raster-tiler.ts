/**
 * Equirectangular (plate carrée) raster -> Web Mercator XYZ pyramid in MBTiles.
 * Used for NASA Blue Marble imagery and the NASA cloud layer.
 * No upscaling beyond the native resolution: the pyramid stops at the zoom whose
 * pixel size first matches the source pixel size.
 */
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import sharp, { type Sharp, type OverlayOptions } from 'sharp';
import { MBTilesWriter, MBTilesReader } from './mbtiles.ts';

sharp.cache(false);

export interface EquirectSource {
  file: string;
  /** Western edge longitude and northern edge latitude of this source image. */
  lon0: number;
  lat0: number;
  spanLon: number;
  spanLat: number;
}

const WORKER_URL = new URL('../../scripts/workers/equirect-worker.mjs', import.meta.url);
const MERC_MAX_LAT = 85.0511287798066;

function tileYRange(z: number, latNorth: number, latSouth: number): [number, number] {
  const n = 2 ** z;
  const toY = (lat: number) => {
    const l = Math.max(-MERC_MAX_LAT, Math.min(MERC_MAX_LAT, lat));
    const r = (l * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  };
  return [Math.floor(toY(latNorth) + 1e-9), Math.ceil(toY(latSouth) - 1e-9) - 1];
}

export async function tileEquirectSources(opts: {
  sources: EquirectSource[];
  out: MBTilesWriter;
  z: number;
  format: 'jpg' | 'png' | 'webp';
  quality: number;
  /** Optional per-image preprocessing (e.g. derive alpha for clouds). */
  prepare?: (img: Sharp) => Sharp;
  channels: 3 | 4;
  log?: (s: string) => void;
}): Promise<number> {
  const { z, out, log = console.log } = opts;
  const threads = Math.max(1, Math.min(10, availableParallelism() - 2));
  let total = 0;
  for (const s of opts.sources) {
    const t0 = Date.now();
    let img = sharp(s.file, { limitInputPixels: false, unlimited: true });
    if (opts.prepare) img = opts.prepare(img);
    if (opts.channels === 3) img = img.removeAlpha();
    else img = img.ensureAlpha();
    const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
    const sab = new SharedArrayBuffer(data.length);
    new Uint8Array(sab).set(data);
    log(`  decoded ${s.file.split(/[\\/]/).pop()} ${info.width}x${info.height}x${info.channels} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    const n = 2 ** z;
    const xa = Math.floor(((s.lon0 + 180) / 360) * n + 1e-9);
    const xb = Math.ceil(((s.lon0 + s.spanLon + 180) / 360) * n - 1e-9) - 1;
    const [ya, yb] = tileYRange(z, s.lat0, s.lat0 - s.spanLat);
    const tiles: [number, number][] = [];
    for (let y = Math.max(0, ya); y <= Math.min(n - 1, yb); y++) for (let x = xa; x <= xb; x++) tiles.push([x, y]);

    const workers = Array.from(
      { length: threads },
      () =>
        new Worker(WORKER_URL, {
          workerData: { sab, width: info.width, height: info.height, channels: info.channels, lon0: s.lon0, lat0: s.lat0, spanLon: s.spanLon, spanLat: s.spanLat, z, quality: opts.quality, format: opts.format },
        }),
    );
    let cursor = 0;
    let done = 0;
    const batch = 16;
    await Promise.all(
      workers.map(
        (w) =>
          new Promise<void>((resolve, reject) => {
            const sendNext = () => {
              if (cursor >= tiles.length) {
                w.postMessage({ type: 'exit' });
                resolve();
                return;
              }
              const chunk = tiles.slice(cursor, cursor + batch);
              cursor += batch;
              w.postMessage({ type: 'tiles', id: cursor, tiles: chunk });
            };
            w.on('message', (m: { results: { x: number; y: number; data: Uint8Array }[] }) => {
              for (const r of m.results) out.put(z, r.x, r.y, r.data);
              done += m.results.length;
              if (done % 2048 < batch) log(`    z${z}: ${done}/${tiles.length}`);
              sendNext();
            });
            w.on('error', reject);
            sendNext();
          }),
      ),
    );
    total += tiles.length;
    log(`  ${tiles.length} tiles at z${z} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
  return total;
}

/** Build zooms maxZoom-1 .. 0 by 2x2 downsampling (Lanczos) of the level below. */
export async function buildOverviews(path: string, maxZoom: number, format: 'jpg' | 'png' | 'webp', quality: number, channels: 3 | 4, log = console.log): Promise<void> {
  for (let z = maxZoom - 1; z >= 0; z--) {
    const reader = new MBTilesReader(path);
    const writer = new MBTilesWriter(path);
    const n = 2 ** z;
    const t0 = Date.now();
    const coords: [number, number][] = [];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) coords.push([x, y]);
    const bg = channels === 4 ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 0, g: 0, b: 0 };
    let made = 0;
    for (let i = 0; i < coords.length; i += 48) {
      const chunk = coords.slice(i, i + 48);
      const outs = await Promise.all(
        chunk.map(async ([x, y]) => {
          const parts: OverlayOptions[] = [];
          for (let dy = 0; dy < 2; dy++)
            for (let dx = 0; dx < 2; dx++) {
              const t = reader.getTile(z + 1, 2 * x + dx, 2 * y + dy);
              if (t) parts.push({ input: Buffer.from(t), left: dx * 256, top: dy * 256 });
            }
          if (parts.length === 0) return null;
          // composite() always yields RGBA: read the real channel count back, never assume it
          const { data: mosaic, info } = await sharp({ create: { width: 512, height: 512, channels, background: bg } }).composite(parts).raw().toBuffer({ resolveWithObject: true });
          let img = sharp(mosaic, { raw: { width: info.width, height: info.height, channels: info.channels } }).resize(256, 256, { kernel: 'lanczos3' });
          if (channels === 3 && info.channels === 4) img = img.removeAlpha();
          if (format === 'png') img = img.png({ compressionLevel: 9 });
          else if (format === 'webp') img = img.webp({ quality, alphaQuality: 90 });
          else img = img.jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' });
          return { x, y, data: await img.toBuffer() };
        }),
      );
      for (const o of outs) if (o) {
        writer.put(z, o.x, o.y, o.data);
        made++;
      }
    }
    reader.close();
    writer.close();
    log(`  z${z}: ${made} tiles in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}
