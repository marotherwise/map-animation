import type { AnimationPlan } from '../animation-engine/types.ts';
import { arrivalTime } from '../theme-engine/overlay-kit.ts';
import { rng } from './frame-fx.ts';

/**
 * Procedural sound design for the map animation.
 *
 * Every sound is synthesized here from the plan: no samples, no network, the
 * same plan always gives the same bytes. The plan is turned into a cue sheet
 * first (`soundCues`), so each sound is tied to a picture event:
 *
 *   intro    soft low hit on the first frame (the hook)
 *   whoosh   one per camera zoom move; brightness follows speed, zoom-outs
 *            fall in pitch and push-ins rise, panned in the direction of travel
 *   pop      markers and stop labels appearing, rising on a pentatonic scale
 *   tick     the distance counter, slowing down as the route line eases in
 *   travel   a quiet bed under the route: jet air, road, steps or pencil
 *   riser    builds into the arrival, stops 35 ms short (the "breath")
 *   impact   on the frame the route reaches the destination
 *
 * The mix goes through a shared reverb, a 30 Hz high-pass, loudness
 * normalization to LOUDNESS_TARGET_LUFS (ITU-R BS.1770-4 integrated, gated)
 * and a look-ahead true-peak limiter at PEAK_CEILING_DBTP, then TPDF dither
 * to 16-bit.
 */

export const SOUND_RATE = 48_000;
/** Integrated loudness of the delivered track (ITU-R BS.1770-4, LUFS). */
export const LOUDNESS_TARGET_LUFS = -16;
/** Ceiling of the true-peak limiter (dBTP), leaves room for AAC/Opus overshoot. */
export const PEAK_CEILING_DBTP = -1.5;

const TAU = 2 * Math.PI;
const RISER_GAP = 0.035;

export type TravelStyle = 'jet' | 'road' | 'steps' | 'pencil' | 'air';

export type SoundCue =
  | { kind: 'intro'; at: number; gain: number }
  | { kind: 'whoosh'; at: number; length: number; peak: number; gain: number; rising: boolean; pan: [number, number] }
  | { kind: 'pop'; at: number; gain: number; pitch: number; pan: number }
  | { kind: 'tick'; at: number; gain: number; pan: number }
  | { kind: 'travel'; at: number; length: number; gain: number; style: TravelStyle; pan: [number, number] }
  | { kind: 'riser'; at: number; length: number; gain: number }
  | { kind: 'impact'; at: number; gain: number };

interface Voice {
  whoosh: { lo: number; hi: number; q: number; air: number; sub: number; level: number };
  travelLevel: number;
  riserHz: number;
  impact: 'boom' | 'chime' | 'stamp';
  impactLevel: number;
  popHz: number;
  wood: number;
  tickHz: number;
  bed: 'wind' | 'pad' | 'room';
  bedGain: number;
  reverb: { size: number; damp: number; wet: number };
}

/**
 * Per-theme voices. Realistic is cinematic (deep air, sub boom, long room);
 * maps is clean UI (bright whooshes, glass pops, a two-note chime on arrival);
 * vox is editorial paper (dry, wooden pops, pencil line, a rubber-stamp hit).
 */
const VOICES: Record<AnimationPlan['theme'], Voice> = {
  realistic: {
    whoosh: { lo: 160, hi: 2400, q: 0.85, air: 0.42, sub: 0.2, level: 1 }, travelLevel: 1,
    riserHz: 110, impact: 'boom', impactLevel: 0.85, popHz: 659.25, wood: 0, tickHz: 3100,
    bed: 'wind', bedGain: 0.05, reverb: { size: 0.86, damp: 0.35, wet: 0.3 },
  },
  maps: {
    whoosh: { lo: 280, hi: 4200, q: 1.1, air: 0.55, sub: 0.14, level: 1 }, travelLevel: 1,
    riserHz: 220, impact: 'chime', impactLevel: 1, popHz: 987.77, wood: 0, tickHz: 4200,
    bed: 'pad', bedGain: 0.022, reverb: { size: 0.72, damp: 0.5, wet: 0.22 },
  },
  vox: {
    whoosh: { lo: 380, hi: 3600, q: 0.7, air: 0.75, sub: 0.08, level: 0.62 }, travelLevel: 1.5,
    riserHz: 164.81, impact: 'stamp', impactLevel: 0.6, popHz: 523.25, wood: 0.8, tickHz: 2600,
    bed: 'room', bedGain: 0.03, reverb: { size: 0.45, damp: 0.62, wet: 0.1 },
  },
};

const PENTATONIC = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2, 9 / 4];

// ---------------------------------------------------------------------------
// Cue sheet
// ---------------------------------------------------------------------------

