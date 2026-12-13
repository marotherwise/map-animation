/**
 * Validation for AnimationRequest objects coming from the CLI, batch JSON files
 * and the studio API. Returns readable problems instead of throwing, so callers
 * can report every mistake at once.
 */
import type { AnimationRequest } from './types.ts';

const ENUMS: Partial<Record<keyof AnimationRequest, readonly (string | number)[]>> = {
  theme: ['realistic', 'maps', 'vox'],
  aspectRatio: ['9:16', '16:9', '1:1', '4:5'],
  resolution: ['720p', '1080p', '1440p', '4k'],
  fps: [24, 30, 60],
  language: ['ar', 'en', 'bilingual'],
  numerals: ['arab', 'latn'],
  routeType: ['flight', 'straight', 'driving', 'walking', 'waypoints'],
  quality: ['draft', 'standard', 'high', 'cinematic'],
  cameraStyle: ['auto', 'calm', 'dynamic', 'dramatic'],
  labels: ['all', 'endpoints', 'none'],
  travelIcon: ['auto', 'plane', 'car', 'walker', 'none'],
  background: ['map', 'transparent'],
  safeZone: ['social', 'tiktok', 'reels', 'shorts', 'youtube', 'none'],
  format: ['mp4', 'prores', 'webm', 'png-sequence', 'still'],
  encoder: ['auto', 'x264', 'nvenc'],
};

const BOOLEANS: (keyof AnimationRequest)[] = ['showDistance', 'soundDesign', 'terrain', 'clouds', 'attribution'];
const KNOWN = new Set<string>([
  'from', 'to', 'via', 'theme', 'duration', 'aspectRatio', 'resolution', 'fps', 'language', 'numerals', 'routeType', 'quality', 'cameraStyle', 'routeColor', 'labels',
  'showDistance', 'soundDesign', 'travelIcon', 'motionBlur', 'terrain', 'clouds', 'background', 'safeZone', 'branding', 'attribution', 'format', 'output', 'stillFrame', 'encoder', 'concurrency',
]);

/** Friendly aliases accepted in JSON and on the command line. */
const ALIASES: Record<string, string> = { aspect: 'aspectRatio', lang: 'language', camera: 'cameraStyle', icon: 'travelIcon', route: 'routeType', color: 'routeColor', stops: 'via' };

export interface RequestValidation {
  ok: boolean;
  request: AnimationRequest;
  problems: string[];
}

export function validateRequest(input: unknown): RequestValidation {
  const problems: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, request: { from: '', to: '' }, problems: ['request must be a JSON object with "from" and "to"'] };
  }
  const raw: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) raw[ALIASES[k] ?? k] = v;
  for (const k of Object.keys(raw)) if (!KNOWN.has(k)) problems.push(`unknown field "${k}"`);

  const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string).trim() : undefined);
  const req: AnimationRequest = { from: str('from') ?? '', to: str('to') ?? '' };
  if (!req.from) problems.push('"from" (origin city) is required');
  if (!req.to) problems.push('"to" (destination city) is required');
  if (req.from.length > 200 || req.to.length > 200) problems.push('city names must be shorter than 200 characters');

  if (raw.via !== undefined) {
    const via = typeof raw.via === 'string' ? raw.via.split(/[|;]/) : raw.via;
    if (!Array.isArray(via) || via.some((v) => typeof v !== 'string')) problems.push('"via" must be a list of city names');
    else {
      req.via = via.map((v: string) => v.trim()).filter(Boolean);
      if (req.via.length > 8) problems.push('at most 8 stops are supported');
    }
  }

  for (const [key, allowed] of Object.entries(ENUMS) as [keyof AnimationRequest, readonly (string | number)[]][]) {
    const v = raw[key];
    if (v === undefined) continue;
    const val = typeof allowed[0] === 'number' && typeof v === 'string' ? Number(v) : v;
    if (!allowed.includes(val as string | number)) problems.push(`${key} must be one of ${allowed.join(', ')} (got ${JSON.stringify(v)})`);
    else (req as unknown as Record<string, unknown>)[key] = val;
  }
  for (const key of BOOLEANS) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v === 'boolean') (req as unknown as Record<string, unknown>)[key] = v;
    else if (v === 'true' || v === 'false') (req as unknown as Record<string, unknown>)[key] = v === 'true';
    else problems.push(`${key} must be true or false`);
  }

  const num = (k: string, min: number, max: number, int = false) => {
    const v = raw[k];
    if (v === undefined) return undefined;
    const n = typeof v === 'string' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) {
      problems.push(`${k} must be ${int ? 'an integer' : 'a number'} between ${min} and ${max}`);
      return undefined;
    }
    return n;
  };
  req.duration = num('duration', 2, 60);
  req.motionBlur = num('motionBlur', 0, 1);
  req.stillFrame = num('stillFrame', 0, 60 * 60, true);
  req.concurrency = num('concurrency', 1, 16, true);
  for (const k of ['duration', 'motionBlur', 'stillFrame', 'concurrency'] as const) if (req[k] === undefined) delete req[k];

  const color = str('routeColor');
  if (color !== undefined) {
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) req.routeColor = color;
    else problems.push('routeColor must be a hex colour like #ff6a00');
  }
  const output = str('output');
  if (output) req.output = output;
  if (raw.branding !== undefined) {
    const b = raw.branding;
    if (typeof b === 'string') req.branding = { text: b.slice(0, 60) };
    else if (b && typeof b === 'object' && !Array.isArray(b)) {
      const bb = b as { text?: unknown; position?: unknown };
      if (bb.text !== undefined && typeof bb.text !== 'string') problems.push('branding.text must be text');
      if (bb.position !== undefined && bb.position !== 'top' && bb.position !== 'bottom') problems.push('branding.position must be top or bottom');
      req.branding = { text: typeof bb.text === 'string' ? bb.text.slice(0, 60) : undefined, position: bb.position as 'top' | 'bottom' | undefined };
    } else problems.push('branding must be text or { text, position }');
  }
  return { ok: problems.length === 0, request: req, problems };
}
