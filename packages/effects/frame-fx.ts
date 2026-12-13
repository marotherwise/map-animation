/**
 * Frame-level effects: float accumulation for temporal multisampling (motion
 * blur), deterministic film grain, vignette, depth of field and focus pulls.
 * Everything is a pure function of the frame number / time.
 */

export class Accumulator {
  private acc: Float32Array;
  private n = 0;
  constructor(public width: number, public height: number) {
    this.acc = new Float32Array(width * height * 4);
  }
  reset(): void {
    this.acc.fill(0);
    this.n = 0;
  }
  add(ctx: CanvasRenderingContext2D): void {
    const d = ctx.getImageData(0, 0, this.width, this.height).data;
    const a = this.acc;
    for (let i = 0; i < d.length; i++) a[i] += d[i];
    this.n++;
  }
  resolveTo(ctx: CanvasRenderingContext2D): void {
    const img = ctx.createImageData(this.width, this.height);
    const out = img.data;
    const a = this.acc;
    const inv = 1 / Math.max(1, this.n);
    for (let i = 0; i < out.length; i++) out[i] = a[i] * inv + 0.5;
    ctx.putImageData(img, 0, 0);
  }
}

/**
 * Motion-blur sampling for one frame. The blur is a sum of sharp copies; if
 * copies land more than `pxPerSample` apart they read as stepped ghosts (a
 * blocky, "pixelated" smear on fast zooms). So the streak is capped at what
 * the sample budget covers smoothly and at `maxBlurPx`, shortening the
 * shutter to match. Returns an odd sample count (1 = no blur).
 */
export function planBlur(motionPx: number, shutterSec: number, maxSamples: number, pxPerSample: number, maxBlurPx: number): { n: number; shutterSec: number; blurPx: number } {
  const odd = Math.max(1, maxSamples % 2 === 1 ? maxSamples : maxSamples - 1);
  const limit = Math.min(odd * pxPerSample, maxBlurPx);
  const blurPx = Math.min(motionPx, limit);
  if (motionPx > limit && motionPx > 0) shutterSec *= limit / motionPx;
  let n = Math.max(1, Math.min(odd, Math.ceil(blurPx / pxPerSample)));
  if (n % 2 === 0) n++;
  return n === 1 ? { n, shutterSec: 0, blurPx: 0 } : { n, shutterSec, blurPx };
}

/** Mulberry32 PRNG — deterministic per seed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const grainCache = new Map<number, HTMLCanvasElement>();
function grainTile(seed: number, size = 256): HTMLCanvasElement {
  const hit = grainCache.get(seed);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const r = rng(seed * 7919 + 17);
  for (let i = 0; i < size * size; i++) {
    // approx gaussian (sum of uniforms), mid-grey centred
    const g = (r() + r() + r() - 1.5) * 90 + 128;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = g;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  grainCache.set(seed, c);
  return c;
}

/** Overlay animated film grain (8 cached tiles cycled + offset per frame). */
export function applyGrain(ctx: CanvasRenderingContext2D, frame: number, amount: number, scale = 1): void {
  if (amount <= 0) return;
  const tile = grainTile(frame % 8);
  const r = rng(frame * 31 + 5);
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = Math.min(1, amount * 2.2);
  const pattern = ctx.createPattern(tile, 'repeat')!;
  const m = new DOMMatrix().translate(Math.floor(r() * 256), Math.floor(r() * 256)).scale(Math.max(1, scale), Math.max(1, scale));
  pattern.setTransform(m);
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

export function applyVignette(ctx: CanvasRenderingContext2D, amount: number, color = '0,0,0'): void {
  if (amount <= 0) return;
  const { width: w, height: h } = ctx.canvas;
  const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.hypot(w, h) * 0.62);
  g.addColorStop(0, `rgba(${color},0)`);
  g.addColorStop(1, `rgba(${color},${amount})`);
  ctx.save();
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

let scratch: HTMLCanvasElement | undefined;
function scratchCanvas(w: number, h: number): CanvasRenderingContext2D {
  if (!scratch) scratch = document.createElement('canvas');
  if (scratch.width !== w || scratch.height !== h) {
    scratch.width = w;
    scratch.height = h;
  }
  return scratch.getContext('2d')!;
}

/**
 * Tilt-shift style depth of field for pitched cameras: far (top) region gets a
 * progressive blur; the focal band around the horizon-of-interest stays sharp.
 */
export function applyDepthOfField(ctx: CanvasRenderingContext2D, strength: number, pitchDeg: number, focusY = 0.55): void {
  const amount = strength * Math.max(0, (pitchDeg - 18) / 45);
  if (amount <= 0.02) return;
  const { width: w, height: h } = ctx.canvas;
  const blurPx = Math.max(0.5, amount * 6 * (Math.min(w, h) / 1080));
  const s = scratchCanvas(w, h);
  s.clearRect(0, 0, w, h);
  s.filter = `blur(${blurPx}px)`;
  s.drawImage(ctx.canvas, 0, 0);
  s.filter = 'none';
  // mask: opaque at top, transparent from the focal band down
  s.globalCompositeOperation = 'destination-in';
  const g = s.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(Math.max(0.05, focusY - 0.35), 'rgba(0,0,0,0.65)');
  g.addColorStop(focusY - 0.12, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  s.fillStyle = g;
  s.fillRect(0, 0, w, h);
  s.globalCompositeOperation = 'source-over';
  ctx.drawImage(s.canvas, 0, 0);
}

/** Uniform blur used for rack-focus pulls at the start of a shot. */
export function applyFocusBlur(ctx: CanvasRenderingContext2D, px: number): void {
  if (px <= 0.05) return;
  const { width: w, height: h } = ctx.canvas;
  const s = scratchCanvas(w, h);
  s.clearRect(0, 0, w, h);
  s.filter = `blur(${px}px)`;
  s.drawImage(ctx.canvas, 0, 0);
  s.filter = 'none';
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(s.canvas, 0, 0);
}

/** Static deterministic star field for space backgrounds. */
export function drawStars(ctx: CanvasRenderingContext2D, seed: number, density: number, drift: number): void {
  const { width: w, height: h } = ctx.canvas;
  const r = rng(seed);
  const n = Math.round((w * h) / 9000 * density);
  ctx.save();
  for (let i = 0; i < n; i++) {
    const x = (r() * w + drift * (0.3 + r())) % w;
    const y = r() * h;
    const m = r();
    const size = m > 0.985 ? 1.6 : m > 0.9 ? 1.1 : 0.7;
    ctx.globalAlpha = 0.25 + r() * 0.6;
    ctx.fillStyle = m > 0.97 ? '#cfe0ff' : '#ffffff';
    ctx.beginPath();
    ctx.arc(x < 0 ? x + w : x, y, size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