/** The plan's picture events as timed sound cues (seconds), sorted by time. */
export function soundCues(plan: AnimationPlan): SoundCue[] {
  const D = plan.durationSec;
  const rate = plan.fps * plan.camera.samplesPerFrame;
  const zoom = plan.camera.zoom;
  const progress = plan.routeProgress.values;
  const cues: SoundCue[] = [];
  const coords = plan.route.coordinates;
  const dir = Math.sign(coords[coords.length - 1][0] - coords[0][0]) || 1;
  const arrival = arrivalTime({ plan });
  const routeStart = plan.phases.route[0];

  cues.push({ kind: 'intro', at: 0, gain: 0.6 });

  // Whooshes: contiguous runs of fast zoom, one cue each.
  const speed = smooth(zoom.map((_, i) => (zoom[Math.min(zoom.length - 1, i + 1)] - zoom[Math.max(0, i - 1)]) * rate / 2), Math.round(rate * 0.06));
  const FAST = 0.35;
  let runs: { a: number; b: number; peak: number; v: number }[] = [];
  for (let i = 0; i < speed.length; i++) {
    if (Math.abs(speed[i]) < FAST) continue;
    const sign = Math.sign(speed[i]);
    let j = i, peak = i;
    while (j + 1 < speed.length && Math.sign(speed[j + 1]) === sign && Math.abs(speed[j + 1]) >= FAST * 0.6) {
      j++;
      if (Math.abs(speed[j]) > Math.abs(speed[peak])) peak = j;
    }
    runs.push({ a: i / rate, b: j / rate, peak: peak / rate, v: speed[peak] });
    i = j;
  }
  // Join runs of the same direction that are close together, keep the strongest four.
  runs = runs.reduce<typeof runs>((out, r) => {
    const last = out[out.length - 1];
    if (last && Math.sign(last.v) === Math.sign(r.v) && r.a - last.b < 0.25) {
      if (Math.abs(r.v) > Math.abs(last.v)) { last.peak = r.peak; last.v = r.v; }
      last.b = r.b;
    } else out.push({ ...r });
    return out;
  }, []);
  runs.sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
  for (const r of runs.slice(0, 4)) {
    // Real whooshes are short: 0.55-1.2 s, loudest about 60 % of the way in.
    const length = clamp(r.b - r.a + 0.3, 0.55, 1.2);
    const at = clamp(r.peak - 0.6 * length, 0, D - length);
    if (at < 0) continue;
    const rising = r.v > 0; // zooming in: pitch rises into the close-up
    cues.push({
      kind: 'whoosh', at, length, peak: clamp(r.peak, at + 0.1, at + length - 0.15),
      gain: clamp(Math.abs(r.v) / 2.4, 0.35, 1), rising,
      pan: rising ? [-0.1 * dir, 0.45 * dir] : [-0.45 * dir, 0.1 * dir],
    });
  }

  // Pops: stop crossings, then origin/destination/stop labels, then a few others.
  // Listed in order of importance; a pop within 120 ms of a more important one is dropped.
  const candidates: { at: number; gain: number; pan: number }[] = [];
  for (const leg of plan.route.legs.slice(0, -1)) {
    const fraction = plan.route.cumulativeKm[leg.endIndex] / plan.route.totalKm;
    const hit = progress.findIndex((p) => p >= fraction);
    if (hit >= 0) candidates.push({ at: hit / rate, gain: 0.8, pan: panAt(plan, coords[leg.endIndex], hit / rate) });
  }
  const major = plan.labels.filter((l) => l.kind === 'origin' || l.kind === 'destination' || l.kind === 'stop');
  const minor = plan.labels.filter((l) => l.kind !== 'origin' && l.kind !== 'destination' && l.kind !== 'stop')
    .sort((a, b) => b.priority - a.priority).slice(0, 3);
  for (const [list, gain] of [[major, 0.7], [minor, 0.35]] as const)
    for (const l of list)
      if (l.inAt > 0.04 && l.inAt < D - 0.1) candidates.push({ at: l.inAt, gain, pan: panAt(plan, l.lngLat, l.inAt) });
  const pops = candidates.filter((p) => Math.abs(p.at - arrival) >= 0.15)
    .reduce<typeof candidates>((kept, p) => kept.some((k) => Math.abs(k.at - p.at) < 0.12) ? kept : [...kept, p], [])
    .sort((a, b) => a.at - b.at);
  pops.forEach((p, note) => cues.push({ kind: 'pop', at: p.at, gain: p.gain, pitch: PENTATONIC[note % PENTATONIC.length], pan: p.pan }));

  // Counter ticks: a fixed share of the route each, so they slow down as the line eases.
  if (plan.style.showDistance && plan.route.geodesicKm > 0) {
    const STEPS = 30;
    let next = 1 / STEPS, lastTick = -1, side = 1;
    for (let i = 0; i < progress.length && progress[i] < 0.995; i++) {
      if (progress[i] < next) continue;
      const t = i / rate;
      next = Math.floor(progress[i] * STEPS + 1) / STEPS;
      if (t - lastTick < 0.065 || t > arrival - 0.2) continue;
      cues.push({ kind: 'tick', at: t, gain: 0.5, pan: 0.08 * (side = -side) });
      lastTick = t;
    }
  }

  // Travel bed under the moving line, handing over to the riser before arrival.
  if (arrival - routeStart > 0.5) {
    const style: TravelStyle = plan.theme === 'vox' ? 'pencil'
      : plan.style.travelIcon === 'plane' ? 'jet' : plan.style.travelIcon === 'car' ? 'road'
      : plan.style.travelIcon === 'walker' ? 'steps' : 'air';
    cues.push({ kind: 'travel', at: routeStart, length: arrival - routeStart, gain: 0.2, style, pan: [-0.4 * dir, 0.4 * dir] });
  }

  // Riser into the impact on the arrival frame.
  if (arrival < D - 0.05) {
    const length = clamp((arrival - routeStart) * 0.45, 0.6, 1.4);
    if (arrival - length - RISER_GAP > 0.3) cues.push({ kind: 'riser', at: arrival - length - RISER_GAP, length, gain: 0.7 });
    cues.push({ kind: 'impact', at: arrival, gain: 1 });
  }

  return cues.sort((a, b) => a.at - b.at);
}

