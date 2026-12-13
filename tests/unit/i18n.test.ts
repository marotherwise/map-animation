import { describe, expect, it } from 'vitest';
import { DICTS, translateNote } from '../../apps/studio/src/i18n.ts';
import { planAnimation } from '../../packages/animation-engine/planner.ts';
import { hasArabic } from '../../packages/geo-engine/text.ts';

describe('studio translations', () => {
  it('has the same keys in Arabic and English', () => {
    const keys = (o: object, p = ''): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? keys(v, `${p}${k}.`) : [`${p}${k}`]));
    expect(keys(DICTS.ar).sort()).toEqual(keys(DICTS.en).sort());
  });

  it('translates every note the planner writes for the mandatory routes', async () => {
    const notes = new Set<string>();
    for (const [from, to, theme] of [
      ['Jeddah', 'Makkah', 'realistic'],
      ['London', 'Paris', 'maps'],
      ['Amman', 'Aqaba', 'vox'],
      ['Anchorage', 'Moscow', 'maps'],
    ] as const) {
      const plan = await planAnimation({ from, to, theme, clouds: true, terrain: true });
      for (const w of plan.warnings) notes.add(w);
      notes.add(plan.route.disclaimer);
    }
    const straight = await planAnimation({ from: 'Riyadh', to: 'Dubai', routeType: 'straight' });
    notes.add(straight.route.disclaimer);
    expect(notes.size).toBeGreaterThan(4);
    for (const n of notes) {
      const ar = translateNote(n, 'ar');
      expect(hasArabic(ar), `untranslated note: ${n}`).toBe(true);
      expect(translateNote(n, 'en')).toBe(n);
    }
  });
});
