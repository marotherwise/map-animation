/**
 * Browser frame renderer shared by the Remotion composition (final renders)
 * and the studio preview.
 *
 * For each output frame:
 *   1. pick N camera sub-samples across the shutter interval (N grows with
 *      on-screen motion, odd, centre sample last),
 *   2. for each: move the MapLibre camera, wait until every tile is loaded and
 *      drawn, composite background + map + route overlay,
 *   3. average the sub-samples (true temporal motion blur),
 *   4. depth of field, focus pull, vignette, labels, HUD, grain.
 * No step depends on wall-clock time or on previously rendered frames.
 */
import { Map as MlMap, setWorkerUrl, setNow, type StyleSpecification } from 'maplibre-gl';
import type { AnimationPlan } from '../../animation-engine/types.ts';
import type { ThemeRuntime, Projector } from '../../theme-engine/types.ts';
import { sampleTrack, sampleCurve } from '../../camera-engine/director.ts';
import { project as modelProject, type Viewport, type Camera } from '../../camera-engine/projection.ts';
import { clamp01, ease, progress } from '../../camera-engine/easing.ts';
import { mercator, nearestLon, wrapLon, type LngLat } from '../../geo-engine/geodesy.ts';
import { pointAt } from '../../effects/route-draw.ts';
import { Accumulator, planBlur, applyDepthOfField, applyFocusBlur, applyGrain, applyVignette } from '../../effects/frame-fx.ts';
import { drawHud, drawLabels } from './labels.ts';

/**
 * Longest motion-blur streak, as a share of the frame width (about 9 px at
 * 1080). Longer streaks smear the whole map on fast zooms, which reads as a
 * low-resolution picture on a phone.
 */
const MAX_BLUR = 0.008;
/** Screen positions (fractions of width and height) where camera motion is measured. */
const GRID = [0.02, 0.5, 0.98];

type Cam = Camera & { roll: number };

export interface RenderStats {
  frames: number;
  samples: number;
  settleTimeouts: number;
  tileErrors: number;
  /** Last frame asked for and last frame drawn (diagnostics for the studio). */
  lastRequested: number;
  lastDrawn: number;
}

export interface FrameRendererOptions {
  /** Preview mode: one sample per frame, no grain (fast scrubbing). */
  preview?: boolean;
  /** Max wait for tiles per sample before drawing anyway (ms). */
  settleTimeoutMs?: number;
}

let workerConfigured = '';

