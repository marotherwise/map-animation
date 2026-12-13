/**
 * map-animation command line.
 *
 *   map-animation "Jeddah" "Istanbul"                      render with defaults
 *   map-animation render <from> <to> [options]             render one video
 *   map-animation still <from> <to> --frame 180            one PNG frame
 *   map-animation plan <from> <to> [options]               plan only (JSON summary)
 *   map-animation batch --input routes.json                many videos
 *   map-animation search <query>                           look up a city
 *   map-animation themes                                   list themes
 *   map-animation data status|verify|install [pack...]     offline data packs
 *   map-animation doctor                                   environment check
 *   map-animation studio                                   open the desktop studio
 *
 * --json prints exactly one JSON object on stdout; progress goes to stderr.
 */
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { AnimationRequest, OutputFormat } from '../../packages/animation-engine/types.ts';
import { validateRequest } from '../../packages/animation-engine/request.ts';
import { ROOT, OUTPUT_DIR } from '../../packages/data-manager/paths.ts';
import { readSettings } from '../../packages/data-manager/settings.ts';
import { installNetworkGuard, isOffline, setOffline, OfflineViolationError, blockedAttempts } from '../../packages/data-manager/offline.ts';
import { EXIT, exitCodeFor, errorPayload } from './exit-codes.ts';

const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;
const COMMANDS = new Set(['render', 'still', 'plan', 'batch', 'search', 'themes', 'data', 'doctor', 'studio', 'help', 'version']);