/** Rough horizontal screen position of a point, as a stereo pan in [-0.6, 0.6]. */
function panAt(plan: AnimationPlan, lngLat: readonly number[], t: number): number {
  const c = plan.camera;
  const i = clamp(Math.round(t * plan.fps * c.samplesPerFrame), 0, c.lon.length - 1);
  const worldPx = 512 * 2 ** c.zoom[i];
  const dx = ((lngLat[0] - c.lon[i]) / 360) * worldPx;
  return clamp(dx / (plan.width / 2), -0.6, 0.6);
}

// ---------------------------------------------------------------------------
// Synthesis
// ---------------------------------------------------------------------------

/** Interleaved stereo PCM16 at SOUND_RATE, exactly the video's length. */
export function synthesizeSound(plan: AnimationPlan): Int16Array<ArrayBuffer> {
  const { left, right } = mixSound(plan);
  return toPcm16(left, right, seedOf(plan) ^ 0x5eed);
}

/** The mastered mix as float channels (exported for tests and measurement). */
export function mixSound(plan: AnimationPlan, opts: { only?: SoundCue['kind'][]; raw?: boolean } = {}): { left: Float32Array; right: Float32Array; cues: SoundCue[] } {
  const { only, raw } = opts;
  const count = Math.round((plan.durationInFrames * SOUND_RATE) / plan.fps);
  const voice = VOICES[plan.theme];
  const bus = new Bus(count);
  const cues = soundCues(plan).filter((c) => !only || only.includes(c.kind));
  const seed = seedOf(plan);
  cues.forEach((cue, n) => {
    const r = rng(seed + 7919 * (n + 1));
    switch (cue.kind) {
      case 'intro': return intro(bus, cue, voice, r);
      case 'whoosh': return whoosh(bus, cue, voice, r);
      case 'pop': return pop(bus, cue, voice, r);
      case 'tick': return tick(bus, cue, voice, r);
      case 'travel': return travel(bus, cue, voice, r, plan);
      case 'riser': return riser(bus, cue, voice, r);
      case 'impact': return impact(bus, cue, voice, r);
    }
  });
  if (!only) bed(bus, voice, rng(seed + 31), count);
  const { left, right } = bus.render(voice.reverb);
  if (!raw) master(left, right);
  return { left, right, cues };
}

function seedOf(plan: AnimationPlan): number {
  return (0x45be + plan.places[0].geonameId * 31 + plan.places[plan.places.length - 1].geonameId) >>> 0;
}

/** Dry stereo bus plus a mono reverb send. */
class Bus {
  left: Float32Array;
  right: Float32Array;
  send: Float32Array;
  constructor(readonly count: number) {
    this.left = new Float32Array(count);
    this.right = new Float32Array(count);
    this.send = new Float32Array(count);
  }
  /** Equal-power pan in [-1, 1]. */
  add(i: number, v: number, pan: number, send: number) {
    if (i < 0 || i >= this.count) return;
    const a = (clamp(pan, -1, 1) + 1) * (Math.PI / 4);
    this.left[i] += v * Math.cos(a);
    this.right[i] += v * Math.sin(a);
    this.send[i] += v * send;
  }
  render(room: Voice['reverb']) {
    const wet = freeverb(this.send, room.size, room.damp);
    for (let i = 0; i < this.count; i++) {
      this.left[i] += wet.left[i] * room.wet;
      this.right[i] += wet.right[i] * room.wet;
    }
    return { left: this.left, right: this.right };
  }
}

/** Zavalishin TPT state-variable filter: stable under per-sample modulation. */
class Svf {
  private ic1 = 0;
  private ic2 = 0;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private k = 1;
  low = 0;
  band = 0;
  high = 0;
  constructor(fc = 1000, q = 0.707) { this.set(fc, q); }
  set(fc: number, q: number) {
    const g = Math.tan((Math.PI * clamp(fc, 10, SOUND_RATE * 0.45)) / SOUND_RATE);
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }
  run(x: number) {
    const v3 = x - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    this.low = v2;
    this.band = this.k * v1; // unity gain at the centre frequency
    this.high = x - this.k * v1 - v2;
    return this;
  }
}

