/**
 * Node render orchestrator: AnimationPlan -> video/stills on disk.
 *
 *   bundle (cached by source hash) -> local data server -> Remotion renders
 *   frames in headless Chromium (GPU via ANGLE) -> frames are re-ordered and
 *   piped into FFmpeg (NVENC when it works, else x264) -> atomic rename ->
 *   ffprobe verification -> sidecar JSON with sources, warnings and stats.
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { soundWav, synthesizeSound } from '../effects/sound-design.ts';
import { cpus, tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { makeCancelSignal, renderFrames, renderStill, selectComposition, type ChromiumOptions } from '@remotion/renderer';
import type { AnimationPlan, OutputFormat, QualityPreset } from '../animation-engine/types.ts';
import { isOffline } from '../data-manager/offline.ts';
import { CACHE_DIR, OUTPUT_DIR, ROOT } from '../data-manager/paths.ts';
import { cleanOldBundles, markBundleUsed } from './bundle-cache.ts';
import { startDataServer, type DataServer } from './data-server.ts';
import { encodeArgs, findFfmpeg, probe, type ProbeResult } from './ffmpeg.ts';

export interface RenderProgress {
  stage: 'bundling' | 'starting' | 'rendering' | 'encoding' | 'verifying' | 'done';
  framesRendered: number;
  totalFrames: number;
  fps: number;
  etaSec: number | null;
  message?: string;
}

export interface RenderOptions {
  plan: AnimationPlan;
  /** Output file (or directory for png-sequence). Default: output/<from>-<to>-<theme>.<ext> */
  output?: string;
  format?: OutputFormat;
  encoder?: 'auto' | 'x264' | 'nvenc';
  quality?: QualityPreset;
  concurrency?: number;
  stillFrame?: number;
  onProgress?: (p: RenderProgress) => void;
  signal?: AbortSignal;
  /** Reuse a running data server (studio); otherwise one is started and stopped. */
  dataServer?: DataServer;
  /** Write the sidecar JSON next to the output (default true). */
  sidecar?: boolean;
  log?: (msg: string) => void;
}

export interface RenderResult {
  output: string;
  format: OutputFormat;
  encoder: string | null;
  frames: number;
  renderSec: number;
  fpsAverage: number;
  probe: ProbeResult | null;
  gpu: string | null;
  dataRequests: number;
  missingTiles: number;
  sidecar: string | null;
}

export class RenderCancelledError extends Error {
  constructor() {
    super('Render cancelled');
  }
}

const BUNDLE_SOURCES = ['remotion', 'packages', 'themes'];

function sourceHash(): string {
  const h = createHash('sha1');
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx?|css|json)$/.test(e.name)) h.update(relative(ROOT, p)).update(readFileSync(p));
    }
  };
  for (const d of BUNDLE_SOURCES) walk(join(ROOT, d));
  h.update(readFileSync(join(ROOT, 'package.json')));
  return h.digest('hex').slice(0, 16);
}

let bundlePromise: Promise<string> | undefined;

