/**
 * Text normalisation for multilingual place search (Arabic + Latin scripts).
 * Runs in Node and in the browser (no dependencies).
 */

const ARABIC_DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g; // tashkeel, Quranic marks, tatweel
const LATIN_FOLD: Record<string, string> = { ı: 'i', ß: 'ss', ø: 'o', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ʻ: '', ʼ: '', '’': '', "'": '', '`': '' };

export function hasArabic(s: string): boolean {
  return /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/.test(s);
}

export function arabicIndicToAscii(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/** Canonical Arabic form: no diacritics, unified alef/ya/ta-marbuta/hamza carriers. */
export function normalizeArabic(s: string): string {
  return s
    .normalize('NFKC')
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ء/g, '');
}

/** Search key: lowercase, accent-free, punctuation-free, single-spaced. */
export function normalizeName(input: string): string {
  let s = arabicIndicToAscii(input.trim());
  if (hasArabic(s)) s = normalizeArabic(s);
  s = s
    .toLowerCase()
    .replace(/[ıßøæœłđðþʻʼ’'`]/g, (c) => LATIN_FOLD[c] ?? c)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return s;
}

/** Variants without the Arabic definite article "ال" (and Latin "al-"/"el-"). */
export function articleVariants(norm: string): string[] {
  const out = new Set<string>([norm]);
  const words = norm.split(' ');
  const stripped = words.map((w) => (w.startsWith('ال') && w.length > 3 ? w.slice(2) : w)).join(' ');
  out.add(stripped);
  out.add(norm.replace(/\b(al|el|ad|ar|as|at|az|an|ash|adh)\s+/g, ''));
  return [...out].filter(Boolean);
}

const AR_TO_LATIN: Record<string, string> = {
  ا: '', ب: 'b', ت: 't', ث: 't', ج: 'j', ح: 'h', خ: 'k', د: 'd', ذ: 'd', ر: 'r', ز: 'z', س: 's', ش: 's', ص: 's', ض: 'd', ط: 't', ظ: 'z',
  ع: '', غ: 'g', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: '', ي: '', پ: 'b', چ: 'j', ژ: 'z', گ: 'g', ک: 'k', ی: '',
};

/**
 * Cross-script consonant skeleton used as a transliteration-tolerant fallback:
 * "جدة", "Jeddah", "Jiddah" -> "jd"; "مكة", "Makkah", "Mecca" -> "mk".
 */
export function consonantSkeleton(input: string): string {
  const norm = normalizeName(input);
  let latin: string;
  if (hasArabic(norm)) {
    latin = norm
      .split(' ')
      .map((w) => (w.startsWith('ال') && w.length > 3 ? w.slice(2) : w))
      .join(' ')
      .split('')
      .map((c) => (c in AR_TO_LATIN ? AR_TO_LATIN[c] : /[a-z0-9 ]/.test(c) ? c : ''))
      .join('');
  } else {
    latin = norm
      .replace(/\b(al|el)\s+/g, '')
      .replace(/^(al|el)-?/, '')
      .replace(/ph/g, 'f')
      .replace(/[kc]h/g, 'k')
      .replace(/sh/g, 's')
      .replace(/th/g, 't')
      .replace(/dh/g, 'd')
      .replace(/gh/g, 'g')
      .replace(/c(?=[eiy])/g, 's')
      .replace(/[cq]/g, 'k')
      .replace(/x/g, 'ks')
      .replace(/[aeiouyw]/g, '');
  }
  let s = latin.replace(/[^a-z0-9]/g, '');
  s = s.replace(/(.)\1+/g, '$1');
  if (s.length > 2) s = s.replace(/h$/, '');
  return s;
}

/** Damerau-Levenshtein (optimal string alignment) distance with an early-exit bound. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const n = a.length;
  const m = b.length;
  let prev2 = new Array<number>(m + 1).fill(0);
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = new Array<number>(m + 1);
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[m];
}

/** Format a number with Arabic-Indic (arab) or Western (latn) digits. */
export function formatNumber(n: number, lang: 'ar' | 'en', numerals: 'arab' | 'latn' = 'arab', maximumFractionDigits = 0): string {
  const locale = lang === 'ar' ? (numerals === 'arab' ? 'ar-SA-u-nu-arab' : 'ar-SA-u-nu-latn') : 'en-US';
  return new Intl.NumberFormat(locale, { maximumFractionDigits }).format(n);
}