export async function loadThemeFonts(base: string, fonts: { family: string; file: string; weight: string; style?: string }[]): Promise<void> {
  const all = [...fonts, { family: 'Inter', file: 'Inter[opsz,wght].ttf', weight: '100 900' }, { family: 'Noto Sans Arabic', file: 'NotoSansArabic[wdth,wght].ttf', weight: '100 900' }];
  const seen = new Set<string>();
  await Promise.all(
    all.map(async (f) => {
      const key = `${f.family}|${f.weight}|${f.style ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      const face = new FontFace(f.family, `url("${base}/fonts/${encodeURIComponent(f.file)}")`, { weight: f.weight, style: f.style ?? 'normal' });
      await face.load();
      document.fonts.add(face);
    }),
  );
  await document.fonts.ready;
}

export class FrameRenderer {
  map!: MlMap;
  readonly stats: RenderStats = { frames: 0, samples: 0, settleTimeouts: 0, tileErrors: 0, lastRequested: -1, lastDrawn: -1 };
  private sample: CanvasRenderingContext2D;
  private acc: Accumulator | undefined;
  private readonly scale: number;
  private readonly viewport: Viewport;
  private queue: Promise<void> = Promise.resolve();
  private latest = -1;
  private destroyed = false;

  constructor(private container: HTMLElement, readonly plan: AnimationPlan, readonly runtime: ThemeRuntime, private opts: FrameRendererOptions = {}) {
    const c = document.createElement('canvas');
    c.width = plan.width;
    c.height = plan.height;
    this.sample = c.getContext('2d', { willReadFrequently: !opts.preview })!;
    this.scale = Math.min(plan.width, plan.height) / 1080;
    this.viewport = { width: plan.width, height: plan.height, padding: plan.safeArea };
  }

  async init(): Promise<void> {
    const { plan, runtime } = this;
    if (!plan.dataBaseUrl) throw new Error('plan.dataBaseUrl is empty: the local data server is not running.');
    const workerUrl = `${plan.dataBaseUrl}/vendor/maplibre-gl-worker.mjs`;
    if (workerConfigured !== workerUrl) {
      setWorkerUrl(workerUrl);
      workerConfigured = workerUrl;
    }
    // Freeze MapLibre's clock: no time-based transitions leak into frames.
    setNow(0);
    await loadThemeFonts(plan.dataBaseUrl, runtime.spec.fonts);
    const style: StyleSpecification = runtime.buildStyle(plan);
    const cam = sampleTrack(plan.camera, plan.fps, 0);
    this.container.style.width = `${plan.width}px`;
    this.container.style.height = `${plan.height}px`;
    this.map = new MlMap({
      container: this.container,
      style,
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      pixelRatio: 1,
      center: [wrapLon(cam.lon), cam.lat],
      zoom: cam.zoom,
      bearing: cam.bearing,
      pitch: cam.pitch,
      roll: cam.roll,
      maxPitch: 85,
      minZoom: 0,
      maxZoom: 22,
      renderWorldCopies: true,
      refreshExpiredTiles: false,
      maxTileCacheSize: 600,
      validateStyle: false,
      canvasContextAttributes: { antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' },
    } as ConstructorParameters<typeof MlMap>[0]);
    this.map.on('error', (e) => {
      this.stats.tileErrors++;
      if (this.stats.tileErrors < 5) console.warn('[map-animation] map error', (e as unknown as { error?: { message?: string } }).error?.message ?? e);
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Map style did not load within 60 s')), 60000);
      this.map.once('load', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.map.setPadding(plan.safeArea);
    try {
      const gl = this.map.getCanvas().getContext('webgl2') as WebGL2RenderingContext | null;
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      console.log(`[map-animation] gpu: ${ext && gl ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'}`);
    } catch {
      /* informational only */
    }
    if (runtime.setup) await runtime.setup(this.map, plan);
    await this.setCamera(cam);
  }

  destroy(): void {
    this.destroyed = true;
    try {
      this.map?.remove();
    } catch {
      /* already gone */
    }
  }

  /** Serialised render; in preview mode intermediate requests are dropped. */
  render(frame: number, out: CanvasRenderingContext2D): Promise<void> {
    this.latest = frame;
    this.stats.lastRequested = frame;
    const job = this.queue.then(async () => {
      if (this.destroyed) return;
      if (this.opts.preview && frame !== this.latest) return;
      await this.renderNow(frame, out);
    });
    this.queue = job.catch(() => undefined);
    return job;
  }

  private settle(): Promise<void> {
    const map = this.map;
    return new Promise((resolve) => {
      let done = false;
      const finish = (timedOut: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        map.off('idle', onIdle);
        if (timedOut) this.stats.settleTimeouts++;
        resolve();
      };
      const onIdle = () => finish(false);
      const timer = setTimeout(() => finish(true), this.opts.settleTimeoutMs ?? 45000);
      map.on('idle', onIdle);
      // The Player already advanced on this display tick. Draw the new camera
      // immediately so a cached tile set can reach idle on the same tick.
      if (this.opts.preview) map.redraw();
      else map.triggerRepaint();
    });
  }

  private async setCamera(c: Cam): Promise<void> {
    this.map.jumpTo({ center: [wrapLon(c.lon), c.lat], zoom: c.zoom, bearing: c.bearing, pitch: c.pitch, roll: c.roll } as Parameters<MlMap['jumpTo']>[0]);
    await this.settle();
  }

  private camAt(t: number): Cam {
    return sampleTrack(this.plan.camera, this.plan.fps, Math.max(0, Math.min(this.plan.durationSec, t)));
  }

  private progressAt(t: number): number {
    return sampleCurve(this.plan.routeProgress, this.plan.fps, this.plan.camera.samplesPerFrame, Math.max(0, Math.min(this.plan.durationSec, t)));
  }

  /** Screen-space motion (px) across the shutter interval: camera + route head. */
  private motionPx(t: number, shutterSec: number): number {
    const a = this.camAt(t - shutterSec / 2);
    const b = this.camAt(t + shutterSec / 2);
    const { width: W, height: H } = this.plan;
    const halfDiag = Math.hypot(W, H) / 2;
    const ws = 512 * 2 ** ((a.zoom + b.zoom) / 2);
    const [ax, ay] = mercator([a.lon, a.lat]);
    const [bx, by] = mercator([nearestLon(b.lon, a.lon), b.lat]);
    const pan = Math.hypot(bx - ax, by - ay) * ws;
    // A zoom moves the frame corners by halfDiag·(2^Δz − 1); pan adds on top at the far side.
    const zoom = (2 ** Math.abs(b.zoom - a.zoom) - 1) * halfDiag;
    const rot = (Math.abs(b.bearing - a.bearing) * Math.PI) / 180 * halfDiag * 0.7;
    const tilt = (Math.abs(b.pitch - a.pitch) * Math.PI) / 180 * H * 0.5;
    // Measured motion: ground points under a grid of screen positions,
    // projected by MapLibre's own transform at shutter open and close. On a
    // pitched camera the near ground (bottom of the frame) moves several times
    // faster than the centre, which the flat estimate above misses.
    const ground = this.groundMotion(a, b, this.camAt(t));
    // route head
    const coords = this.plan.route.coordinates;
    const cum = this.plan.route.cumulativeKm;
    const pa = pointAt(coords, cum, this.progressAt(t - shutterSec / 2)).pt;
    const pb = pointAt(coords, cum, this.progressAt(t + shutterSec / 2)).pt;
    const mid = this.camAt(t);
    const sa = modelProject(pa, mid, this.viewport, this.runtime.spec.camera.projection);
    const sb = modelProject(pb, mid, this.viewport, this.runtime.spec.camera.projection);
    const head = sa.visible && sb.visible ? Math.hypot(sb.x - sa.x, sb.y - sa.y) : 0;
    return Math.max(ground, pan + zoom, rot, tilt, head);
  }

  private groundMotion(a: Cam, b: Cam, mid: Cam): number {
    const map = this.map;
    const { width: W, height: H } = this.plan;
    const jump = (c: Cam) => map.jumpTo({ center: [wrapLon(c.lon), c.lat], zoom: c.zoom, bearing: c.bearing, pitch: c.pitch, roll: c.roll } as Parameters<MlMap['jumpTo']>[0]);
    jump(mid);
    const pts: { p: ReturnType<MlMap['unproject']>; x: number; y: number }[] = [];
    for (const fy of GRID) for (const fx of GRID) {
      const x = fx * W, y = fy * H;
      const p = map.unproject([x, y]);
      const back = map.project(p);
      // Skip sky and off-globe positions, where unproject does not land under the pixel.
      if (Math.hypot(back.x - x, back.y - y) < 2) pts.push({ p, x, y });
    }
    jump(a);
    const pa = pts.map((q) => map.project(q.p));
    jump(b);
    const pb = pts.map((q) => map.project(q.p));
    let m = 0;
    for (let i = 0; i < pts.length; i++) m = Math.max(m, Math.hypot(pb[i].x - pa[i].x, pb[i].y - pa[i].y));
    return m;
  }

  private projector(cam: Cam): { project: Projector; projectRaised: (p: LngLat, alt: number) => { x: number; y: number; visible: boolean } } {
    const map = this.map;
    const centreLon = map.getCenter().lng;
    const mode = this.runtime.spec.camera.projection;
    const vp = this.viewport;
    const project: Projector = (p) => {
      const s = map.project([nearestLon(p[0], centreLon), p[1]]);
      const vis = modelProject(p, cam, vp, mode).visible;
      return { x: s.x, y: s.y, visible: vis };
    };
    const projectRaised = (p: LngLat, alt: number) => {
      const ground = map.project([nearestLon(p[0], centreLon), p[1]]);
      if (alt <= 0) return { x: ground.x, y: ground.y, visible: modelProject(p, cam, vp, mode).visible };
      const m0 = modelProject(p, cam, vp, mode);
      const m1 = modelProject(p, cam, vp, mode, alt);
      return { x: ground.x + (m1.x - m0.x), y: ground.y + (m1.y - m0.y), visible: m1.visible };
    };
    return { project, projectRaised };
  }

  private composeSample(t: number, cam: Cam, frame: number): void {
    const { plan, runtime } = this;
    const s = this.sample;
    const W = plan.width;
    const H = plan.height;
    s.save();
    s.clearRect(0, 0, W, H);
    const transparent = plan.style.background === 'transparent';
    if (!transparent) {
      if (runtime.drawBackground) runtime.drawBackground(s, plan, t, this.scale, cam.bearing);
      const grade = runtime.spec.effects.grade;
      if (grade && grade !== 'none') s.filter = grade;
      s.drawImage(this.map.getCanvas(), 0, 0, W, H);
      s.filter = 'none';
    }
    const { project, projectRaised } = this.projector(cam);
    runtime.drawOverlay({
      ctx: s,
      plan,
      spec: runtime.spec,
      project,
      projectRaised,
      t,
      routeProgress: this.progressAt(t),
      zoom: cam.zoom,
      pitch: cam.pitch,
      bearing: cam.bearing,
      scale: this.scale,
      frame,
      routeColor: plan.style.routeColor ?? runtime.spec.palette.route,
    });
    s.restore();
  }

  private async renderNow(frame: number, out: CanvasRenderingContext2D): Promise<void> {
    const { plan, runtime } = this;
    const fx = plan.effects;
    const t = frame / plan.fps;
    let shutterSec = fx.motionBlur.enabled && !this.opts.preview ? fx.motionBlur.shutter / plan.fps : 0;

    // ---- choose sub-samples (odd count, centre sample rendered last) ----
    let n = 1;
    if (shutterSec > 0) {
      const { maxSamples, pxPerSample } = fx.motionBlur;
      ({ n, shutterSec } = planBlur(this.motionPx(t, shutterSec), shutterSec, maxSamples, pxPerSample, MAX_BLUR * plan.width));
    }
    const offsets: number[] = [];
    for (let k = 0; k < n; k++) offsets.push(n === 1 ? 0 : (k + 0.5) / n - 0.5);
    offsets.sort((a, b) => Math.abs(b) - Math.abs(a)); // centre (0) last

    if (n > 1 && (!this.acc || this.acc.width !== plan.width)) this.acc = new Accumulator(plan.width, plan.height);
    this.acc?.reset();
    let centre = this.camAt(t);
    for (const o of offsets) {
      const ts = t + o * shutterSec;
      const cam = this.camAt(ts);
      // time-driven paint changes go in before the settle so they are drawn
      this.runtime.updateMap?.(this.map, plan, Math.max(0, Math.min(plan.durationSec, ts)));
      await this.setCamera(cam);
      this.composeSample(Math.max(0, Math.min(plan.durationSec, ts)), cam, frame);
      if (n > 1) this.acc!.add(this.sample);
      if (o === 0) centre = cam;
      this.stats.samples++;
    }

    // ---- resolve ----
    const W = plan.width;
    const H = plan.height;
    out.save();
    out.clearRect(0, 0, W, H);
    if (n > 1) this.acc!.resolveTo(out);
    else out.drawImage(this.sample.canvas, 0, 0);
    out.restore();

    // ---- lens ----
    if (fx.depthOfField > 0) applyDepthOfField(out, fx.depthOfField, centre.pitch, 0.58);
    if (fx.focusIn) {
      const k = 1 - ease.outCubic(clamp01(progress(t, 0, 0.5)));
      applyFocusBlur(out, k * 3.2 * this.scale);
    }
    if (fx.vignette > 0 && plan.style.background !== 'transparent') applyVignette(out, fx.vignette, runtime.labelStyle === 'cinematic' ? '0,4,12' : runtime.labelStyle === 'editorial' ? '60,45,25' : '20,30,45');

    // ---- typography (sharp: drawn once at the centre sample) ----
    const { project } = this.projector(centre);
    const hudBox = drawHud(out, plan, runtime.spec, runtime.labelStyle, t, this.progressAt(t), this.scale, true);
    if (plan.style.labels !== 'none') drawLabels(out, plan, runtime.spec, runtime.labelStyle, project, t, this.scale, hudBox ? [hudBox] : []);
    drawHud(out, plan, runtime.spec, runtime.labelStyle, t, this.progressAt(t), this.scale);

    // ---- film ----
    if (fx.grain > 0 && !this.opts.preview && plan.style.background !== 'transparent') applyGrain(out, frame, fx.grain, this.scale);
    this.stats.frames++;
    this.stats.lastDrawn = frame;
  }
}