const OPTIONS = {
  theme: { type: 'string', short: 't' },
  duration: { type: 'string', short: 'd' },
  aspect: { type: 'string', short: 'a' },
  resolution: { type: 'string', short: 'r' },
  fps: { type: 'string' },
  lang: { type: 'string', short: 'l' },
  numerals: { type: 'string' },
  route: { type: 'string' },
  via: { type: 'string', multiple: true },
  quality: { type: 'string', short: 'q' },
  camera: { type: 'string' },
  'route-color': { type: 'string' },
  labels: { type: 'string' },
  'no-distance': { type: 'boolean' },
  'sound-design': { type: 'boolean' },
  icon: { type: 'string' },
  'motion-blur': { type: 'string' },
  clouds: { type: 'boolean' },
  background: { type: 'string' },
  'safe-zone': { type: 'string' },
  branding: { type: 'string' },
  'no-attribution': { type: 'boolean' },
  format: { type: 'string', short: 'f' },
  output: { type: 'string', short: 'o' },
  encoder: { type: 'string' },
  concurrency: { type: 'string' },
  frame: { type: 'string' },
  input: { type: 'string', short: 'i' },
  'output-dir': { type: 'string' },
  report: { type: 'string' },
  'stop-on-error': { type: 'boolean' },
  limit: { type: 'string' },
  deep: { type: 'boolean' },
  force: { type: 'boolean' },
  json: { type: 'boolean' },
  offline: { type: 'boolean' },
  online: { type: 'boolean' },
  quiet: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

type Flags = { [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K] extends { multiple: true } ? string[] : (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string };

const HELP = `Map Animation ${VERSION}: two cities in, a cinematic map video out. Runs fully offline.

Usage
  map-animation "Jeddah" "Istanbul"                 render with defaults (realistic, 9:16, 1080x1920, 60 fps, 6 s)
  map-animation render <from> <to> [options]
  map-animation still <from> <to> --frame <n> [options]
  map-animation plan <from> <to> [options]          plan only, no rendering
  map-animation batch --input routes.json [--output-dir dir] [--report file] [--stop-on-error]
  map-animation search <query> [--limit n]
  map-animation themes
  map-animation data status [--deep] | verify | install [pack...] [--force]
  map-animation doctor [--deep]
  map-animation studio

Render options
  -t, --theme realistic|maps|vox          (default realistic)
  -d, --duration <sec>                    2-60 (default 6)
  -a, --aspect 9:16|16:9|1:1|4:5          (default 9:16)
  -r, --resolution 720p|1080p|1440p|4k    (default 1080p)
      --fps 24|30|60                      (default 60)
  -l, --lang ar|en|bilingual              (default ar)
      --numerals arab|latn                Arabic-Indic or Latin digits in Arabic text
      --route flight|straight               (driving/walking routing is not included)
      --via <city>                        stop on the way (repeatable)
  -q, --quality draft|standard|high|cinematic
      --camera auto|calm|dynamic|dramatic
      --route-color <#hex>   --labels all|endpoints|none   --no-distance
      --icon auto|plane|car|walker|none  --motion-blur 0-1
      --sound-design                      add synchronized movement and arrival sounds
      --background map|transparent        --safe-zone social|tiktok|reels|shorts|youtube|none
      --branding <text>                   --no-attribution
  -f, --format mp4|prores|webm|png-sequence|still
  -o, --output <file>                     (default output/<from>-<to>-<theme>-<id>.mp4)
      --encoder auto|nvenc|x264           --concurrency <n>

General
      --json       one JSON object on stdout (progress on stderr)
      --offline    refuse all network access for this run (also: MAP_ANIMATION_OFFLINE=1)
      --quiet      no progress output
  -h, --help     -v, --version

City names may be Arabic or English, with or without a country: "جدة", "Makkah", "Paris, France".
Coordinates also work: "21.4858,39.1925".

Exit codes: 0 ok, 2 bad usage, 3 city not found, 4 city ambiguous, 5 data missing,
            6 render failed, 7 encoder missing, 8 offline violation, 9 batch had failures, 130 cancelled.`;

let json = false;
let quiet = false;
const err = (s: string) => {
  if (!quiet) process.stderr.write(`${s}\n`);
};
function out(value: unknown) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function requestFrom(from: string | undefined, to: string | undefined, f: Flags): AnimationRequest {
  const settings = readSettings();
  const raw: Record<string, unknown> = { ...(settings.defaults ?? {}), from, to };
  const map: [keyof Flags, string][] = [
    ['theme', 'theme'], ['duration', 'duration'], ['aspect', 'aspectRatio'], ['resolution', 'resolution'], ['fps', 'fps'], ['lang', 'language'], ['numerals', 'numerals'],
    ['route', 'routeType'], ['quality', 'quality'], ['camera', 'cameraStyle'], ['route-color', 'routeColor'], ['labels', 'labels'], ['icon', 'travelIcon'],
    ['motion-blur', 'motionBlur'], ['background', 'background'], ['safe-zone', 'safeZone'], ['format', 'format'], ['output', 'output'], ['encoder', 'encoder'],
    ['concurrency', 'concurrency'], ['frame', 'stillFrame'], ['branding', 'branding'],
  ];
  for (const [flag, key] of map) if (f[flag] !== undefined) raw[key] = f[flag];
  if (f.via?.length) raw.via = f.via;
  if (f['no-distance']) raw.showDistance = false;
  if (f['sound-design']) raw.soundDesign = true;
  if (f['no-attribution']) raw.attribution = false;
  if (f.clouds) raw.clouds = true;
  const v = validateRequest(raw);
  if (!v.ok) throw Object.assign(new Error(v.problems.join('\n')), { code: 'INVALID_OPTION', problems: v.problems });
  return v.request;
}

function progressPrinter(label: string) {
  let lastLine = 0;
  const tty = process.stderr.isTTY;
  return (p: { stage: string; framesRendered: number; totalFrames: number; fps: number; etaSec: number | null; message?: string }) => {
    if (quiet) return;
    const pct = p.totalFrames ? Math.floor((p.framesRendered / p.totalFrames) * 100) : 0;
    const line = p.stage === 'rendering'
      ? `${label} rendering ${p.framesRendered}/${p.totalFrames} (${pct}%) ${p.fps.toFixed(1)} fps${p.etaSec != null ? `, ${Math.ceil(p.etaSec)} s left` : ''}`
      : `${label} ${p.stage}${p.message ? `: ${p.message}` : ''}`;
    if (tty) process.stderr.write(`\r${line.padEnd(90).slice(0, 110)}${p.stage === 'done' ? '\n' : ''}`);
    else if (p.stage !== 'rendering' || Date.now() - lastLine > 5000) {
      lastLine = Date.now();
      process.stderr.write(`${line}\n`);
    }
  };
}

async function cmdRender(from: string | undefined, to: string | undefined, f: Flags, forceFormat?: OutputFormat) {
  if (!from || !to) throw Object.assign(new Error('Give an origin and a destination, e.g. map-animation render "Jeddah" "Istanbul"'), { code: 'USAGE' });
  const req = requestFrom(from, to, f);
  if (forceFormat) req.format = forceFormat;
  const { planAnimation, describePlan } = await import('../../packages/animation-engine/planner.ts');
  const { renderPlan } = await import('../../packages/render-engine/render.ts');
  err(`Planning ${from} → ${to}…`);
  const plan = await planAnimation(req);
  const summary = describePlan(plan);
  err(`  ${summary.from.name} → ${summary.to.name}: ${summary.distanceKm.toLocaleString('en')} km (${summary.distanceClass}), ${summary.countries.length} countries, ${plan.width}x${plan.height} @ ${plan.fps} fps, ${plan.durationSec} s, theme ${plan.theme}`);
  for (const w of plan.warnings) err(`  note: ${w}`);
  const ac = new AbortController();
  const onSig = () => {
    err('\nCancelling…');
    ac.abort();
  };
  process.once('SIGINT', onSig);
  try {
    const result = await renderPlan({
      plan,
      format: req.format,
      output: req.output ? resolve(req.output) : undefined,
      encoder: req.encoder,
      quality: req.quality,
      concurrency: req.concurrency,
      stillFrame: req.stillFrame,
      signal: ac.signal,
      onProgress: progressPrinter(''),
    });
    err(`Done: ${result.output}`);
    err(`  ${result.frames} frames in ${result.renderSec.toFixed(1)} s (${result.fpsAverage.toFixed(1)} fps), encoder ${result.encoder ?? 'png'}, local data requests ${result.dataRequests}, missing tiles ${result.missingTiles}`);
    if (json) out({ ok: true, output: result.output, sidecar: result.sidecar, plan: summary, render: result, network: { offline: isOffline(), blockedAttempts: [...blockedAttempts()] } });
  } finally {
    process.off('SIGINT', onSig);
  }
}

async function cmdPlan(from: string | undefined, to: string | undefined, f: Flags) {
  if (!from || !to) throw Object.assign(new Error('Give an origin and a destination.'), { code: 'USAGE' });
  const { planAnimation, describePlan } = await import('../../packages/animation-engine/planner.ts');
  const plan = await planAnimation(requestFrom(from, to, f));
  const s = describePlan(plan);
  if (json) return out({ ok: true, plan: s });
  console.log(`${s.from.name}${s.from.nameAr ? ` (${s.from.nameAr})` : ''}, ${s.from.country} → ${s.to.name}${s.to.nameAr ? ` (${s.to.nameAr})` : ''}, ${s.to.country}`);
  console.log(`  distance ${s.distanceKm.toLocaleString('en')} km (${s.distanceClass})${s.crossesAntimeridian ? ', crosses the antimeridian' : ''}`);
  console.log(`  countries: ${s.countries.join(', ') || '—'}`);
  console.log(`  video: ${s.width}x${s.height}, ${s.fps} fps, ${s.durationSec} s (${s.frames} frames), theme ${s.theme}, arrival zoom ${s.arrivalZoom}`);
  console.log(`  route: ${s.routeNote}`);
  for (const w of s.warnings) console.log(`  note: ${w}`);
}

async function cmdSearch(query: string | undefined, f: Flags) {
  if (!query) throw Object.assign(new Error('Give a city name to search for.'), { code: 'USAGE' });
  const { searchCities } = await import('../../packages/geo-engine/city-search.ts');
  const limit = f.limit ? Math.max(1, Math.min(50, Number(f.limit) || 10)) : 10;
  const rows = searchCities(query, limit).map((c) => ({ name: c.displayEn, nameAr: c.displayAr, country: c.countryEn, countryAr: c.countryAr, admin1: c.admin1, lat: c.lat, lon: c.lon, population: c.population, match: c.matchType, score: Math.round(c.score * 10) / 10, geonameId: c.id }));
  if (json) return out({ ok: true, query, results: rows });
  if (!rows.length) {
    console.log(`No city matches "${query}".`);
    process.exitCode = EXIT.CITY_NOT_FOUND;
    return;
  }
  for (const r of rows) console.log(`${r.name}${r.nameAr ? ` / ${r.nameAr}` : ''}, ${r.admin1 ? `${r.admin1}, ` : ''}${r.country}  (${r.lat.toFixed(4)}, ${r.lon.toFixed(4)}) pop ${r.population.toLocaleString('en')}  [${r.match}]`);
}

async function cmdThemes() {
  const { THEME_SPECS } = await import('../../packages/theme-engine/registry.ts');
  const list = Object.values(THEME_SPECS).map((t) => ({ id: t.id, name: t.name, nameAr: t.nameAr, description: t.description }));
  if (json) return out({ ok: true, themes: list });
  for (const t of list) console.log(`${t.id.padEnd(10)} ${t.name} / ${t.nameAr}: ${t.description}`);
}

interface BatchItemResult {
  index: number;
  from: string;
  to: string;
  ok: boolean;
  output?: string;
  sidecar?: string | null;
  seconds?: number;
  warnings?: string[];
  error?: { code: string; message: string };
  exitCode?: number;
}

async function cmdBatch(f: Flags) {
  if (!f.input) throw Object.assign(new Error('batch needs --input <routes.json>'), { code: 'USAGE' });
  const file = resolve(f.input);
  if (!existsSync(file)) throw Object.assign(new Error(`Input file not found: ${file}`), { code: 'USAGE' });
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (e) {
    throw Object.assign(new Error(`${file} is not valid JSON: ${(e as Error).message}`), { code: 'USAGE' });
  }
  const defaults = (doc && typeof doc === 'object' && !Array.isArray(doc) ? (doc as { defaults?: object }).defaults : undefined) ?? {};
  const routes = Array.isArray(doc) ? doc : (doc as { routes?: unknown[] })?.routes;
  if (!Array.isArray(routes) || routes.length === 0) throw Object.assign(new Error('Input must be a JSON array of routes or { "defaults": {...}, "routes": [...] }'), { code: 'USAGE' });

  // Validate everything first so a typo in route 40 does not waste an hour of rendering.
  const cli = requestFrom('x', 'y', f);
  const flagOverrides = Object.fromEntries(Object.entries(cli).filter(([k]) => k !== 'from' && k !== 'to' && k !== 'output'));
  const requests: (AnimationRequest | { problems: string[]; from: string; to: string })[] = routes.map((r) => {
    const v = validateRequest({ ...readSettings().defaults, ...defaults, ...(r as object), ...flagOverrides });
    return v.ok ? v.request : { problems: v.problems, from: String((r as { from?: unknown })?.from ?? ''), to: String((r as { to?: unknown })?.to ?? '') };
  });
  const invalid = requests.map((r, i) => ('problems' in r ? `route ${i + 1}: ${r.problems.join('; ')}` : null)).filter(Boolean);
  if (invalid.length && f['stop-on-error']) throw Object.assign(new Error(`Invalid routes:\n${invalid.join('\n')}`), { code: 'INVALID_OPTION' });

  const outDir = resolve(f['output-dir'] ?? OUTPUT_DIR);
  mkdirSync(outDir, { recursive: true });
  const { planAnimation } = await import('../../packages/animation-engine/planner.ts');
  const { renderPlan, defaultOutputPath } = await import('../../packages/render-engine/render.ts');
  const { startDataServer } = await import('../../packages/render-engine/data-server.ts');
  const server = await startDataServer();
  const ac = new AbortController();
  const onSig = () => {
    err('\nCancelling batch…');
    ac.abort();
  };
  process.once('SIGINT', onSig);
  const results: BatchItemResult[] = [];
  const t0 = performance.now();
  try {
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i];
      const label = `[${i + 1}/${requests.length}]`;
      if ('problems' in r) {
        results.push({ index: i, from: r.from, to: r.to, ok: false, error: { code: 'INVALID_OPTION', message: r.problems.join('; ') }, exitCode: EXIT.USAGE });
        err(`${label} skipped: ${r.problems.join('; ')}`);
        continue;
      }
      if (ac.signal.aborted) {
        results.push({ index: i, from: r.from, to: r.to, ok: false, error: { code: 'CANCELLED', message: 'batch cancelled' }, exitCode: EXIT.CANCELLED });
        continue;
      }
      err(`${label} ${r.from} → ${r.to} (${r.theme ?? 'realistic'})`);
      const ts = performance.now();
      try {
        const plan = await planAnimation(r);
        const format = (r.format ?? 'mp4') as OutputFormat;
        const output = r.output ? resolve(outDir, r.output) : join(outDir, defaultOutputPath(plan, format).split(/[\\/]/).pop()!);
        const res = await renderPlan({ plan, format, output, encoder: r.encoder, quality: r.quality, concurrency: r.concurrency, stillFrame: r.stillFrame, dataServer: server, signal: ac.signal, onProgress: progressPrinter(`${label}`) });
        results.push({ index: i, from: r.from, to: r.to, ok: true, output: res.output, sidecar: res.sidecar, seconds: Math.round((performance.now() - ts) / 100) / 10, warnings: plan.warnings });
        err(`${label} done: ${res.output}`);
      } catch (e) {
        const p = errorPayload(e);
        results.push({ index: i, from: r.from, to: r.to, ok: false, error: { code: p.code, message: p.message }, exitCode: exitCodeFor(e) });
        err(`${label} failed (${p.code}): ${p.message}`);
        if (p.code === 'CANCELLED' || f['stop-on-error']) {
          for (let j = i + 1; j < requests.length; j++) results.push({ index: j, from: requests[j].from, to: requests[j].to, ok: false, error: { code: 'SKIPPED', message: 'not started' } });
          break;
        }
      }
    }
  } finally {
    process.off('SIGINT', onSig);
    await server.close();
  }
  const okCount = results.filter((r) => r.ok).length;
  const report = { ok: okCount === results.length, input: file, outputDir: outDir, total: results.length, succeeded: okCount, failed: results.length - okCount, seconds: Math.round((performance.now() - t0) / 100) / 10, results };
  const reportPath = resolve(f.report ?? join(outDir, `batch-report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`));
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  err(`Batch finished: ${okCount}/${results.length} succeeded in ${report.seconds} s. Report: ${reportPath}`);
  if (json) out({ ...report, report: reportPath });
  if (ac.signal.aborted) process.exitCode = EXIT.CANCELLED;
  else if (okCount !== results.length) process.exitCode = EXIT.BATCH_PARTIAL;
}

