// Reprojects an equirectangular source raster (shared memory, RGB) into Web Mercator XYZ tiles.
// Each output pixel is the average of a 2x2 grid of bilinear samples (anti-aliased resampling).
import { parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';

const { sab, width: W, height: H, channels: C, lon0, lat0, spanLon, spanLat, z, quality, format } = workerData;
const src = new Uint8Array(sab);
const TS = 256;
const WS = TS * 2 ** z;
const SUB = [0.25, 0.75];

function sampleInto(out, o, sx, sy) {
  let x0 = Math.floor(sx);
  let y0 = Math.floor(sy);
  const fx = sx - x0;
  const fy = sy - y0;
  let x1 = x0 + 1;
  let y1 = y0 + 1;
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > W - 1) x1 = W - 1;
  if (y1 > H - 1) y1 = H - 1;
  if (x0 > W - 1) x0 = W - 1;
  if (y0 > H - 1) y0 = H - 1;
  const i00 = (y0 * W + x0) * C;
  const i10 = (y0 * W + x1) * C;
  const i01 = (y1 * W + x0) * C;
  const i11 = (y1 * W + x1) * C;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  for (let c = 0; c < C; c++) {
    out[o + c] += src[i00 + c] * w00 + src[i10 + c] * w10 + src[i01 + c] * w01 + src[i11 + c] * w11;
  }
}

async function renderTile(x, y) {
  const acc = new Float32Array(TS * TS * C);
  const rowsY = new Float64Array(TS * 2);
  for (let py = 0; py < TS; py++) {
    for (let s = 0; s < 2; s++) {
      const Y = y * TS + py + SUB[s];
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * Y) / WS))) * 180) / Math.PI;
      rowsY[py * 2 + s] = ((lat0 - lat) / spanLat) * H - 0.5;
    }
  }
  const colsX = new Float64Array(TS * 2);
  for (let px = 0; px < TS; px++) {
    for (let s = 0; s < 2; s++) {
      const X = x * TS + px + SUB[s];
      const lon = (X / WS) * 360 - 180;
      colsX[px * 2 + s] = ((lon - lon0) / spanLon) * W - 0.5;
    }
  }
  for (let py = 0; py < TS; py++) {
    for (let px = 0; px < TS; px++) {
      const o = (py * TS + px) * C;
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) sampleInto(acc, o, colsX[px * 2 + sx], rowsY[py * 2 + sy]);
      }
    }
  }
  const out = Buffer.allocUnsafe(TS * TS * C);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(255, Math.max(0, Math.round(acc[i] / 4)));
  const img = sharp(out, { raw: { width: TS, height: TS, channels: C } });
  if (format === 'png') return img.png({ compressionLevel: 9 }).toBuffer();
  if (format === 'webp') return img.webp({ quality, alphaQuality: 90, effort: 4 }).toBuffer();
  return img.jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
}

parentPort.on('message', async (msg) => {
  if (msg.type === 'exit') {
    process.exit(0);
  }
  const results = [];
  for (const [x, y] of msg.tiles) {
    const data = await renderTile(x, y);
    results.push({ x, y, data });
  }
  parentPort.postMessage({ type: 'done', id: msg.id, results });
});
