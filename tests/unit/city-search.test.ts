import { describe, expect, it } from 'vitest';
import { resolveCity, searchCities, CityLookupError } from '../../packages/geo-engine/city-search.ts';

// GeoNames ids of the mandatory test cities (every displayed name is traceable to the gazetteer).
const CASES: [query: string, countryCode: string, nameEn: RegExp][] = [
  ['Jeddah', 'SA', /Jeddah/],
  ['Jedda', 'SA', /Jeddah/],
  ['جدة', 'SA', /Jeddah/],
  ['Makkah', 'SA', /Makkah|Mecca/],
  ['Mecca', 'SA', /Makkah|Mecca/],
  ['مكة المكرمة', 'SA', /Makkah|Mecca/],
  ['Madinah', 'SA', /Madinah|Medina/],
  ['Medina', 'SA', /Madinah|Medina/],
  ['المدينة المنورة', 'SA', /Madinah|Medina/],
  ['Riyadh', 'SA', /Riyadh/],
  ['Riyad', 'SA', /Riyadh/],
  ['الرياض', 'SA', /Riyadh/],
  ['Dubai', 'AE', /Dubai/],
  ['دبي', 'AE', /Dubai/],
  ['Istanbul', 'TR', /Istanbul/],
  ['Istambul', 'TR', /Istanbul/],
  ['إسطنبول', 'TR', /Istanbul/],
  ['Amman', 'JO', /Amman/],
  ['عمان', 'JO', /Amman/],
  ['Aqaba', 'JO', /Aqaba/],
  ['London', 'GB', /London/],
  ['Paris', 'FR', /Paris/],
  ['New York', 'US', /New York/],
  ['Tokyo', 'JP', /Tokyo/],
  ['Sydney', 'AU', /Sydney/],
  ['Los Angeles', 'US', /Los Angeles/],
];

describe('city search (offline GeoNames + Natural Earth gazetteer)', () => {
  for (const [q, cc, name] of CASES) {
    it(`resolves "${q}"`, () => {
      const m = resolveCity(q);
      expect(m.countryCode).toBe(cc);
      expect(m.nameEn).toMatch(name);
      expect(m.id).toBeGreaterThan(0);
    });
  }

  it('shows the accepted spelling, not the misspelling', () => {
    expect(resolveCity('Istambul').displayEn).toBe('Istanbul');
    expect(resolveCity('Jedda').displayEn).toBe('Jeddah');
  });

  it('keeps the user\'s own accepted spelling (Makkah vs Mecca)', () => {
    expect(resolveCity('Makkah').displayEn).toMatch(/Makkah/);
    expect(resolveCity('Mecca').displayEn).toMatch(/Mecca/);
  });

  it('has Arabic display names for Arabic-region cities', () => {
    expect(resolveCity('Jeddah').displayAr).toBeTruthy();
    expect(resolveCity('Istanbul').displayAr).toMatch(/سطنبول/);
  });

  it('disambiguates with a country qualifier', () => {
    expect(resolveCity('Paris, France').countryCode).toBe('FR');
    expect(resolveCity('Paris, Texas').countryCode).toBe('US');
  });

  it('accepts coordinates', () => {
    const m = resolveCity('21.4225, 39.8262');
    expect(m.matchType).toBe('coordinates');
    expect(m.lat).toBeCloseTo(21.4225, 3);
  });

  it('reports ambiguous names with candidates', () => {
    try {
      resolveCity('Springfield', { strict: true });
      expect.fail('expected CITY_AMBIGUOUS');
    } catch (e) {
      expect(e).toBeInstanceOf(CityLookupError);
      expect((e as CityLookupError).code).toBe('CITY_AMBIGUOUS');
      expect((e as CityLookupError).candidates.length).toBeGreaterThan(1);
    }
  });

  it('reports unknown names instead of guessing', () => {
    expect(() => resolveCity('Xyzzyqq')).toThrow(CityLookupError);
    try {
      resolveCity('Xyzzyqq');
    } catch (e) {
      expect((e as CityLookupError).code).toBe('CITY_NOT_FOUND');
    }
  });

  it('accepts unambiguous lon-first coordinates and rejects impossible ones', () => {
    const m = resolveCity('95, 10'); // 95 cannot be a latitude, so it is read as lon 95, lat 10
    expect(m.lon).toBeCloseTo(95);
    expect(m.lat).toBeCloseTo(10);
    expect(() => resolveCity('95, 200')).toThrow(CityLookupError);
  });

  it('ranks big cities first for prefix searches', () => {
    const hits = searchCities('Lon', 5);
    expect(hits[0].nameEn).toBe('London');
  });
});

describe('reviewed place corrections', () => {
  it('pins Dubai at the Creek, not 21 km south in the GeoNames suburbs point', async () => {
    const { resolveCity, placeCorrections } = await import('../../packages/geo-engine/city-search.ts');
    const { geodesicDistanceKm } = await import('../../packages/geo-engine/geodesy.ts');
    const dubai = resolveCity('Dubai');
    expect(dubai.id).toBe(292223);
    expect(geodesicDistanceKm([dubai.lon, dubai.lat], [55.2921, 25.2646])).toBeLessThan(0.5);
    expect(resolveCity('دبي').id).toBe(292223);
    for (const c of placeCorrections().values()) {
      expect(Math.abs(c.lngLat[0])).toBeLessThanOrEqual(180);
      expect(Math.abs(c.lngLat[1])).toBeLessThanOrEqual(90);
      expect(c.reason.length).toBeGreaterThan(20);
    }
  });
});

describe('end-point countries', () => {
  it('keeps the destination country when the city sits on a coast outside the generalised outline', async () => {
    const { planAnimation } = await import('../../packages/animation-engine/planner.ts');
    const plan = await planAnimation({ from: 'Riyadh', to: 'Dubai', theme: 'vox' });
    expect(plan.countries[0]).toMatchObject({ a3: 'SAU', role: 'origin' });
    expect(plan.countries.at(-1)).toMatchObject({ a3: 'ARE', role: 'destination' });
  });
});
