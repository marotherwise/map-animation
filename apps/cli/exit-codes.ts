/** Exit codes and structured error payloads shared by the CLI, batch and studio API. */
import type { CityMatch } from '../../packages/geo-engine/city-search.ts';

export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  CITY_NOT_FOUND: 3,
  CITY_AMBIGUOUS: 4,
  DATA_MISSING: 5,
  RENDER_FAILED: 6,
  ENCODER_MISSING: 7,
  OFFLINE_VIOLATION: 8,
  BATCH_PARTIAL: 9,
  CANCELLED: 130,
} as const;

const BY_CODE: Record<string, number> = {
  USAGE: EXIT.USAGE,
  INVALID_OPTION: EXIT.USAGE,
  INVALID_COORDINATE: EXIT.USAGE,
  SAME_PLACE: EXIT.USAGE,
  CITY_NOT_FOUND: EXIT.CITY_NOT_FOUND,
  CITY_AMBIGUOUS: EXIT.CITY_AMBIGUOUS,
  DATA_MISSING: EXIT.DATA_MISSING,
  ROUTING_UNAVAILABLE: EXIT.DATA_MISSING,
  DATA_INSTALL_FAILED: EXIT.DATA_MISSING,
  ROUTE_INVALID: EXIT.RENDER_FAILED,
  ROUTE_FAILED: EXIT.RENDER_FAILED,
  RENDER_FAILED: EXIT.RENDER_FAILED,
  ENCODER_MISSING: EXIT.ENCODER_MISSING,
  OFFLINE_VIOLATION: EXIT.OFFLINE_VIOLATION,
  CANCELLED: EXIT.CANCELLED,
};

const HINTS: Record<string, string> = {
  CITY_NOT_FOUND: 'Check the spelling, try the Arabic or English name, add the country ("Paris, France"), or give coordinates ("21.49,39.19"). Use `map-animation search <name>` to look names up.',
  CITY_AMBIGUOUS: 'Add the country or region to the name, e.g. "Tripoli, Libya".',
  DATA_MISSING: 'Run `map-animation data status` to see what is installed, then setup.bat (online) to add missing packs.',
  ENCODER_MISSING: 'Run doctor.bat. Install FFmpeg (winget install Gyan.FFmpeg) or set MAP_ANIMATION_FFMPEG.',
  OFFLINE_VIOLATION: 'Offline mode is on. Everything needed for rendering is local; only setup/data installs need the network.',
};

export interface ErrorPayload {
  code: string;
  message: string;
  hint?: string;
  candidates?: string[];
  problems?: string[];
}

export function errorCode(e: unknown): string {
  const err = e as { code?: unknown; name?: string; message?: string };
  if (err?.name === 'RenderCancelledError' || /cancel/i.test(err?.message ?? '')) return 'CANCELLED';
  if (typeof err?.code === 'string' && /^[A-Z_]+$/.test(err.code)) return err.code;
  const msg = err?.message ?? '';
  if (/FFmpeg not found|no libx264|NVENC was requested|no ProRes|no VP9/i.test(msg)) return 'ENCODER_MISSING';
  if (/Chrome Headless Shell|browser/i.test(msg)) return 'RENDER_FAILED';
  return 'ERROR';
}

export function exitCodeFor(e: unknown): number {
  return BY_CODE[errorCode(e)] ?? EXIT.ERROR;
}

export function errorPayload(e: unknown): ErrorPayload {
  const code = errorCode(e);
  const err = e as { message?: string; candidates?: CityMatch[]; problems?: string[] };
  const p: ErrorPayload = { code, message: err?.message ?? String(e) };
  if (HINTS[code]) p.hint = HINTS[code];
  if (Array.isArray(err?.candidates) && err.candidates.length) p.candidates = err.candidates.map((c) => `${c.displayEn}${c.displayAr ? ` / ${c.displayAr}` : ''}, ${c.admin1 ? `${c.admin1}, ` : ''}${c.countryEn}`);
  if (Array.isArray(err?.problems)) p.problems = err.problems;
  return p;
}