/** Paul Kellet's economy pink noise, about ±1. */
function pinkNoise(r: () => number) {
  let b0 = 0, b1 = 0, b2 = 0;
  return () => {
    const w = r() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    return (b0 + b1 + b2 + w * 0.1848) * 0.25;
  };
}

const white = (r: () => number) => () => r() * 2 - 1;

function intro(bus: Bus, cue: Extract<SoundCue, { kind: 'intro' }>, v: Voice, r: () => number) {
  const n = Math.round(0.9 * SOUND_RATE);
  const noise = pinkNoise(r);
  const lp = new Svf(1800, 0.7);
  let phase = 0;
  for (let k = 0; k < n; k++) {
    const t = k / SOUND_RATE;
    phase += (TAU * (44 + 34 * Math.exp(-t / 0.07))) / SOUND_RATE;
    const att = Math.min(1, t / 0.004);
    // The second harmonic lets phone speakers, which cannot play the sub, still hear the hit.
    const sub = (Math.sin(phase) + 0.4 * Math.sin(2 * phase)) * Math.exp(-t / 0.3) * (0.45 + v.whoosh.sub);
    lp.set(300 + 2200 * Math.exp(-t / 0.05), 0.7);
    const air = lp.run(noise()).low * Math.exp(-t / 0.12) * 0.9;
    bus.add(Math.round(cue.at * SOUND_RATE) + k, cue.gain * att * (sub + air), 0, 0.35);
  }
}

function whoosh(bus: Bus, cue: Extract<SoundCue, { kind: 'whoosh' }>, v: Voice, r: () => number) {
  const start = Math.round(cue.at * SOUND_RATE);
  const n = Math.round(cue.length * SOUND_RATE);
  const pk = clamp((cue.peak - cue.at) / cue.length, 0.2, 0.85);
  const pink = pinkNoise(r), hiss = white(r);
  const body = new Svf(v.whoosh.lo, v.whoosh.q), air = new Svf(2000, 0.6), air2 = new Svf(2000, 0.6);
  const { lo, hi } = v.whoosh;
  let phase = 0;
  for (let k = 0; k < n; k++) {
    const x = k / n;
    // Slow build, faster fall: the shape of something passing close by.
    const env = x < pk ? Math.pow((1 - Math.cos((Math.PI * x) / pk)) / 2, 1.4)
      : Math.exp(-((x - pk) / (1 - pk)) * 3.6) * (1 - Math.pow((x - pk) / (1 - pk), 6));
    // Brightness follows loudness (the Doppler pass-by), tilted by direction.
    const tilt = cue.rising ? x : 1 - x;
    const fc = lo * Math.pow(hi / lo, 0.8 * env + 0.2 * tilt);
    if ((k & 15) === 0) {
      body.set(fc, v.whoosh.q);
      air.set(fc * 2.2, 0.6);
      air2.set(fc * 2.6, 0.6);
    }
    const s = pink();
    const b = body.run(s).band;
    const h1 = air.run(hiss()).high, h2 = air2.run(hiss()).high;
    phase += (TAU * (48 + 40 * env)) / SOUND_RATE;
    const sub = Math.sin(phase) * v.whoosh.sub * env * env;
    const pan = cue.pan[0] + (cue.pan[1] - cue.pan[0]) * smoothstep(x);
    const airEnv = v.whoosh.air * Math.pow(env, 1.8) * 0.3;
    const level = cue.gain * v.whoosh.level;
    const g = level * env;
    // Shared body and sub, decorrelated air on each side for width.
    bus.add(start + k, g * b * 0.8 + level * sub * 0.6, pan, 0.28);
    bus.add(start + k, level * airEnv * h1, pan - 0.35, 0.12);
    bus.add(start + k, level * airEnv * h2, pan + 0.35, 0.12);
  }
}

function pop(bus: Bus, cue: Extract<SoundCue, { kind: 'pop' }>, v: Voice, r: () => number) {
  const start = Math.round(cue.at * SOUND_RATE);
  const n = Math.round(0.22 * SOUND_RATE);
  const f0 = v.popHz * cue.pitch;
  const hiss = white(r);
  const knock = new Svf(f0 * 1.6, 6), click = new Svf(4000, 0.7);
  let phase = 0;
  for (let k = 0; k < n; k++) {
    const t = k / SOUND_RATE;
    // A quick downward glide reads as a bubble "pop" rather than a beep.
    phase += (TAU * f0 * (1 + 0.8 * Math.exp(-t / 0.011))) / SOUND_RATE;
    const att = Math.min(1, t / 0.0012);
    const tone = (Math.sin(phase) + 0.18 * Math.sin(2 * phase) * Math.exp(-t / 0.02)) * Math.exp(-t / (v.wood ? 0.03 : 0.05));
    const noise = hiss();
    const wood = v.wood * knock.run(noise).band * Math.exp(-t / 0.025) * 2.2;
    const tick = click.run(noise).high * Math.exp(-t / 0.0015) * 0.5;
    bus.add(start + k, cue.gain * att * (0.7 * tone + wood + tick), cue.pan, 0.22);
  }
}

