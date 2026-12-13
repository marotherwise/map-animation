import { describe, expect, it } from 'vitest';
import { planAnimation } from '../../packages/animation-engine/planner.ts';
import { validateRequest } from '../../packages/animation-engine/request.ts';
import {
  LOUDNESS_TARGET_LUFS, PEAK_CEILING_DBTP, SOUND_RATE,
  integratedLoudness, mixSound, soundCues, synthesizeSound, truePeak,
} from '../../packages/effects/sound-design.ts';
import { arrivalTime } from '../../packages/theme-engine/overlay-kit.ts';

it('keeps silent project IDs stable and distinguishes an audible video', async () => {
  const request = { from: 'Jeddah', to: 'Istanbul' };
  const silent = await planAnimation(request);
  expect((await planAnimation({ ...request, soundDesign: false })).id).toBe(silent.id);
  expect(validateRequest({ ...request, soundDesign: 'loud' }).ok).toBe(false);
  const audible = await planAnimation({ ...request, soundDesign: true });
  expect(audible.id).not.toBe(silent.id);
  expect((await planAnimation({ ...request, soundDesign: true, format: 'png-sequence' })).effects.soundDesign).toBeUndefined();
});

describe('cue sheet', () => {
  it('ties every cue to a picture event', async () => {
    const plan = await planAnimation({ from: 'Jeddah', via: ['Amman'], to: 'Istanbul', soundDesign: true });
    const cues = soundCues(plan);
    const arrival = arrivalTime({ plan });
    const rate = plan.fps * plan.camera.samplesPerFrame;

    expect(cues.map((c) => c.at)).toEqual([...cues.map((c) => c.at)].sort((a, b) => a - b));
    for (const c of cues) expect(c.at).toBeGreaterThanOrEqual(0);
    for (const c of cues) expect(c.at + ('length' in c ? c.length : 0)).toBeLessThanOrEqual(plan.durationSec + 1e-9);

    // The impact lands on the arrival frame; the riser stops just short of it.
    const impact = cues.find((c) => c.kind === 'impact')!;
    expect(impact.at).toBe(arrival);
    const riser = cues.find((c) => c.kind === 'riser')!;
    const gap = impact.at - (riser.at + riser.length);
    expect(gap).toBeGreaterThan(0.02);
    expect(gap).toBeLessThan(0.06);

    // A pull-out whoosh falls in pitch; it is short, as whooshes are.
    const whooshes = cues.filter((c) => c.kind === 'whoosh');
    expect(whooshes.length).toBeGreaterThanOrEqual(1);
    expect(whooshes.some((w) => !w.rising && w.peak > plan.phases.zoomOut[0] && w.peak < plan.phases.zoomOut[1])).toBe(true);
    for (const w of whooshes) {
      expect(w.length).toBeLessThanOrEqual(1.2);
      expect(w.peak).toBeGreaterThan(w.at);
      expect(w.peak).toBeLessThan(w.at + w.length);
    }

    // A pop on the frame the line passes the stop.
    const leg = plan.route.legs[0];
    const hit = plan.routeProgress.values.findIndex((p) => p >= plan.route.cumulativeKm[leg.endIndex] / plan.route.totalKm);
    expect(cues.some((c) => c.kind === 'pop' && Math.abs(c.at - hit / rate) < 1e-9)).toBe(true);
    // Pops never pile up.
    const pops = cues.filter((c) => c.kind === 'pop').map((c) => c.at);
    for (let i = 1; i < pops.length; i++) expect(pops[i] - pops[i - 1]).toBeGreaterThanOrEqual(0.12);
  });

  it('ticks only with the distance counter, and slows them as the line eases', async () => {
    const on = soundCues(await planAnimation({ from: 'Jeddah', to: 'Istanbul', soundDesign: true }));
    const off = soundCues(await planAnimation({ from: 'Jeddah', to: 'Istanbul', soundDesign: true, showDistance: false }));
    const ticks = on.filter((c) => c.kind === 'tick').map((c) => c.at);
    expect(ticks.length).toBeGreaterThan(5);
    expect(off.some((c) => c.kind === 'tick')).toBe(false);
    for (let i = 1; i < ticks.length; i++) expect(ticks[i] - ticks[i - 1]).toBeGreaterThanOrEqual(0.065 - 1e-9);
  });

  it('gives each theme its own voice', async () => {
    const plans = await Promise.all((['realistic', 'maps', 'vox'] as const).map((theme) => planAnimation({ from: 'Jeddah', to: 'Istanbul', theme, soundDesign: true, duration: 3 })));
    const travel = plans.map((p) => soundCues(p).find((c) => c.kind === 'travel'));
    expect(travel[2]?.kind === 'travel' && travel[2].style).toBe('pencil');
    const [a, b] = plans.map((p) => synthesizeSound(p));
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(false);
  });
});

describe('master', () => {
  it('renders deterministic stereo to the exact frame duration', async () => {
    const plan = await planAnimation({ from: 'Jeddah', via: ['Amman'], to: 'Istanbul', fps: 24, duration: 2.13, soundDesign: true });
    const samples = synthesizeSound(plan);
    expect(samples.length).toBe(plan.durationInFrames * SOUND_RATE * 2 / plan.fps);
    expect(Buffer.from(samples.buffer).equals(Buffer.from(synthesizeSound(plan).buffer))).toBe(true);
    expect(samples[0]).toBe(0);
    expect(samples.at(-1)).toBe(0);
  });

  it(`normalizes to ${LOUDNESS_TARGET_LUFS} LUFS under a ${PEAK_CEILING_DBTP} dBTP ceiling`, async () => {
    for (const theme of ['realistic', 'maps', 'vox'] as const) {
      const plan = await planAnimation({ from: 'Riyadh', to: 'Dubai', theme, soundDesign: true });
      const { left, right } = mixSound(plan);
      expect(Math.abs(integratedLoudness(left, right) - LOUDNESS_TARGET_LUFS)).toBeLessThan(0.3);
      const peak = 20 * Math.log10(Math.max(truePeak(left), truePeak(right)));
      expect(peak).toBeLessThanOrEqual(PEAK_CEILING_DBTP + 0.01);
    }
  });

  it('measures loudness as ITU-R BS.1770 specifies', () => {
    // A 997 Hz sine at 0 dBFS in one channel reads -3.01 LKFS.
    const n = SOUND_RATE * 2;
    const left = new Float32Array(n).map((_, i) => Math.sin(2 * Math.PI * 997 * i / SOUND_RATE));
    expect(integratedLoudness(left, new Float32Array(n))).toBeCloseTo(-3.01, 1);
    expect(integratedLoudness(new Float32Array(n), new Float32Array(n))).toBe(-Infinity);
  });
});
