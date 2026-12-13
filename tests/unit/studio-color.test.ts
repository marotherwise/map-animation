import { describe, expect, it } from 'vitest';
import { fromHex, normalizeHex, toHex } from '../../apps/studio/src/color.ts';

describe('studio route color', () => {
  it('accepts only complete RGB hex colors', () => {
    expect(normalizeHex(' #a0F ')).toBe('#AA00FF');
    expect(normalizeHex('94befd')).toBe('#94BEFD');
    for (const s of ['#', '1234', 'red', '#11223344', '12345g']) expect(normalizeHex(s)).toBeNull();
  });

  it('maps the ends of the hue slider to red', () => {
    for (const h of [0, 360]) expect(toHex({ h, s: 1, v: 1 })).toBe('#FF0000');
  });

  it('preserves exact RGB values through saturation and brightness conversion', () => {
    for (const hex of ['#000000', '#FFFFFF', '#888888', '#FF0066', '#23A159', '#94BEFD', '#FFE7B8', '#010203']) {
      expect(toHex(fromHex(hex))).toBe(hex);
    }
  });
});
