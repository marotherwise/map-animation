/** Browser-side theme registry (style builders + canvas drawing). */
import type { ThemeId } from '../animation-engine/types.ts';
import type { ThemeRuntime } from './types.ts';
import { realisticRuntime } from '../../themes/realistic/runtime.ts';
import { mapsRuntime } from '../../themes/maps/runtime.ts';
import { voxRuntime } from '../../themes/vox/runtime.ts';

export const THEME_RUNTIMES: Record<ThemeId, ThemeRuntime> = { realistic: realisticRuntime, maps: mapsRuntime, vox: voxRuntime };

export function themeRuntime(id: ThemeId): ThemeRuntime {
  const r = THEME_RUNTIMES[id];
  if (!r) throw new Error(`Unknown theme "${id}"`);
  return r;
}
