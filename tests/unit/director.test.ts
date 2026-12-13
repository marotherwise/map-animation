/**
 * Camera director and planner checks on every mandatory route and theme:
 * frame count, finite smooth camera, framing of origin and destination,
 * motion until the last frame, and honest distance / antimeridian handling.
 */
import { describe, expect, it } from 'vitest';
import { planAnimation, PlanError } from '../../packages/animation-engine/planner.ts';
import { sampleTrack } from '../../packages/camera-engine/director.ts';
import { project, principalPoint, screenWorldYRange, type Viewport } from '../../packages/camera-engine/projection.ts';
import { mercator } from '../../packages/geo-engine/geodesy.ts';
import { themeSpec } from '../../packages/theme-engine/registry.ts';
import type { AnimationPlan, ThemeId } from '../../packages/animation-engine/types.ts';

const ROUTES: [string, string, number][] = [
  ['Jeddah', 'Makkah', 67],
  ['Makkah', 'Madinah', 338],
  ['Riyadh', 'Dubai', 869],
  ['Jeddah', 'Istanbul', 2370],
  ['Amman', 'Aqaba', 284],
  ['London', 'Paris', 344],
  ['New York', 'Tokyo', 10873],
  ['Sydney', 'Los Angeles', 12063],
];
const THEMES: ThemeId[] = ['realistic', 'maps', 'vox'];

function vpOf(plan: AnimationPlan): Viewport {
  return { width: plan.width, height: plan.height, padding: plan.safeArea };
}

function screenOf(plan: AnimationPlan, t: number, which: 0 | -1) {
  const cam = sampleTrack(plan.camera, plan.fps, t);
  const place = plan.places[which === 0 ? 0 : plan.places.length - 1];
  return project(place.lngLat, cam, vpOf(plan), themeSpec(plan.theme).camera.projection);
}

function insideSafe(plan: AnimationPlan, s: { x: number; y: number; visible: boolean }) {
  const p = plan.safeArea;
  return s.visible && s.x >= p.left && s.x <= plan.width - p.right && s.y >= p.top && s.y <= plan.height - p.bottom;
}

describe.each(ROUTES)('%s → %s', (from, to, km) => {
  it.each(THEMES)('%s theme: plan, camera and framing', async (theme) => {
    const plan = await planAnimation({ from, to, theme, duration: 6, fps: 60, aspectRatio: '9:16' });
    // basic shape
    expect(plan.width).toBe(1080);
    expect(plan.height).toBe(1920);
    expect(plan.durationInFrames).toBe(360);
    expect(Math.abs(plan.route.geodesicKm - km) / km).toBeLessThan(0.01);
    expect(plan.places[0].geonameId).toBeGreaterThan(0);
    expect(plan.route.disclaimer.length).toBeGreaterThan(10);

    // finite, continuous camera
    const c = plan.camera;
    const spf = c.samplesPerFrame;
    for (let i = 0; i < c.zoom.length; i++) {
      expect(Number.isFinite(c.lon[i] + c.lat[i] + c.zoom[i] + c.bearing[i] + c.pitch[i] + c.roll[i])).toBe(true);
    }
    let maxDz = 0;
    let maxDb = 0;
    let maxDlon = 0;
    for (let i = spf; i < c.zoom.length; i += spf) {
      maxDz = Math.max(maxDz, Math.abs(c.zoom[i] - c.zoom[i - spf]));
      maxDb = Math.max(maxDb, Math.abs(c.bearing[i] - c.bearing[i - spf]));
      maxDlon = Math.max(maxDlon, Math.abs(c.lon[i] - c.lon[i - spf]));
    }
    expect(maxDz).toBeLessThan(0.25); // no zoom jumps between frames
    expect(maxDb).toBeLessThan(3); // no spins
    expect(maxDlon).toBeLessThan(20); // no longitude wrap jumps

    // framing: origin while establishing, destination at the end
    expect(insideSafe(plan, screenOf(plan, 0.1, 0))).toBe(true);
    expect(insideSafe(plan, screenOf(plan, plan.durationSec - 1 / 60, -1))).toBe(true);

    // the destination travels toward the frame centre during the reveal (no drift away)
    const [px, py] = principalPoint(vpOf(plan));
    const d = (t: number) => {
      const s = screenOf(plan, t, -1);
      return Math.hypot(s.x - px, s.y - py);
    };
    const r0 = plan.phases.reveal[0];
    let prev = d(r0);
    for (let t = r0 + 0.1; t < plan.durationSec; t += 0.1) {
      const now = d(t);
      expect(now).toBeLessThan(prev + 6);
      prev = now;
    }

    // motion continues to the last frame (no dead hold at the end)
    const a = sampleTrack(c, plan.fps, plan.durationSec - 0.5);
    const b = sampleTrack(c, plan.fps, plan.durationSec);
    const moved = Math.abs(a.zoom - b.zoom) + Math.abs(a.pitch - b.pitch) / 10 + Math.abs(a.bearing - b.bearing) / 10 + Math.hypot(a.lon - b.lon, a.lat - b.lat) * 10;
    expect(moved).toBeGreaterThan(0.01);

    // route progress is monotonic and completes
    const v = plan.routeProgress.values;
    for (let i = 1; i < v.length; i++) expect(v[i]).toBeGreaterThanOrEqual(v[i - 1] - 1e-9);
    expect(v[v.length - 1]).toBeCloseTo(1, 3);

    // labels carry the gazetteer names in Arabic
    expect(plan.places.every((p) => p.nameAr)).toBe(true);
  });
});

