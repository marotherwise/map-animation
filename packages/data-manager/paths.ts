import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project root (two levels above packages/data-manager). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DATA_DIR = process.env.MAP_ANIMATION_DATA ? resolve(process.env.MAP_ANIMATION_DATA) : join(ROOT, 'data');
export const RAW_DIR = join(DATA_DIR, 'raw');
export const GLOBAL_DIR = join(DATA_DIR, 'global');
export const REGIONS_DIR = join(DATA_DIR, 'regions');
export const CITIES_DIR = join(DATA_DIR, 'cities');
export const MANIFEST_DIR = join(DATA_DIR, 'manifests');
export const ASSETS_DIR = join(ROOT, 'assets');
export const FONTS_DIR = join(ASSETS_DIR, 'fonts');
export const USERDATA_DIR = process.env.MAP_ANIMATION_USERDATA ? resolve(process.env.MAP_ANIMATION_USERDATA) : join(ROOT, 'userdata');
export const OUTPUT_DIR = join(ROOT, 'output');
export const CACHE_DIR = join(ROOT, '.cache');
export const TOOLS_DIR = join(ROOT, 'tools');
export const CITY_DB = join(CITIES_DIR, 'cities.sqlite');
