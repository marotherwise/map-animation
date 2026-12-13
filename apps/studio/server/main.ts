/**
 * Map Animation Studio server: one local HTTP server (127.0.0.1 only) that
 * serves the studio UI, the offline map data and a small JSON API that plans,
 * renders, tracks jobs, and stores presets/recent projects in userdata/.
 *
 *   tsx apps/studio/server/main.ts [--port 4780] [--open] [--offline]
 *
 * Security: binds to loopback only, rejects foreign Host headers (DNS
 * rebinding) and requires a per-launch token on every API call, which only
 * the page served by this process can read.
 */
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import type { AnimationPlan, AnimationRequest } from '../../../packages/animation-engine/types.ts';
import { validateRequest } from '../../../packages/animation-engine/request.ts';
import { planAnimation, describePlan } from '../../../packages/animation-engine/planner.ts';
import { searchCities } from '../../../packages/geo-engine/city-search.ts';
import { startDataServer } from '../../../packages/render-engine/data-server.ts';
import { renderPlan, RenderCancelledError } from '../../../packages/render-engine/render.ts';
import { findFfmpeg } from '../../../packages/render-engine/ffmpeg.ts';
import { THEME_SPECS } from '../../../packages/theme-engine/registry.ts';
import { packStatus } from '../../../packages/data-manager/manifest.ts';
import { OUTPUT_DIR, ROOT } from '../../../packages/data-manager/paths.ts';
import { installNetworkGuard, isOffline, setOffline } from '../../../packages/data-manager/offline.ts';
import { readSettings, writeSettings, readUserJson, writeUserJson, type UserSettings } from '../../../packages/data-manager/settings.ts';
import { runDoctor, type DoctorReport } from '../../cli/doctor.ts';
import { errorPayload } from '../../cli/exit-codes.ts';

const { values: flags } = parseArgs({ options: { port: { type: 'string' }, open: { type: 'boolean' }, offline: { type: 'boolean' }, 'no-build': { type: 'boolean' } }, strict: false });
const settings = readSettings();
if (flags.offline || settings.offline) setOffline(true);
if (isOffline()) installNetworkGuard();

const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;
const DIST = join(ROOT, 'apps', 'studio', 'dist');
const TOKEN = randomBytes(18).toString('hex');
const outputDir = () => resolve(readSettings().outputDir ?? OUTPUT_DIR);

// ---------- UI build (first launch, works offline) ----------
async function ensureUi() {
  const srcDir = join(ROOT, 'apps', 'studio', 'src');
  const newest = (dir: string): number => readdirSync(dir, { withFileTypes: true }).reduce((m, e) => Math.max(m, e.isDirectory() ? newest(join(dir, e.name)) : statSync(join(dir, e.name)).mtimeMs), 0);
  const built = existsSync(join(DIST, 'index.html')) ? statSync(join(DIST, 'index.html')).mtimeMs : 0;
  if (built && (flags['no-build'] || built > newest(srcDir))) return;
  console.log('Building the studio interface (one time)…');
  const { build } = await import('vite');
  await build({ configFile: join(ROOT, 'apps', 'studio', 'vite.config.ts'), logLevel: 'warn' });
}

// ---------- jobs ----------
type JobStatus = 'queued' | 'planning' | 'rendering' | 'encoding' | 'done' | 'failed' | 'cancelled';
interface Job {
  id: string;
  kind: 'render' | 'install';
  request?: AnimationRequest;
  title: string;
  status: JobStatus;
  progress: number;
  fps: number;
  etaSec: number | null;
  message: string;
  output?: string;
  sidecar?: string | null;
  thumbnail?: string;
  summary?: ReturnType<typeof describePlan>;
  error?: ReturnType<typeof errorPayload>;
  log: string[];
  createdAt: string;
  finishedAt?: string;
  renderSec?: number;
}
const jobs = new Map<string, Job>();
const controllers = new Map<string, AbortController>();
const queue: string[] = [];
let running = false;
const listeners = new Set<http.ServerResponse>();

function publish(job: Job) {
  const data = `data: ${JSON.stringify(publicJob(job))}\n\n`;
  for (const l of listeners) l.write(data);
}
function publicJob(j: Job) {
  return { ...j, log: j.log.slice(-40) };
}

