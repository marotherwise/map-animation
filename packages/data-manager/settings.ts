/**
 * User settings in userdata/settings.json (shared by CLI and studio).
 * Every field is optional; missing or corrupt files fall back to defaults and
 * are never fatal.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnimationRequest } from '../animation-engine/types.ts';
import { USERDATA_DIR } from './paths.ts';

export interface UserSettings {
  /** Refuse every network access (downloads, updates). */
  offline?: boolean;
  /** Studio interface language. */
  uiLanguage?: 'ar' | 'en';
  /** Defaults merged under every request. */
  defaults?: Partial<AnimationRequest>;
  /** Where renders go (default: output/). */
  outputDir?: string;
}

export const SETTINGS_FILE = join(USERDATA_DIR, 'settings.json');

export function readSettings(): UserSettings {
  if (!existsSync(SETTINGS_FILE)) return {};
  try {
    const v = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as UserSettings) : {};
  } catch {
    return {};
  }
}

export function writeSettings(s: UserSettings): void {
  mkdirSync(USERDATA_DIR, { recursive: true });
  const tmp = `${SETTINGS_FILE}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, SETTINGS_FILE);
}

/** Small JSON-file store under userdata/ (recent projects, presets). Atomic writes. */
export function readUserJson<T>(name: string, fallback: T): T {
  const p = join(USERDATA_DIR, name);
  if (!existsSync(p)) return fallback;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeUserJson(name: string, value: unknown): void {
  mkdirSync(USERDATA_DIR, { recursive: true });
  const p = join(USERDATA_DIR, name);
  writeFileSync(`${p}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${p}.tmp`, p);
}
