/**
 * Data pack registry. A pack is an installable unit of offline data with a
 * declared coverage (bbox list) and zoom range, so the camera director knows
 * exactly where detailed geography exists and never zooms past it.
 */

export type PackKind = 'core' | 'raster' | 'vector' | 'terrain';

export interface CoverageBox {
  id: string;
  name: string;
  /** [west, south, east, north] in degrees. */
  bbox: [number, number, number, number];
}

export interface PackDefinition {
  id: string;
  kind: PackKind;
  title: string;
  description: string;
  required: boolean;
  /** Installed by setup.bat by default. */
  defaultInstall: boolean;
  /** File produced in data/, relative path. */
  file: string;
  minzoom: number;
  maxzoom: number;
  /** Map zoom up to which this pack's detail is considered sharp (raster: native resolution). */
  sharpZoom: number;
  coverage: CoverageBox[] | 'world';
  datasets: string[];
  /** Measured install size, documented in docs/DATA.md. */
  approxSizeMB: number;
  /** Lower number wins when several packs serve the same tile. */
  priority: number;
}

export const MIDDLE_EAST_BBOX: [number, number, number, number] = [24, 11, 64, 43];

export const MIDDLE_EAST_CITY_BOXES: CoverageBox[] = [
  { id: 'jeddah-makkah', name: 'Jeddah, Makkah', bbox: [38.95, 21.15, 40.1, 21.8] },
  { id: 'taif', name: 'Taif', bbox: [40.3, 21.15, 40.55, 21.4] },
  { id: 'madinah', name: 'Madinah', bbox: [39.35, 24.25, 39.85, 24.7] },
  { id: 'riyadh', name: 'Riyadh', bbox: [46.4, 24.4, 47.1, 25.05] },
  { id: 'dammam-khobar', name: 'Dammam, Khobar', bbox: [49.95, 26.2, 50.25, 26.5] },
  { id: 'dubai-sharjah', name: 'Dubai, Sharjah', bbox: [54.95, 24.85, 55.65, 25.4] },
  { id: 'abu-dhabi', name: 'Abu Dhabi', bbox: [54.25, 24.25, 54.75, 24.6] },
  { id: 'doha', name: 'Doha', bbox: [51.35, 25.15, 51.65, 25.45] },
  { id: 'kuwait', name: 'Kuwait City', bbox: [47.8, 29.2, 48.15, 29.45] },
  { id: 'manama', name: 'Manama', bbox: [50.45, 26.05, 50.7, 26.3] },
  { id: 'muscat', name: 'Muscat', bbox: [58.2, 23.5, 58.7, 23.7] },
  { id: 'amman', name: 'Amman', bbox: [35.75, 31.85, 36.1, 32.1] },
  { id: 'aqaba', name: 'Aqaba', bbox: [34.9, 29.45, 35.1, 29.65] },
  { id: 'cairo', name: 'Cairo', bbox: [31.05, 29.9, 31.5, 30.2] },
  { id: 'istanbul', name: 'Istanbul', bbox: [28.7, 40.9, 29.3, 41.2] },
  { id: 'beirut', name: 'Beirut', bbox: [35.45, 33.8, 35.6, 33.95] },
];

export const WORLD_CITY_BOXES: CoverageBox[] = [
  { id: 'london', name: 'London', bbox: [-0.35, 51.35, 0.15, 51.65] },
  { id: 'paris', name: 'Paris', bbox: [2.2, 48.75, 2.5, 48.95] },
  { id: 'new-york', name: 'New York', bbox: [-74.15, 40.6, -73.75, 40.9] },
  { id: 'tokyo', name: 'Tokyo', bbox: [139.55, 35.55, 139.95, 35.8] },
  { id: 'sydney', name: 'Sydney', bbox: [151.05, -33.97, 151.3, -33.78] },
  { id: 'los-angeles', name: 'Los Angeles', bbox: [-118.55, 33.9, -118.15, 34.15] },
];

/** Metro areas around the world test cities: keeps a whole 9:16 frame sharp around the z15 city cores. */
export const WORLD_METRO_BOXES: CoverageBox[] = [
  { id: 'london-metro', name: 'Greater London & South East', bbox: [-1.4, 50.9, 1.0, 52.1] },
  { id: 'paris-metro', name: 'Île-de-France', bbox: [1.1, 48.2, 3.6, 49.5] },
  { id: 'new-york-metro', name: 'New York metro', bbox: [-75.0, 40.1, -72.8, 41.4] },
  { id: 'tokyo-metro', name: 'Greater Tokyo', bbox: [138.8, 35.0, 140.8, 36.3] },
  { id: 'sydney-metro', name: 'Greater Sydney', bbox: [150.3, -34.6, 151.9, -33.2] },
  { id: 'los-angeles-metro', name: 'Greater Los Angeles', bbox: [-119.2, 33.4, -117.3, 34.6] },
];