async function cmdData(sub: string | undefined, rest: string[], f: Flags) {
  const { packStatus } = await import('../../packages/data-manager/manifest.ts');
  const { formatBytes } = await import('../../packages/data-manager/download.ts');
  if (!sub || sub === 'status' || sub === 'verify') {
    const deep = sub === 'verify' || !!f.deep;
    if (deep) err('Verifying checksums of every installed file…');
    const st = await packStatus(deep);
    const rows = st.map((s) => ({ id: s.pack.id, title: s.pack.title, required: s.pack.required, installed: s.installed, bytes: s.bytes, size: formatBytes(s.bytes), problems: s.problems }));
    const bad = rows.filter((r) => r.problems.length > 0 || (r.required && !r.installed));
    if (json) out({ ok: bad.length === 0, verified: deep, packs: rows });
    else {
      for (const r of rows) console.log(`${r.installed ? 'OK  ' : r.required ? 'MISS' : '--  '} ${r.id.padEnd(26)} ${r.size.padStart(9)}  ${r.title}${r.problems.length ? `\n      ${r.problems.join('\n      ')}` : ''}`);
      console.log(`Total ${formatBytes(rows.reduce((a, r) => a + r.bytes, 0))}. ${bad.length ? `${bad.length} problem(s).` : 'All required packs are present.'}`);
    }
    if (bad.length) process.exitCode = EXIT.DATA_MISSING;
    return;
  }
  if (sub === 'install') {
    if (isOffline()) throw new OfflineViolationError('Offline mode is on; data packs can only be installed while online (run without --offline).');
    await new Promise<void>((res, rej) => {
      const child = spawn(process.execPath, [join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(ROOT, 'scripts', 'setup-data.ts'), ...rest, ...(f.force ? ['--force'] : [])], { stdio: ['ignore', json ? 'pipe' : 'inherit', 'inherit'] });
      child.stdout?.on('data', (d) => process.stderr.write(d));
      child.on('exit', (code) => (code === 0 ? res() : rej(Object.assign(new Error(`data install failed (exit ${code})`), { code: 'DATA_INSTALL_FAILED' }))));
      child.on('error', rej);
    });
    if (json) out({ ok: true });
    return;
  }
  throw Object.assign(new Error(`Unknown data command "${sub}". Use status, verify or install.`), { code: 'USAGE' });
}

