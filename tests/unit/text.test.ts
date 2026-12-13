import { describe, expect, it } from 'vitest';
import { arabicIndicToAscii, editDistance, formatNumber, hasArabic, normalizeArabic, normalizeName, articleVariants } from '../../packages/geo-engine/text.ts';

describe('Arabic text handling', () => {
  it('detects Arabic script', () => {
    expect(hasArabic('جدة')).toBe(true);
    expect(hasArabic('Jeddah')).toBe(false);
  });

  it('unifies alef, ya, ta marbuta and hamza carriers and drops diacritics', () => {
    expect(normalizeArabic('إسطنبول')).toBe(normalizeArabic('اسطنبول'));
    expect(normalizeArabic('مكّة')).toBe(normalizeArabic('مكه'));
    expect(normalizeArabic('أبوظبي')).toBe(normalizeArabic('ابوظبى'));
  });

  it('converts Arabic-Indic digits', () => {
    expect(arabicIndicToAscii('٢١٫٤٩')).toBe('21٫49');
    expect(arabicIndicToAscii('۱۲۳')).toBe('123');
  });

  it('normalises Latin names for search', () => {
    expect(normalizeName('  São Paulo ')).toBe('sao paulo');
    expect(normalizeName('İstanbul')).toBe(normalizeName('istanbul'));
    expect(normalizeName('Al-Madinah')).toBe('al madinah');
  });

  it('strips the definite article', () => {
    expect(articleVariants(normalizeName('الرياض'))).toContain(normalizeName('رياض'));
    expect(articleVariants('al madinah')).toContain('madinah');
  });

  it('measures bounded edit distance', () => {
    expect(editDistance('istanbul', 'istambul')).toBe(1);
    expect(editDistance('jeddah', 'jedda')).toBe(1);
    expect(editDistance('abc', 'xyzxyz', 2)).toBeGreaterThan(2);
  });

  it('formats numbers with Arabic-Indic or Western digits', () => {
    expect(formatNumber(2370, 'ar', 'arab')).toBe('٢٬٣٧٠');
    expect(formatNumber(2370, 'ar', 'latn')).toBe('2,370');
    expect(formatNumber(2370, 'en')).toBe('2,370');
  });
});