describe('planner edge cases', () => {
  it('crosses the antimeridian smoothly (Sydney → Los Angeles)', async () => {
    const plan = await planAnimation({ from: 'Sydney', to: 'Los Angeles', theme: 'realistic' });
    expect(plan.route.crossesAntimeridian).toBe(true);
    const co = plan.route.coordinates;
    for (let i = 1; i < co.length; i++) expect(Math.abs(co[i][0] - co[i - 1][0])).toBeLessThan(5);
  });

  it('refuses a route to the same place', async () => {
    await expect(planAnimation({ from: 'Jeddah', to: 'جدة' })).rejects.toMatchObject({ code: 'SAME_PLACE' });
  });

  it('plans a very short route from coordinates (Masjid al-Haram → Mina, ~6 km)', async () => {
    const plan = await planAnimation({ from: '21.4225, 39.8262', to: '21.4133, 39.8933', theme: 'maps' });
    expect(plan.route.distanceClass).toBe('local');
    expect(plan.route.geodesicKm).toBeGreaterThan(5);
    expect(plan.route.geodesicKm).toBeLessThan(9);
    // the far point is not passed off as the city itself
    expect(plan.places[1].nameEn).toMatch(/^Near /);
    expect(plan.places[1].nameAr).toMatch(/^قرب /);
  });

  it('plans multi-stop routes through every stop', async () => {
    const plan = await planAnimation({ from: 'Jeddah', to: 'Istanbul', via: ['Amman'], theme: 'vox' });
    expect(plan.places.map((p) => p.role)).toEqual(['origin', 'stop', 'destination']);
    expect(plan.route.legs.length).toBe(2);
  });

  it('plans near-antipodal routes', async () => {
    const plan = await planAnimation({ from: '0, 10', to: '0.5, -169', theme: 'realistic' });
    expect(plan.route.geodesicKm).toBeGreaterThan(19000);
  });

  it('supports every aspect ratio', async () => {
    for (const aspectRatio of ['16:9', '1:1', '4:5'] as const) {
      const plan = await planAnimation({ from: 'Riyadh', to: 'Dubai', theme: 'maps', aspectRatio });
      expect(insideSafe(plan, screenOf(plan, plan.durationSec - 1 / 60, -1))).toBe(true);
    }
  });

  it('scales the timeline with the duration', async () => {
    const plan = await planAnimation({ from: 'Amman', to: 'Aqaba', theme: 'vox', duration: 10, fps: 30 });
    expect(plan.durationInFrames).toBe(300);
    expect(plan.phases.reveal[1]).toBeCloseTo(10, 5);
  });

  it('is deterministic', async () => {
    const a = await planAnimation({ from: 'London', to: 'Paris', theme: 'maps' });
    const b = await planAnimation({ from: 'London', to: 'Paris', theme: 'maps' });
    expect(a.id).toBe(b.id);
  });

  it('never shows space beyond the Mercator world on flat themes (portrait, very long routes)', async () => {
    for (const theme of ['maps', 'vox'] as const)
      for (const [from, to] of [['New York', 'Tokyo'], ['Sydney', 'Los Angeles'], ['London', 'Auckland']]) {
        const plan = await planAnimation({ from, to, theme });
        const c = plan.camera;
        const vp = vpOf(plan);
        for (let i = 0; i < c.zoom.length; i += 2) {
          const cam = { lon: c.lon[i], lat: c.lat[i], zoom: c.zoom[i], bearing: c.bearing[i], pitch: c.pitch[i] };
          const r = screenWorldYRange(cam, vp);
          if (!r) continue;
          const y = mercator([cam.lon, cam.lat])[1];
          expect(y + r[0], `${theme} ${from} → ${to} sample ${i} top`).toBeGreaterThanOrEqual(-1e-4);
          expect(y + r[1], `${theme} ${from} → ${to} sample ${i} bottom`).toBeLessThanOrEqual(1 + 1e-4);
        }
      }
  });

  it('exposes PlanError codes', () => {
    expect(new PlanError('ROUTE_INVALID', 'x').code).toBe('ROUTE_INVALID');
  });
});
