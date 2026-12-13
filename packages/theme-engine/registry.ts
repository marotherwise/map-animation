import { realisticSpec } from '../../themes/realistic/spec.ts';
import { mapsSpec } from '../../themes/maps/spec.ts';
import { voxSpec } from '../../themes/vox/spec.ts';
import type { ThemeSpec } from './types.ts';
import type { ThemeId } from '../animation-engine/types.ts';

export const THEME_SPECS: Record<ThemeId, ThemeSpec> = { realistic: realisticSpec, maps: mapsSpec, vox: voxSpec };
export const THEME_IDS = Object.keys(THEME_SPECS) as ThemeId[];

export function themeSpec(id: string): ThemeSpec {
  const s = THEME_SPECS[id as ThemeId];
  if (!s) throw new Error(`Unknown theme "${id}". Available: ${THEME_IDS.join(', ')}`);
  return s;
}
