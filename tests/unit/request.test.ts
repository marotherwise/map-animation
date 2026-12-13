import { describe, expect, it } from 'vitest';
import { validateRequest } from '../../packages/animation-engine/request.ts';
import { EXIT, errorPayload, exitCodeFor } from '../../apps/cli/exit-codes.ts';
import { PlanError } from '../../packages/animation-engine/planner.ts';
import { CityLookupError } from '../../packages/geo-engine/city-search.ts';
import { OfflineViolationError } from '../../packages/data-manager/offline.ts';
import { planAnimation } from '../../packages/animation-engine/planner.ts';
import { readFileSync } from 'node:fs';

describe('request validation', () => {
  it('accepts a minimal request', () => {
    const v = validateRequest({ from: 'Jeddah', to: 'Istanbul' });
    expect(v.ok).toBe(true);
    expect(v.request.from).toBe('Jeddah');
  });

  it('accepts aliases used on the command line and in batch files', () => {
    const v = validateRequest({ from: 'A', to: 'B', aspect: '16:9', lang: 'en', stops: ['C'] });
    expect(v.ok).toBe(true);
    expect(v.request.aspectRatio).toBe('16:9');
    expect(v.request.language).toBe('en');
    expect(v.request.via).toEqual(['C']);
  });

  it('reports every problem at once', () => {
    const v = validateRequest({ to: '', theme: 'neon', fps: 50, colour: 'red' });
    expect(v.ok).toBe(false);
    expect(v.problems.length).toBeGreaterThanOrEqual(4);
    expect(v.problems.join('\n')).toMatch(/from/);
    expect(v.problems.join('\n')).toMatch(/theme/);
    expect(v.problems.join('\n')).toMatch(/unknown field "colour"/);
  });

  it('rejects non-objects', () => {
    expect(validateRequest(null).ok).toBe(false);
    expect(validateRequest(['Jeddah', 'Istanbul']).ok).toBe(false);
  });

  it('bounds the duration', () => {
    expect(validateRequest({ from: 'A', to: 'B', duration: 6 }).ok).toBe(true);
    expect(validateRequest({ from: 'A', to: 'B', duration: 0.5 }).ok).toBe(false);
    expect(validateRequest({ from: 'A', to: 'B', duration: 9999 }).ok).toBe(false);
  });
});

describe('exit codes', () => {
  it('maps errors to documented exit codes', () => {
    expect(exitCodeFor(new CityLookupError('CITY_NOT_FOUND', 'x'))).toBe(EXIT.CITY_NOT_FOUND);
    expect(exitCodeFor(new CityLookupError('CITY_AMBIGUOUS', 'x'))).toBe(EXIT.CITY_AMBIGUOUS);
    expect(exitCodeFor(new PlanError('SAME_PLACE', 'x'))).toBe(EXIT.USAGE);
    expect(exitCodeFor(new PlanError('DATA_MISSING', 'x'))).toBe(EXIT.DATA_MISSING);
    expect(exitCodeFor(new OfflineViolationError('x'))).toBe(EXIT.OFFLINE_VIOLATION);
    expect(exitCodeFor(new Error('boom'))).toBe(EXIT.ERROR);
  });

  it('builds structured payloads with hints and candidates', () => {
    const p = errorPayload(new CityLookupError('CITY_NOT_FOUND', 'No city "Xyz"'));
    expect(p.code).toBe('CITY_NOT_FOUND');
    expect(p.hint).toBeTruthy();
  });
});

describe('attribution', () => {
  it.each(['realistic', 'maps', 'vox'] as const)('%s credits every data set it draws', async (theme) => {
    const plan = await planAnimation({ from: 'Amman', to: 'Aqaba', theme });
    const runtime = readFileSync(`themes/${theme}/runtime.ts`, 'utf8');
    expect(plan.style.attribution).toMatch(/GeoNames/);
    if (runtime.includes('tiles/osm')) expect(plan.style.attribution).toMatch(/OpenStreetMap contributors/);
    if (runtime.includes('tiles/raster')) expect(plan.style.attribution).toMatch(/NASA Blue Marble/);
  });

  it('can be switched off on screen but stays in the sources list', async () => {
    const plan = await planAnimation({ from: 'Amman', to: 'Aqaba', theme: 'maps', attribution: false });
    expect(plan.style.attribution).toBeNull();
    expect(plan.sources.join(' ')).toMatch(/OpenStreetMap|ODbL/);
  });
});