interface RecentItem {
  id: string;
  title: string;
  request: AnimationRequest;
  output: string;
  thumbnail?: string;
  distanceKm?: number;
  createdAt: string;
}

function thumbnailFor(video: string): string | undefined {
  try {
    const ff = findFfmpeg();
    const dir = join(outputDir(), 'thumbs');
    mkdirSync(dir, { recursive: true });
    const out = join(dir, `${basename(video, extname(video))}.jpg`);
    const r = spawnSync(ff.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-sseof', '-0.5', '-i', video, '-frames:v', '1', '-vf', 'scale=270:-2', '-q:v', '4', out], { windowsHide: true, timeout: 20000 });
    return r.status === 0 && existsSync(out) ? out : undefined;
  } catch {
    return undefined;
  }
}

async function runRender(job: Job) {
  const ac = new AbortController();
  controllers.set(job.id, ac);
  const t0 = performance.now();
  try {
    job.status = 'planning';
    job.message = 'Planning route and camera';
    publish(job);
    const plan = await planAnimation(job.request!);
    job.summary = describePlan(plan);
    const format = job.request!.format ?? 'mp4';
    const name = `${job.summary.from.name}-${job.summary.to.name}-${plan.theme}-${plan.id}`.normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').toLowerCase();
    const ext = format === 'prores' ? '.mov' : format === 'webm' ? '.webm' : format === 'still' ? '.png' : format === 'png-sequence' ? '' : '.mp4';
    const result = await renderPlan({
      plan,
      format,
      output: join(outputDir(), name + ext),
      encoder: job.request!.encoder,
      quality: job.request!.quality,
      stillFrame: job.request!.stillFrame,
      signal: ac.signal,
      log: (m) => job.log.push(m),
      onProgress: (p) => {
        job.status = p.stage === 'done' ? job.status : p.stage === 'encoding' || p.stage === 'verifying' ? 'encoding' : 'rendering';
        job.progress = p.totalFrames ? p.framesRendered / p.totalFrames : 0;
        job.fps = p.fps;
        job.etaSec = p.etaSec;
        job.message = p.message ?? p.stage;
        publish(job);
      },
    });
    job.output = result.output;
    job.sidecar = result.sidecar;
    job.renderSec = result.renderSec;
    if (format === 'mp4' || format === 'webm' || format === 'prores') job.thumbnail = thumbnailFor(result.output);
    else if (format === 'still') job.thumbnail = result.output;
    job.status = 'done';
    job.progress = 1;
    job.message = `${result.frames} frames, ${result.fpsAverage.toFixed(1)} fps, ${result.encoder ?? 'png'}`;
    const recent = readUserJson<RecentItem[]>('recent.json', []);
    recent.unshift({ id: job.id, title: job.title, request: job.request!, output: result.output, thumbnail: job.thumbnail, distanceKm: job.summary.distanceKm, createdAt: new Date().toISOString() });
    writeUserJson('recent.json', recent.slice(0, 40));
  } catch (e) {
    if (e instanceof RenderCancelledError || ac.signal.aborted) {
      job.status = 'cancelled';
      job.message = 'Cancelled';
    } else {
      job.status = 'failed';
      job.error = errorPayload(e);
      job.message = job.error.message;
      job.log.push(String((e as Error).stack ?? e));
    }
  } finally {
    job.finishedAt = new Date().toISOString();
    job.renderSec ??= Math.round((performance.now() - t0) / 100) / 10;
    controllers.delete(job.id);
    publish(job);
  }
}

async function runInstall(job: Job, ids: string[]) {
  job.status = 'rendering';
  job.message = 'Installing data packs';
  publish(job);
  await new Promise<void>((res) => {
    const child = spawn(process.execPath, [join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(ROOT, 'scripts', 'setup-data.ts'), ...ids], { cwd: ROOT, windowsHide: true });
    const ac = new AbortController();
    controllers.set(job.id, ac);
    ac.signal.addEventListener('abort', () => child.kill());
    const onData = (d: Buffer) => {
      for (const line of d.toString().split(/\r?\n|\r/).filter(Boolean)) job.log.push(line);
      job.message = job.log.at(-1) ?? '';
      publish(job);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      job.status = ac.signal.aborted ? 'cancelled' : code === 0 ? 'done' : 'failed';
      if (code !== 0 && !ac.signal.aborted) job.error = { code: 'DATA_INSTALL_FAILED', message: job.log.slice(-3).join(' ') };
      job.progress = 1;
      controllers.delete(job.id);
      res();
    });
  });
  job.finishedAt = new Date().toISOString();
  publish(job);
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const job = jobs.get(queue.shift()!)!;
      if (job.status === 'cancelled') continue;
      if (job.kind === 'render') await runRender(job);
      else await runInstall(job, (job as Job & { packs: string[] }).packs);
    }
  } finally {
    running = false;
  }
}