function tick(bus: Bus, cue: Extract<SoundCue, { kind: 'tick' }>, v: Voice, r: () => number) {
  const start = Math.round(cue.at * SOUND_RATE);
  const n = Math.round(0.03 * SOUND_RATE);
  const hiss = white(r);
  const hp = new Svf(5000, 0.7);
  for (let k = 0; k < n; k++) {
    const t = k / SOUND_RATE;
    const tone = Math.sin(TAU * v.tickHz * t) * Math.exp(-t / 0.004);
    const snap = hp.run(hiss()).high * Math.exp(-t / 0.0009);
    bus.add(start + k, cue.gain * Math.min(1, t / 0.0004) * (0.45 * tone + 0.6 * snap), cue.pan, 0.04);
  }
}

function travel(bus: Bus, cue: Extract<SoundCue, { kind: 'travel' }>, v: Voice, r: () => number, plan: AnimationPlan) {
  const start = Math.round(cue.at * SOUND_RATE);
  const n = Math.round(cue.length * SOUND_RATE);
  const rate = plan.fps * plan.camera.samplesPerFrame;
  const prog = plan.routeProgress.values;
  // Normalized speed of the route head drives intensity and brightness.
  const vel = smooth(prog.map((_, i) => Math.max(0, prog[Math.min(prog.length - 1, i + 1)] - prog[i]) * rate), Math.round(rate * 0.1));
  const maxVel = Math.max(1e-6, ...vel);
  const pink = pinkNoise(r), hiss = white(r);
  const a = new Svf(800, 0.6), b = new Svf(3000, 0.7), c = new Svf(120, 0.7);
  let grain = 0, grainTarget = 0, stepPhase = 0;
  for (let k = 0; k < n; k++) {
    const t = cue.at + k / SOUND_RATE;
    const x = k / n;
    const idx = clamp(Math.floor(t * rate), 0, vel.length - 1);
    const s = vel[idx] / maxVel;
    const fade = Math.min(1, x / 0.15) * Math.min(1, (1 - x) / 0.3);
    const pan = cue.pan[0] + (cue.pan[1] - cue.pan[0]) * prog[idx];
    let y = 0;
    if ((k & 31) === 0) {
      if (cue.style === 'jet' || cue.style === 'air') { a.set(500 + 1100 * s, 0.6); b.set(3200 + 2500 * s, 0.7); }
      else if (cue.style === 'road') { a.set(180 + 160 * s, 0.8); b.set(1400, 1.2); }
      else if (cue.style === 'pencil') { a.set(2600 + 1200 * s, 1.4); b.set(5200, 0.8); }
      else { a.set(220, 0.9); b.set(2000, 1); }
    }
    const p = pink(), w = hiss();
    switch (cue.style) {
      case 'jet':
        y = 0.9 * a.run(p).band + 0.35 * b.run(w).high + 0.3 * c.run(p).low;
        break;
      case 'air':
        y = 0.7 * a.run(p).band + 0.2 * b.run(w).high;
        break;
      case 'road': {
        const am = 0.8 + 0.2 * Math.sin(TAU * 7.3 * t);
        y = am * (1.1 * a.run(p).band + 0.15 * b.run(w).band + 0.8 * c.run(p).low);
        break;
      }
      case 'steps': {
        stepPhase += (2.6 + 1.4 * s) / SOUND_RATE;
        const f = stepPhase % 1;
        y = 1.6 * a.run(p).band * Math.exp(-f / 0.05) + 0.1 * b.run(w).band;
        break;
      }
      case 'pencil': {
        // Graphite on paper: bright noise in short, uneven strokes.
        if (r() < 11 / SOUND_RATE) grainTarget = 0.35 + 0.65 * r();
        grain += (grainTarget - grain) * 0.002;
        const stroke = 0.55 + 0.45 * Math.abs(Math.sin(TAU * 8.5 * t + 3 * grain));
        y = (0.9 * a.run(w).band + 0.25 * b.run(w).high) * stroke * grain;
        break;
      }
    }
    bus.add(start + k, cue.gain * v.travelLevel * fade * (0.25 + 0.75 * s) * y, pan, 0.15);
  }
}

