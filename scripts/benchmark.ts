/**
 * Benchmark: planning speed for every mandatory route and theme, and render
 * speed for representative video configurations on this machine.
 *
 *   npm run bench                (about 4-6 minutes on an RTX 3060)
 *   npm run bench -- --quick     planning + one render per theme
 *
 * Writes output/benchmark/benchmark.json and benchmark.md.
 */
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { planAnimation } from '../packages/animation-engine/planner.ts';
import { renderPlan } from '../packages/render-engine/render.ts';
import { startDataServer } from '../packages/render-engine/data-server.ts';
import { findFfmpeg } from '../packages/render-engine/ffmpeg.ts';
import { setOffline, installNetworkGuard } from '../packages/data-manager/offline.ts';
import type { AnimationRequest } from '../packages/animation-engine/types.ts';

const { values } = parseArgs({ options: { quick: { type: 'boolean', default: false }, keep: { type: 'boolean', default: false } } });
setOffline(true);
installNetworkGuard();

const OUT = join(process.cwd(), 'output', 'benchmark');
mkdirSync(OUT, { recursive: true });

const ROUTES: [string, string][] = [
  ['Jeddah', 'Makkah'], ['Makkah', 'Madinah'], ['Riyadh', 'Dubai'], ['Jeddah', 'Istanbul'],
  ['Amman', 'Aqaba'], ['London', 'Paris'], ['New York', 'Tokyo'], ['Sydney', 'Los Angeles'],
];
const THEMES = ['realistic', 'maps', 'vox'] as const;

// ---- planning ----
console.log('Planning 8 routes x 3 themes…');
await planAnimation({ from: 'Jeddah', to: 'Istanbul' }); // warm-up: opens the gazetteer and Natural Earth
const planTimes: { route: string; theme: string; ms: number }[] = [];
for (const [from, to] of ROUTES) {
  for (const theme of THEMES) {
    const t0 = performance.now();
    await planAnimation({ from, to, theme });
    planTimes.push({ route: `${from} → ${to}`, theme, ms: Math.round(performance.now() - t0) });
  }
}
const planMs = planTimes.map((p) => p.ms).sort((a, b) => a - b);

// ---- rendering ----
type Cfg = { name: string; req: AnimationRequest; encoder?: 'auto' | 'x264' | 'nvenc'; quality?: 'draft' | 'standard' | 'high' | 'cinematic' };
const base: AnimationRequest = { from: 'Jeddah', to: 'Istanbul', duration: 6, fps: 60, aspectRatio: '9:16', resolution: '1080p' };
const configs: Cfg[] = [
  ...THEMES.map((theme) => ({ name: `${theme} 1080×1920 60 fps high (NVENC)`, req: { ...base, theme } })),
  ...(values.quick
    ? []
    : [
        { name: 'realistic 1080×1920 60 fps draft', req: { ...base, theme: 'realistic' as const }, quality: 'draft' as const },
        { name: 'maps 720×1280 30 fps standard', req: { ...base, theme: 'maps' as const, resolution: '720p' as const, fps: 30 as const }, quality: 'standard' as const },
        { name: 'vox 1080×1920 60 fps high (x264 CPU encode)', req: { ...base, theme: 'vox' as const }, encoder: 'x264' as const },
        { name: 'maps 1920×1080 60 fps high (16:9)', req: { ...base, theme: 'maps' as const, aspectRatio: '16:9' as const } },
      ]),
];
const server = await startDataServer({ port: 0 });
const renders: { name: string; frames: number; seconds: number; fps: number; realtimeFactor: number; encoder: string | null; sizeMB: number; missingTiles: number; gpu: string | null }[] = [];
try {
  for (const c of configs) {
    console.log(`Rendering: ${c.name}`);
    const plan = await planAnimation(c.req);
    const output = join(OUT, `bench-${renders.length + 1}.mp4`);
    const r = await renderPlan({ plan, output, format: 'mp4', encoder: c.encoder ?? 'auto', quality: c.quality, dataServer: server, sidecar: false });
    renders.push({
      name: c.name,
      frames: r.frames,
      seconds: r.renderSec,
      fps: r.fpsAverage,
      realtimeFactor: Math.round((r.renderSec / plan.durationSec) * 10) / 10,
      encoder: r.encoder,
      sizeMB: Math.round(((r.probe?.sizeBytes ?? 0) / 1048576) * 10) / 10,
      missingTiles: r.missingTiles,
      gpu: r.gpu,
    });
    console.log(`  ${r.frames} frames in ${r.renderSec} s (${r.fpsAverage} fps), ${r.encoder}`);
    if (!values.keep) rmSync(output, { force: true });
  }
} finally {
  await server.close();
}

const ff = findFfmpeg();
const machine = {
  os: `${os.type()} ${os.release()}`,
  cpu: os.cpus()[0]?.model.trim(),
  threads: os.cpus().length,
  ramGB: Math.round(os.totalmem() / 1073741824),
  gpu: renders.find((r) => r.gpu)?.gpu ?? 'unknown',
  node: process.version,
  ffmpeg: ff.version,
};
const report = {
  date: new Date().toISOString(),
  machine,
  planning: { count: planMs.length, medianMs: planMs[Math.floor(planMs.length / 2)], maxMs: planMs[planMs.length - 1], all: planTimes },
  renders,
};
writeFileSync(join(OUT, 'benchmark.json'), `${JSON.stringify(report, null, 2)}\n`);

const md = [
  '# Benchmark',
  '',
  `Date: ${report.date.slice(0, 10)}  `,
  `Machine: ${machine.cpu} (${machine.threads} threads), ${machine.ramGB} GB RAM, ${machine.gpu}  `,
  `Software: ${machine.os}, Node ${machine.node}, FFmpeg ${machine.ffmpeg}`,
  '',
  '## Planning (city lookup, route, camera direction, labels)',
  '',
  `${report.planning.count} plans (8 mandatory routes × 3 themes): median ${report.planning.medianMs} ms, slowest ${report.planning.maxMs} ms.`,
  '',
  '## Rendering (Jeddah → Istanbul, 6 s video, data server warm)',
  '',
  '| Configuration | Frames | Render time | Frames/s | × real time | Encoder | Size | Missing tiles |',
  '|---|---:|---:|---:|---:|---|---:|---:|',
  ...renders.map((r) => `| ${r.name} | ${r.frames} | ${r.seconds} s | ${r.fps} | ${r.realtimeFactor}× | ${r.encoder} | ${r.sizeMB} MB | ${r.missingTiles} |`),
  '',
  'Render time includes browser start, tile loading, frame capture and encoding. "× real time" is render time divided by video length.',
  '',
];
writeFileSync(join(OUT, 'benchmark.md'), md.join('\n'));
console.log(md.join('\n'));