function newJob(kind: Job['kind'], title: string, request?: AnimationRequest): Job {
  const job: Job = { id: randomBytes(6).toString('hex'), kind, title, request, status: 'queued', progress: 0, fps: 0, etaSec: null, message: 'Waiting', log: [], createdAt: new Date().toISOString() };
  jobs.set(job.id, job);
  queue.push(job.id);
  publish(job);
  void pump();
  return job;
}

// ---------- presets ----------
interface Preset {
  name: string;
  nameAr?: string;
  builtIn?: boolean;
  request: Partial<AnimationRequest>;
}
function builtInPresets(): Preset[] {
  const dir = join(ROOT, 'presets');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ ...(JSON.parse(readFileSync(join(dir, f), 'utf8')) as Preset), builtIn: true }));
}

// ---------- HTTP helpers ----------
function json(res: http.ServerResponse, code: number, body: unknown): true {
  const s = JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s) });
  res.end(s);
  return true;
}
async function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 1e6) throw Object.assign(new Error('request body too large'), { code: 'USAGE' });
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('request body is not valid JSON'), { code: 'USAGE' });
  }
}
function insideOutput(p: string): string | undefined {
  const base = normalize(outputDir());
  const abs = normalize(resolve(base, p));
  return abs.startsWith(base + sep) ? abs : undefined;
}
function sendMedia(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (!existsSync(path) || !statSync(path).isFile()) return json(res, 404, { error: 'not found' });
  const size = statSync(path).size;
  const type = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json' }[extname(path).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'no-store' });
    return createReadStream(path, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': size, 'Cache-Control': 'no-store' });
  createReadStream(path).pipe(res);
}

let doctorCache: { at: number; report: DoctorReport } | undefined;
let baseUrl = '';
let allowedHosts = new Set<string>();

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
  const p = url.pathname;
  const isApi = p.startsWith('/api/');
  const isMedia = p.startsWith('/media/');
  if (!isApi && !isMedia && p !== '/' && p !== '/index.html') return false;
  if (!allowedHosts.has(String(req.headers.host ?? '').toLowerCase())) {
    json(res, 421, { error: 'unexpected Host header' });
    return true;
  }
  if (p === '/' || p === '/index.html') {
    // Inject the API token into the page; other origins cannot read it.
    const html = readFileSync(join(DIST, 'index.html'), 'utf8').replace('</head>', `<meta name="studio-token" content="${TOKEN}"></head>`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
    res.end(html);
    return true;
  }
  const token = req.headers['x-studio-token'] ?? url.searchParams.get('token');
  if (token !== TOKEN) {
    json(res, 403, { error: 'missing or wrong studio token' });
    return true;
  }
  try {
    let m: RegExpMatchArray | null;
    if (isMedia) {
      const f = insideOutput(decodeURIComponent(p.slice('/media/'.length)));
      if (!f) json(res, 403, { error: 'outside output folder' });
      else sendMedia(req, res, f);
      return true;
    }
    if (p === '/api/info' && req.method === 'GET') {
      const s = readSettings();
      json(res, 200, {
        version: VERSION, offline: isOffline(), dataBaseUrl: baseUrl, outputDir: outputDir(), settings: s,
        mcpEntry: join(ROOT, 'bin', 'map-animation-mcp.mjs'),
        themes: Object.values(THEME_SPECS).map((t) => ({ id: t.id, name: t.name, nameAr: t.nameAr, description: t.description, descriptionAr: t.descriptionAr, palette: t.palette })),
      });
    } else if (p === '/api/status') {
      if (!doctorCache || url.searchParams.has('refresh') || Date.now() - doctorCache.at > 120000) doctorCache = { at: Date.now(), report: await runDoctor() };
      json(res, 200, doctorCache.report);
    } else if (p === '/api/search') {
      const q = (url.searchParams.get('q') ?? '').slice(0, 120);
      const rows = q.trim() ? searchCities(q, Math.min(12, Number(url.searchParams.get('limit')) || 8)) : [];
      json(res, 200, { results: rows.map((c) => ({ id: c.id, name: c.displayEn, nameAr: c.displayAr, country: c.countryEn, countryAr: c.countryAr, admin1: c.admin1, admin1Ar: c.admin1Ar, lat: c.lat, lon: c.lon, population: c.population, match: c.matchType })) });
    } else if (p === '/api/plan' && req.method === 'POST') {
      const b = await body(req);
      const v = validateRequest(b.request);
      if (!v.ok) return json(res, 400, { error: { code: 'INVALID_OPTION', message: v.problems.join('\n'), problems: v.problems } });
      // Preview plans are made at 720p: the same choreography, a third of the pixels.
      const previewReq: AnimationRequest = b.preview === false ? v.request : { ...v.request, resolution: '720p' };
      const plan: AnimationPlan = await planAnimation(previewReq);
      plan.dataBaseUrl = baseUrl;
      json(res, 200, { plan, summary: describePlan(plan) });
    } else if (p === '/api/render' && req.method === 'POST') {
      const b = await body(req);
      const v = validateRequest(b.request);
      if (!v.ok) return json(res, 400, { error: { code: 'INVALID_OPTION', message: v.problems.join('\n'), problems: v.problems } });
      const job = newJob('render', `${v.request.from} → ${v.request.to}`, v.request);
      json(res, 202, publicJob(job));
    } else if (p === '/api/jobs') {
      json(res, 200, [...jobs.values()].reverse().map(publicJob));
    } else if ((m = p.match(/^\/api\/jobs\/(\w+)\/cancel$/)) && req.method === 'POST') {
      const job = jobs.get(m[1]);
      if (!job) return json(res, 404, { error: 'no such job' });
      if (job.status === 'queued') {
        job.status = 'cancelled';
        job.message = 'Cancelled';
        publish(job);
      } else controllers.get(job.id)?.abort();
      json(res, 200, publicJob(job));
    } else if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      listeners.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => {
        clearInterval(ping);
        listeners.delete(res);
      });
    } else if (p === '/api/presets' && req.method === 'GET') {
      json(res, 200, [...builtInPresets(), ...readUserJson<Preset[]>('presets.json', [])]);
    } else if (p === '/api/presets' && req.method === 'POST') {
      const b = await body(req);
      const name = String(b.name ?? '').trim().slice(0, 60);
      if (!name) return json(res, 400, { error: { code: 'USAGE', message: 'preset name is required' } });
      const v = validateRequest({ from: 'x', to: 'y', ...(b.request as object) });
      if (!v.ok) return json(res, 400, { error: { code: 'INVALID_OPTION', message: v.problems.join('\n') } });
      const { from: _f, to: _t, output: _o, ...rest } = v.request;
      const list = readUserJson<Preset[]>('presets.json', []).filter((x) => x.name !== name);
      list.push({ name, request: rest });
      writeUserJson('presets.json', list);
      json(res, 200, list);
    } else if ((m = p.match(/^\/api\/presets\/(.+)$/)) && req.method === 'DELETE') {
      const name = decodeURIComponent(m[1]);
      writeUserJson('presets.json', readUserJson<Preset[]>('presets.json', []).filter((x) => x.name !== name));
      json(res, 200, { ok: true });
    } else if (p === '/api/recent' && req.method === 'GET') {
      json(res, 200, readUserJson<RecentItem[]>('recent.json', []).map((r) => ({ ...r, exists: existsSync(r.output) })));
    } else if (p === '/api/recent' && req.method === 'DELETE') {
      writeUserJson('recent.json', []);
      json(res, 200, { ok: true });
    } else if (p === '/api/settings' && req.method === 'POST') {
      const b = (await body(req)) as UserSettings;
      const next: UserSettings = { ...readSettings() };
      if (typeof b.offline === 'boolean') next.offline = b.offline;
      if (b.uiLanguage === 'ar' || b.uiLanguage === 'en') next.uiLanguage = b.uiLanguage;
      if (b.defaults && typeof b.defaults === 'object') next.defaults = b.defaults;
      writeSettings(next);
      if (next.offline) {
        setOffline(true);
        installNetworkGuard();
      }
      json(res, 200, { settings: next, offline: isOffline(), note: !next.offline && isOffline() ? 'Restart the studio to leave offline mode.' : undefined });
    } else if (p === '/api/packs' && req.method === 'GET') {
      const st = await packStatus(url.searchParams.has('deep'));
      json(res, 200, st.map((s) => ({ id: s.pack.id, title: s.pack.title, description: s.pack.description, required: s.pack.required, installed: s.installed, bytes: s.bytes, problems: s.problems })));
    } else if (p === '/api/packs/install' && req.method === 'POST') {
      if (isOffline()) return json(res, 409, { error: { code: 'OFFLINE_VIOLATION', message: 'Offline mode is on. Turn it off in settings and restart the studio to install data.' } });
      const b = await body(req);
      const ids = Array.isArray(b.ids) ? b.ids.map(String).filter((s) => /^[\w-]+$/.test(s)) : [];
      const job = newJob('install', `Install ${ids.join(', ') || 'default packs'}`);
      (job as Job & { packs: string[] }).packs = ids;
      json(res, 202, publicJob(job));
    } else if (p === '/api/reveal' && req.method === 'POST') {
      const b = await body(req);
      const f = insideOutput(String(b.path ?? ''));
      if (!f || !existsSync(f)) return json(res, 404, { error: 'file not found in the output folder' });
      if (process.platform === 'win32') spawn('explorer.exe', [`/select,${f}`], { detached: true, stdio: 'ignore' }).unref();
      json(res, 200, { ok: true });
    } else {
      json(res, 404, { error: 'unknown endpoint' });
    }
  } catch (e) {
    if (!res.headersSent) json(res, e && typeof (e as { code?: unknown }).code === 'string' && (e as { code: string }).code !== 'ERROR' ? 422 : 500, { error: errorPayload(e) });
  }
  return true;
}