function riser(bus: Bus, cue: Extract<SoundCue, { kind: 'riser' }>, v: Voice, r: () => number) {
  const start = Math.round(cue.at * SOUND_RATE);
  const n = Math.round(cue.length * SOUND_RATE);
  const pink = pinkNoise(r);
  const bp = new Svf(400, 0.8);
  let pl = 0, pr = 0;
  for (let k = 0; k < n; k++) {
    const x = k / n;
    const env = Math.pow(x, 2.4) * Math.min(1, (n - k) / (0.004 * SOUND_RATE));
    if ((k & 15) === 0) bp.set(350 * Math.pow(6500 / 350, Math.pow(x, 1.3)), 0.8 + 2.2 * x);
    const noise = bp.run(pink()).band * 1.4;
    // An octave glide, detuned slightly left and right for width.
    const f = v.riserHz * Math.pow(2, x);
    pl += (TAU * f * 0.996) / SOUND_RATE;
    pr += (TAU * f * 1.004) / SOUND_RATE;
    const trem = 1 - 0.35 * x * (0.5 + 0.5 * Math.sin(TAU * (5 + 17 * x) * (k / SOUND_RATE)));
    const tone = (s: number) => Math.sin(s) + 0.45 * Math.sin(2 * s) + 0.2 * Math.sin(3 * s);
    const g = cue.gain * env * trem;
    bus.add(start + k, g * noise, 0, 0.45);
    bus.add(start + k, g * 0.22 * tone(pl), -0.5, 0.3);
    bus.add(start + k, g * 0.22 * tone(pr), 0.5, 0.3);
  }
}

function impact(bus: Bus, cue: Extract<SoundCue, { kind: 'impact' }>, v: Voice, r: () => number) {
  const start = Math.round(cue.at * SOUND_RATE);
  const n = Math.round(1.6 * SOUND_RATE);
  const pink = pinkNoise(r), hiss = white(r);
  const lp = new Svf(1200, 0.7), hp = new Svf(3000, 0.7), knock = new Svf(420, 2.2);
  const style = v.impact;
  const subGain = style === 'boom' ? 0.9 : style === 'chime' ? 0.55 : 0.65;
  const subDecay = style === 'boom' ? 0.42 : style === 'chime' ? 0.25 : 0.16;
  const send = style === 'boom' ? 0.5 : style === 'chime' ? 0.35 : 0.15;
  let phase = 0, c1 = 0, c2 = 0;
  for (let k = 0; k < n; k++) {
    const t = k / SOUND_RATE;
    const att = Math.min(1, t / 0.0015);
    phase += (TAU * (38 + 62 * Math.exp(-t / 0.05))) / SOUND_RATE;
    const sub = (Math.sin(phase) + 0.4 * Math.sin(2 * phase)) * Math.exp(-t / subDecay) * subGain;
    if ((k & 15) === 0) lp.set(150 + 1400 * Math.exp(-t / 0.08), 0.7);
    const p = pink(), w = hiss();
    const body = lp.run(p).low * Math.exp(-t / 0.1) * (style === 'stamp' ? 0.5 : 0.9);
    const click = hp.run(w).high * Math.exp(-t / (style === 'stamp' ? 0.012 : 0.004)) * (style === 'stamp' ? 0.3 : 0.4);
    let extra = 0;
    if (style === 'boom') extra = hp.high * 0.05 * Math.exp(-t / 0.7); // a little debris air into the room
    if (style === 'stamp') extra = knock.run(p).band * Math.exp(-t / 0.05) * 1.6;
    if (style === 'chime') {
      // Two-note bell (root, then a fifth), slightly inharmonic partials.
      const f = v.popHz;
      c1 += (TAU * f) / SOUND_RATE;
      const t2 = t - 0.07;
      if (t2 > 0) c2 += (TAU * f * 1.5) / SOUND_RATE;
      const bell = (ph: number, tt: number) => tt <= 0 ? 0 : (Math.sin(ph) + 0.3 * Math.sin(2.76 * ph) * Math.exp(-tt / 0.08)) * Math.exp(-tt / 0.55) * Math.min(1, tt / 0.002);
      extra = 0.28 * bell(c1, t) + 0.24 * bell(c2, t2);
    }
    bus.add(start + k, cue.gain * v.impactLevel * att * (sub + body + click + extra), 0, send);
  }
}

function bed(bus: Bus, v: Voice, r: () => number, count: number) {
  const pink = pinkNoise(r);
  const lp = new Svf(500, 0.6), lp2 = new Svf(420, 0.6);
  const chord = [1, 5 / 4, 3 / 2, 2].map((m) => (v.riserHz * m) / 2);
  const phases = chord.map(() => r() * TAU);
  for (let k = 0; k < count; k++) {
    const t = k / SOUND_RATE;
    const fade = Math.min(1, t / 0.5) * Math.min(1, (count - k) / (0.6 * SOUND_RATE));
    let yl = 0, yr = 0;
    if (v.bed === 'wind') {
      const gust = 0.65 + 0.35 * Math.sin(TAU * 0.17 * t + 1.3);
      yl = lp.run(pink()).low * gust * 1.6;
      yr = lp2.run(pink()).low * (1.3 - gust * 0.6) * 1.6;
    } else if (v.bed === 'pad') {
      let s = 0;
      chord.forEach((f, i) => (s += Math.sin(phases[i] + TAU * f * t * (1 + 0.0015 * i)) * (1 - i * 0.18)));
      const slow = 0.7 + 0.3 * Math.sin(TAU * 0.11 * t);
      yl = lp.run(s).low * slow * 0.5;
      yr = lp2.run(s).low * (1.4 - slow) * 0.5;
    } else {
      yl = lp.run(pink()).low;
      yr = lp2.run(pink()).low;
    }
    bus.add(k, v.bedGain * fade * yl, -1, 0);
    bus.add(k, v.bedGain * fade * yr, 1, 0);
  }
}

