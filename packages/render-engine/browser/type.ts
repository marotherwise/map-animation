/**
 * Canvas typography. Arabic is shaped by the browser's text engine (HarfBuzz
 * in Chromium), drawn right-to-left, and never letter-spaced or upper-cased
 * (both would break joining). Latin text gets the theme's tracking and case.
 */
import { hasArabic } from '../../geo-engine/text.ts';
import type { FontSpec, ThemeTypography } from '../../theme-engine/types.ts';
import type { Language } from '../../animation-engine/types.ts';

export type Role = keyof ThemeTypography['en'];

export interface TextStyle {
  color: string;
  alpha?: number;
  align?: 'center' | 'left' | 'right';
  baseline?: CanvasTextBaseline;
  shadow?: { color: string; blur: number; dx?: number; dy?: number };
  halo?: { color: string; width: number };
  sizeMul?: number;
  /** Override weight (e.g. emphasis). */
  weight?: number;
}

export function fontFor(typo: ThemeTypography, role: Role, text: string): FontSpec {
  return hasArabic(text) ? typo.ar[role] : typo.en[role];
}

export function cssFont(f: FontSpec, scale: number, sizeMul = 1, weight?: number): string {
  const px = Math.round(f.size * scale * sizeMul * 10) / 10;
  return `${f.style ?? 'normal'} ${weight ?? f.weight} ${px}px "${f.family}", "Noto Sans Arabic", sans-serif`;
}

function prepare(ctx: CanvasRenderingContext2D, text: string, f: FontSpec, scale: number, st: Pick<TextStyle, 'sizeMul' | 'weight'>): { s: string; ls: number; rtl: boolean } {
  const rtl = hasArabic(text);
  ctx.font = cssFont(f, scale, st.sizeMul, st.weight);
  const s = !rtl && f.uppercase ? text.toLocaleUpperCase('en-US') : text;
  const px = f.size * scale * (st.sizeMul ?? 1);
  const ls = rtl ? 0 : (f.letterSpacing ?? 0) * px;
  ctx.letterSpacing = `${ls}px`;
  ctx.direction = rtl ? 'rtl' : 'ltr';
  return { s, ls, rtl };
}

export interface Measured {
  width: number;
  ascent: number;
  descent: number;
  height: number;
}

export function measureText(ctx: CanvasRenderingContext2D, text: string, f: FontSpec, scale: number, st: Pick<TextStyle, 'sizeMul' | 'weight'> = {}): Measured {
  ctx.save();
  const { s, ls } = prepare(ctx, text, f, scale, st);
  const m = ctx.measureText(s);
  ctx.restore();
  const px = f.size * scale * (st.sizeMul ?? 1);
  // Use font-level metrics so lines of different scripts align consistently.
  const ascent = m.fontBoundingBoxAscent ?? px * 0.8;
  const descent = m.fontBoundingBoxDescent ?? px * 0.25;
  return { width: Math.max(0, m.width - ls), ascent, descent, height: ascent + descent };
}

/** Draw text with (x, y) at the chosen alignment and alphabetic/middle baseline. */
export function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, f: FontSpec, scale: number, st: TextStyle): void {
  if (!text) return;
  ctx.save();
  const { s, ls } = prepare(ctx, text, f, scale, st);
  const align = st.align ?? 'center';
  ctx.textAlign = align;
  ctx.textBaseline = st.baseline ?? 'alphabetic';
  ctx.globalAlpha *= st.alpha ?? 1;
  // canvas letterSpacing adds trailing space after the last glyph; re-centre
  const xx = align === 'center' ? x + ls / 2 : align === 'right' && ctx.direction === 'ltr' ? x + ls : x;
  if (st.halo) {
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.strokeStyle = st.halo.color;
    ctx.lineWidth = st.halo.width;
    ctx.strokeText(s, xx, y);
  }
  if (st.shadow) {
    ctx.shadowColor = st.shadow.color;
    ctx.shadowBlur = st.shadow.blur;
    ctx.shadowOffsetX = st.shadow.dx ?? 0;
    ctx.shadowOffsetY = st.shadow.dy ?? 0;
  }
  ctx.fillStyle = st.color;
  ctx.fillText(s, xx, y);
  ctx.restore();
}

/** Primary / secondary strings for a place in the requested language mode. */
export function placeText(lang: Language, en: string, ar: string | null | undefined, subEn?: string, subAr?: string | null): { main: string; sub: string | undefined } {
  if (lang === 'en') return { main: en, sub: subEn };
  if (lang === 'ar') return { main: ar || en, sub: subAr || subEn };
  // bilingual: Arabic headline, English underneath
  return { main: ar || en, sub: ar ? en : subEn };
}

export function rgba(hex: string, a: number): string {
  if (!hex.startsWith('#')) return hex;
  const h = hex.length === 4 ? hex.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3') : hex;
  const n = parseInt(h.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