await ensureUi();
const wanted = Number(flags.port ?? process.env.MAP_ANIMATION_STUDIO_PORT ?? 4780);
let server;
try {
  server = await startDataServer({ port: wanted, extra: api, staticDir: DIST });
} catch (e) {
  if ((e as { code?: string }).code !== 'EADDRINUSE') throw e;
  console.log(`Port ${wanted} is busy; using a free port.`);
  server = await startDataServer({ port: 0, extra: api, staticDir: DIST });
}
baseUrl = server.url;
allowedHosts = new Set([`127.0.0.1:${server.port}`, `localhost:${server.port}`]);
console.log(`Map Animation Studio ${VERSION} is running at ${server.url}  (offline mode: ${isOffline() ? 'on' : 'off'})`);
console.log('Close this window to stop the studio.');

if (flags.open) {
  // Prefer an app-style window (Edge/Chrome --app); fall back to the default browser.
  const appWindow = (exe: string) => {
    try {
      const c = spawn(exe, [`--app=${server.url}`, '--window-size=1500,960', '--no-first-run'], { detached: true, stdio: 'ignore' });
      c.on('error', () => undefined);
      c.unref();
      return true;
    } catch {
      return false;
    }
  };
  const edge = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find(existsSync);
  const chrome = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`].find(existsSync);
  if (!((edge && appWindow(edge)) || (chrome && appWindow(chrome)))) spawn('cmd', ['/c', 'start', '', server.url], { detached: true, stdio: 'ignore' }).unref();
}

const shutdown = async () => {
  for (const c of controllers.values()) c.abort();
  await server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