/** Freeverb (Jezar): 8 damped combs and 4 allpasses per side, stereo spread. */
function freeverb(input: Float32Array, size: number, damp: number) {
  const scale = SOUND_RATE / 44_100;
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const alls = [556, 441, 341, 225];
  const feedback = size * 0.28 + 0.7;
  const d = damp * 0.4;
  const predelay = Math.round(0.018 * SOUND_RATE);
  const side = (spread: number) => {
    const out = new Float32Array(input.length);
    const cb = combs.map((c) => ({ buf: new Float32Array(Math.round((c + spread) * scale)), i: 0, store: 0 }));
    const ab = alls.map((a) => ({ buf: new Float32Array(Math.round((a + spread) * scale)), i: 0 }));
    for (let n = 0; n < input.length; n++) {
      const x = (n >= predelay ? input[n - predelay] : 0) * 0.015;
      let y = 0;
      for (const c of cb) {
        const o = c.buf[c.i];
        c.store = o * (1 - d) + c.store * d;
        c.buf[c.i] = x + c.store * feedback;
        if (++c.i >= c.buf.length) c.i = 0;
        y += o;
      }
      for (const a of ab) {
        const o = a.buf[a.i];
        a.buf[a.i] = y + o * 0.5;
        if (++a.i >= a.buf.length) a.i = 0;
        y = o - y;
      }
      out[n] = y * 3;
    }
    return out;
  };
  return { left: side(0), right: side(23) };
}

// ---------------------------------------------------------------------------
// Mastering
// ---------------------------------------------------------------------------

function master(left: Float32Array, right: Float32Array) {
  for (const ch of [left, right]) {
    const hp = new Svf(30, 0.707), hp2 = new Svf(30, 0.707);
    for (let i = 0; i < ch.length; i++) ch[i] = hp2.run(hp.run(ch[i]).high).high;
  }
  const dry = [Float32Array.from(left), Float32Array.from(right)];
  // Limit 0.3 dB under the ceiling: meters use other interpolation filters,
  // and the gain changing between taps moves inter-sample peaks a little.
  const ceiling = 10 ** ((PEAK_CEILING_DBTP - 0.3) / 20);
  let gain = 1;
  // Normalize, limit, then measure again: the limiter takes a little loudness away.
  for (let pass = 0; pass < 3; pass++) {
    const now = integratedLoudness(left, right);
    if (!Number.isFinite(now)) break;
    gain *= 10 ** ((LOUDNESS_TARGET_LUFS - now) / 20);
    gain = Math.min(gain, 10 ** (36 / 20));
    for (let i = 0; i < left.length; i++) {
      left[i] = dry[0][i] * gain;
      right[i] = dry[1][i] * gain;
    }
    limit(left, right, ceiling);
    if (Math.abs(integratedLoudness(left, right) - LOUDNESS_TARGET_LUFS) < 0.1) break;
  }
  // 2 ms fade in keeps the first-frame hit; 30 ms fade out avoids an end click.
  const n = left.length, fin = Math.round(0.002 * SOUND_RATE), fout = Math.round(0.03 * SOUND_RATE);
  for (let i = 0; i < n; i++) {
    const f = Math.min(1, i / fin, (n - 1 - i) / fout);
    if (f < 1) { left[i] *= f; right[i] *= f; }
  }
}

/** Look-ahead peak limiter on an oversampled (true-peak) estimate. */
function limit(left: Float32Array, right: Float32Array, ceiling: number) {
  const n = left.length;
  const W = Math.round(0.0015 * SOUND_RATE);
  const need = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = Math.max(truePeakAt(left, i), truePeakAt(right, i));
    need[i] = p > ceiling ? ceiling / p : 1;
  }
  // Minimum over the look-ahead window, then a moving average over the same
  // window: every sample's gain stays at or below what it needs.
  const held = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 1;
    for (let j = i; j <= Math.min(n - 1, i + W); j++) if (need[j] < m) m = need[j];
    held[i] = m;
  }
  const release = 1 - Math.exp(-1 / (0.08 * SOUND_RATE));
  // Before the start, hold the first value: it is already low enough for samples 0..W.
  let sum = held[0] * (W + 1), g = 1;
  for (let i = 0; i < n; i++) {
    sum += held[i] - (i > W ? held[i - W - 1] : held[0]);
    g = Math.min(sum / (W + 1), g + (1 - g) * release);
    left[i] *= g;
    right[i] *= g;
  }
}

