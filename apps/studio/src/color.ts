export type HSV = { h: number; s: number; v: number };

export function normalizeHex(value: string) {
  const hex = value.trim().replace(/^#/, '');
  if (!/^([a-f0-9]{3}|[a-f0-9]{6})$/i.test(hex)) return null;
  return '#' + (hex.length === 3 ? hex.replace(/./g, '$&$&') : hex).toUpperCase();
}

export function fromHex(value: string): HSV {
  const hex = normalizeHex(value) ?? '#FFFFFF';
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const v = Math.max(r, g, b);
  const d = v - Math.min(r, g, b);
  if (!d) return { h: 0, s: 0, v };
  const sector = v === r ? (g - b) / d : v === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return { h: (sector * 60 + 360) % 360, s: d / v, v };
}

export function toHex({ h, s, v }: HSV) {
  const channel = (offset: number) => {
    const k = (offset + h / 60) % 6;
    const n = v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
    return Math.round(n * 255).toString(16).padStart(2, '0');
  };
  return ('#' + channel(5) + channel(3) + channel(1)).toUpperCase();
}