export const PACKS: PackDefinition[] = [
  {
    id: 'core',
    kind: 'core',
    title: 'Core: places, boundaries, fonts',
    description: 'GeoNames cities (≥1000 people) with Arabic/English aliases, Natural Earth boundaries, coastlines, seas and populated places, bundled OFL fonts.',
    required: true,
    defaultInstall: true,
    file: 'cities/cities.sqlite',
    minzoom: 0,
    maxzoom: 10,
    sharpZoom: 10,
    coverage: 'world',
    datasets: ['geonames', 'naturalearth', 'fonts'],
    approxSizeMB: 0,
    priority: 0,
  },
  {
    id: 'imagery-world',
    kind: 'raster',
    title: 'Satellite: NASA Blue Marble (world, 500 m)',
    description: 'Global true-colour imagery with shaded relief and ocean bathymetry. Sharp up to about map zoom 7.4.',
    required: true,
    defaultInstall: true,
    file: 'global/bluemarble.mbtiles',
    minzoom: 0,
    maxzoom: 8,
    sharpZoom: 7.4,
    coverage: 'world',
    datasets: ['bluemarble'],
    approxSizeMB: 0,
    priority: 50,
  },
  {
    id: 'vector-world',
    kind: 'vector',
    title: 'Vector map: world overview (z0-6)',
    description: 'OpenStreetMap-derived basemap for continents, countries, major roads and cities.',
    required: true,
    defaultInstall: true,
    file: 'global/world-z6.pmtiles',
    minzoom: 0,
    maxzoom: 6,
    sharpZoom: 7.5,
    coverage: 'world',
    datasets: ['protomaps'],
    approxSizeMB: 45,
    priority: 50,
  },
  {
    id: 'vector-middle-east',
    kind: 'vector',
    title: 'Vector map: Middle East region (z0-12)',
    description: 'Roads, towns, land use and water for Saudi Arabia, the Gulf, Levant, Egypt, Türkiye and Iran-west.',
    required: false,
    defaultInstall: true,
    file: 'regions/middle-east-z12.pmtiles',
    minzoom: 0,
    maxzoom: 12,
    sharpZoom: 13.3,
    coverage: [{ id: 'middle-east', name: 'Middle East', bbox: MIDDLE_EAST_BBOX }],
    datasets: ['protomaps'],
    approxSizeMB: 644,
    priority: 20,
  },
  {
    id: 'vector-cities-middle-east',
    kind: 'vector',
    title: 'Vector map: Middle East city detail (z0-15)',
    description: 'Street-level detail for major Middle East cities.',
    required: false,
    defaultInstall: true,
    file: 'cities/cities-middle-east-z15.pmtiles',
    minzoom: 0,
    maxzoom: 15,
    sharpZoom: 16,
    coverage: MIDDLE_EAST_CITY_BOXES,
    datasets: ['protomaps'],
    approxSizeMB: 0,
    priority: 10,
  },
  {
    id: 'vector-metro-world',
    kind: 'vector',
    title: 'Vector map: world metro areas (z0-12)',
    description: 'Roads, towns and water around London, Paris, New York, Tokyo, Sydney and Los Angeles.',
    required: false,
    defaultInstall: true,
    file: 'regions/metro-world-z12.pmtiles',
    minzoom: 0,
    maxzoom: 12,
    sharpZoom: 13.3,
    coverage: WORLD_METRO_BOXES,
    datasets: ['protomaps'],
    approxSizeMB: 0,
    priority: 15,
  },
  {
    id: 'vector-cities-world',
    kind: 'vector',
    title: 'Vector map: world city detail (z0-15)',
    description: 'Street-level detail for London, Paris, New York, Tokyo, Sydney and Los Angeles.',
    required: false,
    defaultInstall: true,
    file: 'cities/cities-world-z15.pmtiles',
    minzoom: 0,
    maxzoom: 15,
    sharpZoom: 16,
    coverage: WORLD_CITY_BOXES,
    datasets: ['protomaps'],
    approxSizeMB: 0,
    priority: 10,
  },
];

export function packById(id: string): PackDefinition | undefined {
  return PACKS.find((p) => p.id === id);
}
