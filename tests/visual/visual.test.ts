/**
 * Visual regression tests (GPU): renders key frames of real routes in every theme
 * and checks them against small golden thumbnails, plus sanity checks that need
 * no golden (frame size, not blank, labels really drawn, city detail present).
 *
 *   npm run test:visual                 compare with tests/visual/golden
 *   UPDATE_GOLDEN=1 npm run test:visual refresh the goldens after an intended change
 *
 * Full-size frames are written to output/visual/ for inspection.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planAnimation } from '../../packages/animation-engine/planner.ts';
import { renderPlan } from '../../packages/render-engine/render.ts';
import { startDataServer } from '../../packages/render-engine/data-server.ts';
import type { AnimationRequest } from '../../packages/animation-engine/types.ts';

const OUT = join(process.cwd(), 'output', 'visual');
const GOLDEN = join(process.cwd(), 'tests', 'visual', 'golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';
const THUMB = { width: 108, height: 192 };
/** Mean absolute RGB difference (0-255) allowed against the golden thumbnail. */
const TOLERANCE = 9;

let server: Awaited<ReturnType<typeof startDataServer>>;

beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(GOLDEN, { recursive: true });
  server = await startDataServer({ port: 0 });
});
afterAll(async () => {
  await server?.close();
});

async function still(name: string, req: AnimationRequest, frame: number): Promise<string> {
  const plan = await planAnimation(req);
  const output = join(OUT, `${name}.png`);
  const r = await renderPlan({ plan, format: 'still', stillFrame: frame, output, dataServer: server, sidecar: false });
  expect(r.missingTiles).toBe(0);
  return output;
}

async function rgb(path: string, size = THUMB) {
  const { data, info } = await sharp(path).removeAlpha().resize(size.width, size.height, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  return { data, info };
}

async function compareGolden(name: string, path: string): Promise<number | null> {
  const golden = join(GOLDEN, `${name}.png`);
  if (UPDATE || !existsSync(golden)) {
    await sharp(path).removeAlpha().resize(THUMB.width, THUMB.height, { fit: 'fill' }).png().toFile(golden);
    return null;
  }
  const a = await rgb(path);
  const b = await rgb(golden);
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) sum += Math.abs(a.data[i] - b.data[i]);
  return sum / a.data.length;
}

async function stats(path: string) {
  const img = sharp(path);
  const meta = await img.metadata();
  const s = await img.removeAlpha().stats();
  const lum = s.channels.map((c) => c.stdev);
  return { width: meta.width, height: meta.height, stdev: (lum[0] + lum[1] + lum[2]) / 3, mean: s.channels.map((c) => c.mean) };
}

const JI = { from: 'Jeddah', to: 'Istanbul', duration: 6, fps: 60, aspectRatio: '9:16' } as const;

describe.each(['realistic', 'maps', 'vox'] as const)('%s theme, Jeddah → Istanbul', (theme) => {
  it.each([0, 180, 359])('frame %i matches its golden and is a real map', async (frame) => {
    const name = `jeddah-istanbul-${theme}-f${frame}`;
    const p = await still(name, { ...JI, theme }, frame);
    const s = await stats(p);
    expect(s.width).toBe(1080);
    expect(s.height).toBe(1920);
    expect(s.stdev).toBeGreaterThan(12); // not blank / not a flat fill
    const diff = await compareGolden(name, p);
    if (diff !== null) expect(diff).toBeLessThan(TOLERANCE);
  });
});

describe('labels and detail', () => {
  it('draws the Arabic destination label (labels on vs off differ around the city)', async () => {
    const on = await still('label-on', { ...JI, theme: 'maps', labels: 'all' }, 359);
    const off = await still('label-off', { ...JI, theme: 'maps', labels: 'none' }, 359);
    const a = await rgb(on, { width: 540, height: 960 });
    const b = await rgb(off, { width: 540, height: 960 });
    let changed = 0;
    for (let i = 0; i < a.data.length; i += 3) {
      const d = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
      if (d > 90) changed++;
    }
    expect(changed).toBeGreaterThan(400); // label box + text pixels
    expect(changed).toBeLessThan(540 * 960 * 0.2); // ...and only there
  });

  it('shows city-level detail at the London → Paris arrival (metro pack)', async () => {
    const name = 'london-paris-maps-f359';
    const p = await still(name, { from: 'London', to: 'Paris', theme: 'maps' }, 359);
    // fine detail = high local contrast: compare edges of the frame against a blurred copy
    const { data } = await sharp(p).greyscale().resize(540, 960).raw().toBuffer({ resolveWithObject: true });
    const blurred = await sharp(p).greyscale().resize(540, 960).blur(3).raw().toBuffer();
    let hf = 0;
    for (let i = 0; i < data.length; i++) hf += Math.abs(data[i] - blurred[i]);
    expect(hf / data.length).toBeGreaterThan(1.2);
    const diff = await compareGolden(name, p);
    if (diff !== null) expect(diff).toBeLessThan(TOLERANCE);
  });
});
