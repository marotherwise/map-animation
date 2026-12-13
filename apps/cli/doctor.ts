/**
 * Environment health check used by `map-animation doctor`, doctor.bat and the
 * studio's status panel. Never touches the network.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readdirSync, statfsSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { FONTS_DIR, OUTPUT_DIR, ROOT, DATA_DIR } from '../../packages/data-manager/paths.ts';
import { packStatus } from '../../packages/data-manager/manifest.ts';
import { formatBytes } from '../../packages/data-manager/download.ts';
import { findFfmpeg } from '../../packages/render-engine/ffmpeg.ts';
import { isOffline } from '../../packages/data-manager/offline.ts';

export type CheckLevel = 'ok' | 'warn' | 'fail';
export interface Check {
  id: string;
  title: string;
  level: CheckLevel;
  detail: string;
  fix?: string;
}

export interface DoctorReport {
  ok: boolean;
  offline: boolean;
  checks: Check[];
  summary: { ok: number; warn: number; fail: number };
}

function run(cmd: string, args: string[]): string | null {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return r.error || r.status !== 0 ? null : `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
}

function browserInstalled(): string | null {
  const dir = join(ROOT, 'node_modules', '.remotion', 'chrome-headless-shell');
  if (!existsSync(dir)) return null;
  const walk = (d: string, depth: number): string | null => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isFile() && /^chrome-headless-shell(\.exe)?$/.test(e.name)) return join(d, e.name);
      if (e.isDirectory() && depth < 4) {
        const f = walk(join(d, e.name), depth + 1);
        if (f) return f;
      }
    }
    return null;
  };
  return walk(dir, 0);
}

export async function runDoctor(opts: { deep?: boolean } = {}): Promise<DoctorReport> {
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  const [maj, min] = process.versions.node.split('.').map(Number);
  add({ id: 'node', title: 'Node.js', level: maj > 22 || (maj === 22 && min >= 13) ? 'ok' : 'fail', detail: `v${process.versions.node}`, fix: 'Install Node.js 22.13 or newer (winget install OpenJS.NodeJS.LTS).' });

  const deps = ['remotion', '@remotion/renderer', '@remotion/bundler', 'maplibre-gl', 'pmtiles', 'sharp', 'react', 'tsx'];
  const missingDeps = deps.filter((d) => !existsSync(join(ROOT, 'node_modules', d, 'package.json')));
  add({ id: 'deps', title: 'npm packages', level: missingDeps.length ? 'fail' : 'ok', detail: missingDeps.length ? `missing: ${missingDeps.join(', ')}` : `${deps.length} core packages present`, fix: 'Run setup.bat (npm ci).' });

  const chrome = browserInstalled();
  add({ id: 'browser', title: 'Headless renderer (Chrome Headless Shell)', level: chrome ? 'ok' : 'fail', detail: chrome ?? 'not installed', fix: 'Run setup.bat once while online.' });

  try {
    const ff = findFfmpeg(true);
    add({ id: 'ffmpeg', title: 'FFmpeg', level: ff.encoders.libx264 || ff.nvencWorks ? 'ok' : 'fail', detail: `${ff.version} (${ff.source}); libx264=${ff.encoders.libx264} prores=${ff.encoders.prores_ks} vp9=${ff.encoders.libvpx_vp9}` });
    add({ id: 'nvenc', title: 'GPU video encoder (NVENC)', level: ff.nvencWorks ? 'ok' : 'warn', detail: ff.nvencWorks ? 'h264_nvenc test encode passed' : ff.encoders.h264_nvenc ? 'listed but the test encode failed; x264 (CPU) will be used' : 'not available; x264 (CPU) will be used', fix: 'Update the NVIDIA driver for faster encodes. Not required.' });
  } catch (e) {
    add({ id: 'ffmpeg', title: 'FFmpeg', level: 'fail', detail: (e as Error).message, fix: 'Run setup.bat or install FFmpeg (winget install Gyan.FFmpeg).' });
  }

  const smi = run('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader']);
  add({ id: 'gpu', title: 'GPU', level: smi ? 'ok' : 'warn', detail: smi ?? 'nvidia-smi not found; rendering falls back to whatever GPU Chrome finds (slower on software GL)', fix: smi ? undefined : 'Install the NVIDIA driver if this PC has an NVIDIA GPU.' });

  add({ id: 'cpu', title: 'CPU / RAM', level: totalmem() >= 8e9 ? 'ok' : 'warn', detail: `${cpus()[0]?.model.trim()} ×${cpus().length}, ${formatBytes(totalmem())} RAM` });

  const fonts = existsSync(FONTS_DIR) ? readdirSync(FONTS_DIR).filter((f) => f.endsWith('.ttf')) : [];
  const needFonts = ['IBMPlexSansArabic-Bold.ttf', 'NotoKufiArabic[wght].ttf', 'Inter[opsz,wght].ttf'];
  const missingFonts = needFonts.filter((f) => !fonts.includes(f));
  add({ id: 'fonts', title: 'Fonts (Arabic + Latin)', level: missingFonts.length ? 'fail' : 'ok', detail: missingFonts.length ? `missing ${missingFonts.join(', ')}` : `${fonts.length} bundled font files`, fix: 'Run setup.bat.' });

  const packs = await packStatus(opts.deep);
  for (const s of packs) {
    if (!s.installed && !s.pack.required && s.problems.length === 0) {
      add({ id: `pack:${s.pack.id}`, title: s.pack.title, level: 'warn', detail: 'not installed (optional)', fix: `map-animation data install ${s.pack.id}` });
      continue;
    }
    add({
      id: `pack:${s.pack.id}`,
      title: s.pack.title,
      level: s.installed ? 'ok' : s.pack.required ? 'fail' : 'warn',
      detail: s.installed ? `${formatBytes(s.bytes)}${opts.deep ? ', checksums verified' : ''}` : s.problems.join('; '),
      fix: s.installed ? undefined : `map-animation data install ${s.pack.id}`,
    });
  }

  try {
    mkdirSync(OUTPUT_DIR, { recursive: true });
    accessSync(OUTPUT_DIR, constants.W_OK);
    const fs = statfsSync(OUTPUT_DIR);
    const free = fs.bavail * fs.bsize;
    add({ id: 'disk', title: 'Output folder', level: free > 2e9 ? 'ok' : 'warn', detail: `${OUTPUT_DIR} writable, ${formatBytes(free)} free`, fix: 'Free some disk space (each 6 s video is ~40 MB; renders need ~1 GB of temporary space).' });
  } catch (e) {
    add({ id: 'disk', title: 'Output folder', level: 'fail', detail: (e as Error).message });
  }
  add({ id: 'datadir', title: 'Data folder', level: existsSync(DATA_DIR) ? 'ok' : 'fail', detail: DATA_DIR });
  add({ id: 'offline', title: 'Offline mode', level: 'ok', detail: isOffline() ? 'ON: every network access is refused' : 'off (network only used by setup/data install)' });

  const summary = { ok: 0, warn: 0, fail: 0 };
  for (const c of checks) summary[c.level]++;
  return { ok: summary.fail === 0, offline: isOffline(), checks, summary };
}