async function cmdDoctor(f: Flags) {
  const { runDoctor } = await import('./doctor.ts');
  const r = await runDoctor({ deep: f.deep });
  if (json) out(r);
  else {
    const icon = { ok: '[ OK ]', warn: '[WARN]', fail: '[FAIL]' } as const;
    for (const c of r.checks) console.log(`${icon[c.level]} ${c.title}: ${c.detail}${c.level !== 'ok' && c.fix ? `\n         fix: ${c.fix}` : ''}`);
    console.log(`\n${r.summary.ok} ok, ${r.summary.warn} warning(s), ${r.summary.fail} failure(s). ${r.ok ? 'Ready to render.' : 'Fix the failures above, then run doctor again.'}`);
  }
  if (!r.ok) process.exitCode = r.checks.some((c) => c.level === 'fail' && c.id.startsWith('pack:')) ? EXIT.DATA_MISSING : EXIT.ERROR;
}

async function cmdStudio() {
  const child = spawn(process.execPath, [join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(ROOT, 'apps', 'studio', 'server', 'main.ts'), ...process.argv.slice(3)], { stdio: 'inherit' });
  await new Promise<void>((res) => child.on('exit', (code) => ((process.exitCode = code ?? 0), res())));
}

export async function main(argv: string[]): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\nRun map-animation --help for usage.\n`);
    process.exitCode = EXIT.USAGE;
    return;
  }
  const f = parsed.values as Flags;
  json = !!f.json;
  quiet = !!f.quiet;
  if (f.version) return void console.log(VERSION);
  let [cmd, ...pos] = parsed.positionals;
  if (f.help || cmd === 'help' || (!cmd && !f.input)) return void console.log(HELP);
  if (cmd === 'version') return void console.log(VERSION);
  if (!COMMANDS.has(cmd)) {
    pos = [cmd, ...pos];
    cmd = 'render';
  }

  const settings = readSettings();
  if (f.offline || (settings.offline && !f.online)) setOffline(true);
  if (isOffline()) installNetworkGuard();

  try {
    switch (cmd) {
      case 'render':
        if (pos.length > 2) throw Object.assign(new Error(`Expected two cities, got ${pos.length}: ${pos.map((p) => `"${p}"`).join(' ')}. Quote names that contain spaces, and use --via for stops.`), { code: 'USAGE' });
        return await cmdRender(pos[0], pos[1], f);
      case 'still':
        return await cmdRender(pos[0], pos[1], { ...f, frame: f.frame ?? '0' }, 'still');
      case 'plan':
        return await cmdPlan(pos[0], pos[1], f);
      case 'batch':
        return await cmdBatch(f);
      case 'search':
        return await cmdSearch(pos.join(' '), f);
      case 'themes':
        return await cmdThemes();
      case 'data':
        return await cmdData(pos[0], pos.slice(1), f);
      case 'doctor':
        return await cmdDoctor(f);
      case 'studio':
        return await cmdStudio();
    }
  } catch (e) {
    const payload = errorPayload(e);
    process.exitCode = exitCodeFor(e);
    if (json) out({ ok: false, error: payload });
    else {
      if (process.stderr.isTTY) process.stderr.write('\n');
      process.stderr.write(`Error (${payload.code}): ${payload.message}\n`);
      if (payload.candidates?.length) process.stderr.write(`Did you mean:\n${payload.candidates.map((c) => `  ${c}`).join('\n')}\n`);
      if (payload.hint) process.stderr.write(`${payload.hint}\n`);
      if (process.env.MAP_ANIMATION_DEBUG && e instanceof Error) process.stderr.write(`${e.stack}\n`);
    }
  }
}

const invokedDirectly = process.argv[1] && /apps[\\/]cli[\\/]main\.ts$/.test(process.argv[1]);
if (invokedDirectly) await main(process.argv.slice(2));