async function buildBundle(onProgress: ((p: number) => void) | undefined, log: (m: string) => void): Promise<string> {
  const hash = sourceHash();
  const parent = join(CACHE_DIR, 'bundle');
  const outDir = join(parent, hash);
  if (existsSync(join(outDir, 'index.html'))) return outDir;
  log(`Bundling composition (${hash})…`);
  cleanOldBundles(parent, hash);
  // a folder of its own, so two programs bundling at once do not overwrite each other
  const tmp = `${outDir}.building-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  await bundle({
    entryPoint: join(ROOT, 'remotion', 'index.ts'),
    outDir: tmp,
    enableCaching: true,
    onProgress: (p) => onProgress?.(p),
    // MapLibre builds its worker URL at runtime with new URL(url, import.meta.url);
    // webpack must not turn that into a bundled asset/context lookup.
    webpackOverride: (c) => ({ ...c, module: { ...c.module, parser: { ...c.module?.parser, javascript: { ...(c.module?.parser?.javascript ?? {}), url: false } } } }),
  });
  if (existsSync(join(outDir, 'index.html'))) {
    // another program finished the same bundle first: use theirs
    rmSync(tmp, { recursive: true, force: true });
    return outDir;
  }
  rmSync(outDir, { recursive: true, force: true });
  renameSync(tmp, outDir);
  return outDir;
}

/** Webpack bundle of the composition, rebuilt only when sources change. */
export async function ensureBundle(onProgress?: (p: number) => void, log: (m: string) => void = () => {}, retried = false): Promise<string> {
  bundlePromise ??= buildBundle(onProgress, log).catch((e) => {
    bundlePromise = undefined;
    throw e;
  });
  const dir = await bundlePromise;
  if (!existsSync(join(dir, 'index.html'))) {
    // removed behind our back (an older version, or by hand): build it again, once
    bundlePromise = undefined;
    if (retried) throw new Error(`The composition bundle ${dir} has no index.html after rebuilding.`);
    return ensureBundle(onProgress, log, true);
  }
  markBundleUsed(dir);
  return dir;
}

export const CHROMIUM: ChromiumOptions = { gl: 'angle', ignoreCertificateErrors: false, headless: true } as ChromiumOptions;

/**
 * Chrome flags for offline runs. The Node network guard cannot see Chrome's own
 * sockets, so offline renders also cut the browser off: every request that is
 * not to a loopback address goes to a closed local port (Chrome always lets
 * localhost and 127.0.0.0/8 bypass the proxy), and host names other than
 * localhost do not resolve. Shared with the offline acceptance test.
 */
export const OFFLINE_CHROME_FLAGS: Record<string, string | false> = {
  'no-proxy-server': false,
  'proxy-bypass-list': false,
  'proxy-server': 'http://127.0.0.1:9',
  'host-resolver-rules': 'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
};

export function chromiumOptions(): ChromiumOptions {
  return isOffline() ? ({ ...CHROMIUM, flags: OFFLINE_CHROME_FLAGS } as ChromiumOptions) : CHROMIUM;
}

export function defaultConcurrency(width: number, height: number): number {
  const mp = (width * height) / 1e6;
  const byCpu = Math.max(1, Math.floor(cpus().length / 3));
  return Math.max(1, Math.min(byCpu, mp > 4 ? 2 : 4));
}

function slug(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'place';
}

export function defaultOutputPath(plan: AnimationPlan, format: OutputFormat): string {
  const o = plan.places[0];
  const d = plan.places[plan.places.length - 1];
  const ext = format === 'mp4' ? '.mp4' : format === 'prores' ? '.mov' : format === 'webm' ? '.webm' : format === 'still' ? '.png' : '';
  return join(OUTPUT_DIR, `${slug(o.nameEn)}-${slug(d.nameEn)}-${plan.theme}-${plan.id}${ext}`);
}

export async function renderPlan(opts: RenderOptions): Promise<RenderResult> {
  const t0 = performance.now();
  const log = opts.log ?? (() => {});
  const format = opts.format ?? (opts.plan.createdFrom.format as OutputFormat | undefined) ?? 'mp4';
  const quality = opts.quality ?? opts.plan.createdFrom.quality ?? 'high';
  const total = opts.plan.durationInFrames;
  const progress = (p: Partial<RenderProgress> & Pick<RenderProgress, 'stage'>) => opts.onProgress?.({ framesRendered: 0, totalFrames: total, fps: 0, etaSec: null, ...p });
  if (opts.signal?.aborted) throw new RenderCancelledError();

  progress({ stage: 'bundling' });
  const serveUrl = await ensureBundle((p) => progress({ stage: 'bundling', message: `${Math.round(p)}%` }), log);
  if (opts.signal?.aborted) throw new RenderCancelledError();

  progress({ stage: 'starting' });
  const server = opts.dataServer ?? (await startDataServer());
  const ownServer = !opts.dataServer;
  const plan: AnimationPlan = { ...opts.plan, dataBaseUrl: server.url };
  const requestsBefore = server.stats.requests;
  const missingBefore = server.stats.missing.length;
  const { cancelSignal, cancel } = makeCancelSignal();
  const onAbort = () => cancel();
  opts.signal?.addEventListener('abort', onAbort);
  let gpu: string | null = null;
  const onBrowserLog = (l: { text: string; type: string }) => {
    const m = l.text.match(/\[map-animation\] gpu: (.*)/);
    if (m) gpu = m[1];
    else if (l.type === 'error' || l.text.includes('[map-animation]')) log(`browser: ${l.text}`);
  };

  const output = resolve(opts.output ?? defaultOutputPath(plan, format));
  mkdirSync(format === 'png-sequence' ? output : dirname(output), { recursive: true });
  const concurrency = opts.concurrency ?? opts.plan.createdFrom.concurrency ?? defaultConcurrency(plan.width, plan.height);
  let audioFile: string | undefined;
  let stopEncoder: (() => Promise<void>) | undefined;
  let encoderName: string | null = null;
  let pr: ProbeResult | null = null;

  try {
    // cancelled while the data server was starting, before the listener above existed
    if (opts.signal?.aborted) throw new RenderCancelledError();
    const chromium = chromiumOptions();
    const composition = await selectComposition({ serveUrl, id: 'MapAnimation', inputProps: { plan }, chromiumOptions: chromium, timeoutInMilliseconds: 180000, logLevel: 'error', onBrowserLog });

    if (format === 'still') {
      const frame = Math.max(0, Math.min(total - 1, opts.stillFrame ?? plan.createdFrom.stillFrame ?? total - 1));
      progress({ stage: 'rendering', totalFrames: 1 });
      const tmp = `${output}.part.png`;
      await renderStill({ composition, serveUrl, output: tmp, frame, inputProps: { plan }, imageFormat: 'png', chromiumOptions: chromium, timeoutInMilliseconds: 180000, cancelSignal, logLevel: 'error', onBrowserLog, overwrite: true });
      renameSync(tmp, output);
    } else if (format === 'png-sequence') {
      let done = 0;
      await renderFrames({
        composition, serveUrl, inputProps: { plan }, imageFormat: 'png', outputDir: null, concurrency, chromiumOptions: chromium, cancelSignal, timeoutInMilliseconds: 180000, logLevel: 'error', onBrowserLog,
        onStart: () => undefined,
        onFrameBuffer: (buf, frame) => writeFileSync(join(output, `frame_${String(frame).padStart(5, '0')}.png`), buf),
        onFrameUpdate: (n) => {
          done = n;
          const el = (performance.now() - t0) / 1000;
          progress({ stage: 'rendering', framesRendered: n, fps: n / el, etaSec: n ? ((total - n) * el) / n : null });
        },
      });
      void done;
    } else {
      const ff = findFfmpeg();
      const transparent = plan.style.background === 'transparent';
      if (transparent && format === 'mp4') throw new Error('MP4/H.264 cannot carry transparency. Use --format prores or --format webm with a transparent background.');
      const tmp = `${output}.part${extname(output) || '.mp4'}`;
      if (plan.effects.soundDesign) {
        audioFile = join(tmpdir(), `map-animation-${randomUUID()}.wav`);
        writeFileSync(audioFile, soundWav(synthesizeSound(plan)));
      }
      const enc = encodeArgs({ format, audioFile, fps: plan.fps, width: plan.width, height: plan.height, encoder: opts.encoder ?? plan.createdFrom.encoder ?? 'auto', transparent, quality, output: tmp, ff });
      encoderName = enc.encoder;
      log(`Encoder: ${enc.encoder} (FFmpeg ${ff.version}, ${ff.source})`);
      const proc = spawn(ff.ffmpeg, enc.args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
      let ffErr = '';
      proc.stderr.on('data', (d) => (ffErr += d));
      const exited = new Promise<number>((res) => proc.on('close', (code) => res(code ?? -1)));
      stopEncoder = async () => {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill();
        await exited;
      };
      proc.stdin.on('error', () => undefined);
      // frames can finish out of order across tabs: hold and flush in sequence
      const pending = new Map<number, Buffer>();
      let next = 0;
      const flush = async () => {
        while (pending.has(next)) {
          const b = pending.get(next)!;
          pending.delete(next);
          next++;
          await new Promise<void>((resolve, reject) => {
            proc.stdin.write(b, (error) => {
              if (error) reject(Object.assign(new Error(ffErr.trim() || error.message), { code: 'RENDER_FAILED' }));
              else resolve();
            });
          });
        }
      };
      let lastUpdate = 0;
      await renderFrames({
        composition, serveUrl, inputProps: { plan },
        ...(enc.inputCodec === 'mjpeg' ? { imageFormat: 'jpeg', jpegQuality: 96 } as const : { imageFormat: 'png' } as const),
        outputDir: null, concurrency, chromiumOptions: chromium, cancelSignal, timeoutInMilliseconds: 180000, logLevel: 'error', onBrowserLog,
        onStart: () => undefined,
        onFrameBuffer: async (buf, frame) => {
          pending.set(frame, buf);
          await flush();
        },
        onFrameUpdate: (n) => {
          const now = performance.now();
          if (n === total || now - lastUpdate > 250) {
            lastUpdate = now;
            const el = (now - t0) / 1000;
            progress({ stage: 'rendering', framesRendered: n, fps: n / el, etaSec: n ? ((total - n) * el) / n : null });
          }
        },
      });
      await flush();
      if (next !== total) throw new Error(`Frame sequence incomplete: ${next}/${total} frames reached the encoder.`);
      progress({ stage: 'encoding', framesRendered: total, message: enc.encoder });
      proc.stdin.end();
      const code = await exited;
      if (code !== 0) throw new Error(`FFmpeg failed (${code}): ${ffErr.trim().split('\n').slice(-3).join(' ')}`);
      progress({ stage: 'verifying', framesRendered: total });
      pr = probe(tmp);
      if (pr && (pr.frames !== total || pr.hasAudio !== !!audioFile)) {
        throw Object.assign(new Error(`Unexpected encoded streams: ${pr.frames}/${total} frames, audio=${pr.hasAudio} (expected ${!!audioFile}).`), { code: 'RENDER_FAILED' });
      }
      renameSync(tmp, output);
    }

    const renderSec = (performance.now() - t0) / 1000;
    const result: RenderResult = {
      output,
      format,
      encoder: encoderName,
      frames: format === 'still' ? 1 : total,
      renderSec: Math.round(renderSec * 10) / 10,
      fpsAverage: Math.round(((format === 'still' ? 1 : total) / renderSec) * 100) / 100,
      probe: pr,
      gpu,
      dataRequests: server.stats.requests - requestsBefore,
      missingTiles: server.stats.missing.length - missingBefore,
      sidecar: null,
    };
    if (opts.sidecar !== false) {
      const sc = format === 'png-sequence' ? join(output, 'render.json') : `${output.replace(/\.[^.\\/]+$/, '')}.json`;
      writeFileSync(sc, JSON.stringify(sidecarFor(plan, result), null, 2));
      result.sidecar = sc;
    }
    progress({ stage: 'done', framesRendered: total, message: basename(output) });
    return result;
  } catch (e) {
    if (stopEncoder) await stopEncoder();
    for (const f of [`${output}.part${extname(output) || '.mp4'}`, `${output}.part.png`]) if (existsSync(f)) rmSync(f, { force: true });
    if (opts.signal?.aborted || /cancel/i.test((e as Error).message)) throw new RenderCancelledError();
    throw e;
  } finally {
    if (audioFile) rmSync(audioFile, { force: true });
    opts.signal?.removeEventListener('abort', onAbort);
    if (ownServer) await server.close();
  }
}

export function sidecarFor(plan: AnimationPlan, r: RenderResult) {
  return {
    output: basename(r.output),
    id: plan.id,
    theme: plan.theme,
    from: { name: plan.places[0].nameEn, nameAr: plan.places[0].nameAr, country: plan.places[0].countryEn, lngLat: plan.places[0].lngLat, geonameId: plan.places[0].geonameId },
    to: { name: plan.places.at(-1)!.nameEn, nameAr: plan.places.at(-1)!.nameAr, country: plan.places.at(-1)!.countryEn, lngLat: plan.places.at(-1)!.lngLat, geonameId: plan.places.at(-1)!.geonameId },
    via: plan.places.slice(1, -1).map((p) => p.nameEn),
    distanceKm: Math.round(plan.route.geodesicKm * 10) / 10,
    routeType: plan.route.type,
    routeNote: plan.route.disclaimer,
    countries: plan.countries.map((c) => c.nameEn),
    video: { width: plan.width, height: plan.height, fps: plan.fps, frames: plan.durationInFrames, durationSec: plan.durationSec, format: r.format, encoder: r.encoder, audio: r.probe?.hasAudio ?? (!!plan.effects.soundDesign && r.format !== 'still' && r.format !== 'png-sequence') },
    render: { seconds: r.renderSec, fps: r.fpsAverage, gpu: r.gpu, localDataRequests: r.dataRequests, missingTiles: r.missingTiles, probe: r.probe },
    attribution: plan.style.attribution,
    sources: plan.sources,
    warnings: plan.warnings,
    coverage: plan.coverage,
    createdFrom: plan.createdFrom,
  };
}

export function fileSize(p: string): number {
  return existsSync(p) ? statSync(p).size : 0;
}