/**
 * 4x oversampling as in ITU-R BS.1770-4 Annex 2: three interpolated points
 * between each pair of samples, from a 16-tap Hann-windowed sinc per phase.
 */
const TAPS = 8;
const PHASES = [0.25, 0.5, 0.75].map((t) => {
  const h: number[] = [];
  for (let m = -TAPS + 1; m <= TAPS; m++) {
    const d = t - m;
    const sinc = Math.sin(Math.PI * d) / (Math.PI * d);
    h.push(sinc * 0.5 * (1 + Math.cos((Math.PI * d) / TAPS)));
  }
  const sum = h.reduce((a, b) => a + b, 0);
  return h.map((v) => v / sum);
});

/** Largest of the sample and the three interpolated points before it. */
function truePeakAt(x: Float32Array, i: number): number {
  let peak = Math.abs(x[i]);
  if (i < TAPS || i + TAPS > x.length) return peak;
  const base = i - 1 - TAPS + 1;
  for (const h of PHASES) {
    let y = 0;
    for (let k = 0; k < h.length; k++) y += h[k] * x[base + k];
    if (Math.abs(y) > peak) peak = Math.abs(y);
  }
  return peak;
}

/** Highest true-peak estimate of a channel (linear), for tests. */
export function truePeak(x: Float32Array): number {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, truePeakAt(x, i));
  return m;
}

/**
 * Integrated loudness (LUFS) per ITU-R BS.1770-4 at 48 kHz: K-weighting,
 * 400 ms blocks with 75 % overlap, -70 LUFS absolute and -10 LU relative gates.
 */
export function integratedLoudness(left: Float32Array, right: Float32Array): number {
  const block = Math.round(0.4 * SOUND_RATE), step = Math.round(0.1 * SOUND_RATE);
  if (left.length < block) return -Infinity;
  const power = [left, right].map((ch) => {
    const y = kWeight(ch);
    const sq = new Float64Array(y.length + 1);
    for (let i = 0; i < y.length; i++) sq[i + 1] = sq[i] + y[i] * y[i];
    return sq;
  });
  const z: number[] = [];
  for (let s = 0; s + block <= left.length; s += step)
    z.push(power.reduce((acc, sq) => acc + (sq[s + block] - sq[s]) / block, 0));
  const lufs = (p: number) => -0.691 + 10 * Math.log10(p);
  const abs = z.filter((p) => lufs(p) > -70);
  if (!abs.length) return -Infinity;
  const rel = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((p) => lufs(p) > rel);
  return lufs(gated.reduce((a, b) => a + b, 0) / gated.length);
}

function kWeight(x: Float32Array): Float64Array {
  const stage = (inp: ArrayLike<number>, b: number[], a: number[]) => {
    const out = new Float64Array(inp.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < inp.length; i++) {
      const x0 = inp[i];
      const y0 = b[0] * x0 + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
      out[i] = y0;
    }
    return out;
  };
  const shelf = stage(x, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]);
  return stage(shelf, [1, -2, 1], [1, -1.99004745483398, 0.99007225036621]);
}

/** Float to 16-bit with TPDF dither; exact digital silence stays silent. */
function toPcm16(left: Float32Array, right: Float32Array, seed: number): Int16Array<ArrayBuffer> {
  const r = rng(seed);
  const pcm = new Int16Array(left.length * 2);
  for (let i = 0; i < left.length; i++) {
    for (let c = 0; c < 2; c++) {
      const v = (c === 0 ? left : right)[i];
      const dither = r() - r();
      pcm[2 * i + c] = v === 0 ? 0 : clamp(Math.round(v * 32767 + dither), -32768, 32767);
    }
  }
  return pcm;
}

// ---------------------------------------------------------------------------

function clamp(v: number, a: number, b: number) {
  return v < a ? a : v > b ? b : v;
}

function smoothstep(x: number) {
  return x * x * (3 - 2 * x);
}

/** Centered moving average. */
function smooth(values: number[], radius: number): number[] {
  if (radius < 1) return values.slice();
  const out = new Array<number>(values.length);
  for (let i = 0; i < values.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) { s += values[j]; n++; }
    out[i] = s / n;
  }
  return out;
}

/** RIFF/WAVE PCM16 for FFmpeg input and the live player. */
export function soundWav(samples: Int16Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.byteLength);
  const header = new DataView(bytes.buffer);
  const tag = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
  tag(0, 'RIFF');
  header.setUint32(4, bytes.length - 8, true);
  tag(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 2, true);
  header.setUint32(24, SOUND_RATE, true);
  header.setUint32(28, SOUND_RATE * 4, true);
  header.setUint16(32, 4, true);
  header.setUint16(34, 16, true);
  tag(36, 'data');
  header.setUint32(40, samples.byteLength, true);
  new Int16Array(bytes.buffer, 44).set(samples);
  return bytes;
}
