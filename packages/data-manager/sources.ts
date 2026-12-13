/**
 * Every upstream dataset the application may install, with its license and
 * attribution. This file is the single source of truth for LICENSES.md, the
 * attribution overlay and `map-animation data status`.
 *
 * Nothing here is fetched at render time. Sources are downloaded only by
 * `setup.bat` / `map-animation data install <pack>` while online.
 */

export interface SourceFile {
  id: string;
  url: string;
  /** Path relative to data/raw. */
  file: string;
  size?: number;
  sha256?: string;
}

export interface DatasetSource {
  id: string;
  name: string;
  provider: string;
  license: string;
  licenseUrl: string;
  attribution: string;
  commercialUse: string;
  homepage: string;
  version: string;
}

export const DATASETS: Record<string, DatasetSource> = {
  naturalearth: {
    id: 'naturalearth',
    name: 'Natural Earth (vector, 1:10m and 1:50m)',
    provider: 'Natural Earth / NACIS',
    license: 'Public domain',
    licenseUrl: 'https://www.naturalearthdata.com/about/terms-of-use/',
    attribution: 'Made with Natural Earth',
    commercialUse: 'Yes, no restrictions',
    homepage: 'https://www.naturalearthdata.com/',
    version: 'v5.1.2',
  },
  geonames: {
    id: 'geonames',
    name: 'GeoNames gazetteer (cities1000, alternate names, admin codes)',
    provider: 'GeoNames',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    attribution: 'Place names © GeoNames (CC BY 4.0)',
    commercialUse: 'Yes, with attribution',
    homepage: 'https://www.geonames.org/',
    version: 'dump snapshot (date recorded at install)',
  },
  bluemarble: {
    id: 'bluemarble',
    name: 'NASA Blue Marble Next Generation, topography + bathymetry, July 2004 (500 m)',
    provider: 'NASA Earth Observatory (Reto Stöckli, NASA GSFC)',
    license: 'Public domain (NASA imagery)',
    licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
    attribution: 'Imagery: NASA Blue Marble',
    commercialUse: 'Yes; NASA insignia/logo not used; no endorsement implied',
    homepage: 'https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/',
    version: 'BMNG 2004-07 topo.bathy 3x21600x21600',
  },
  protomaps: {
    id: 'protomaps',
    name: 'Protomaps Basemap (OpenStreetMap-derived vector tiles)',
    provider: 'Protomaps / OpenStreetMap contributors',
    license: 'ODbL 1.0 (data); BSD-3 (Protomaps schema/tools)',
    licenseUrl: 'https://www.openstreetmap.org/copyright',
    attribution: '© OpenStreetMap contributors',
    commercialUse: 'Yes, with attribution; produced works may be used commercially',
    homepage: 'https://docs.protomaps.com/basemaps/downloads',
    version: 'daily build (date recorded at install)',
  },
  terrarium: {
    id: 'terrarium',
    name: 'Terrain Tiles (Terrarium encoding) on AWS Open Data',
    provider: 'Mapzen / AWS Open Data; sources SRTM, GMTED2010, ETOPO1 and others',
    license: 'Mixed open licenses, attribution required',
    licenseUrl: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
    attribution: 'Elevation: SRTM, GMTED2010, ETOPO1 (via Tilezen Joerd / AWS Open Data)',
    commercialUse: 'Yes, with attribution',
    homepage: 'https://registry.opendata.aws/terrain-tiles/',
    version: 'terrarium v1',
  },
  sentinel2: {
    id: 'sentinel2',
    name: 'Copernicus Sentinel-2 L2A true colour (via Earth Search STAC, AWS Open Data)',
    provider: 'European Union Copernicus programme / ESA; Element 84 Earth Search',
    license: 'Copernicus Sentinel data legal notice (free, full and open, incl. commercial)',
    licenseUrl: 'https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice',
    attribution: 'Contains modified Copernicus Sentinel data',
    commercialUse: 'Yes, with attribution',
    homepage: 'https://registry.opendata.aws/sentinel-2-l2a-cogs/',
    version: 'scene IDs and dates recorded in the pack manifest',
  },
  fonts: {
    id: 'fonts',
    name: 'Jost, Inter, Playfair Display, IBM Plex Sans Arabic, Noto Sans Arabic, Noto Kufi Arabic',
    provider: 'Google Fonts repository (original foundries)',
    license: 'SIL Open Font License 1.1',
    licenseUrl: 'https://openfontlicense.org/',
    attribution: 'Fonts under SIL OFL 1.1',
    commercialUse: 'Yes',
    homepage: 'https://github.com/google/fonts',
    version: 'google/fonts main (checksums recorded)',
  },
};

const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson';
const BMNG = 'https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/july';
const GF = 'https://raw.githubusercontent.com/google/fonts/main/ofl';

export const NATURAL_EARTH_LAYERS = [
  'ne_10m_admin_0_countries',
  'ne_50m_admin_0_countries',
  'ne_10m_admin_0_boundary_lines_land',
  'ne_10m_admin_0_boundary_lines_disputed_areas',
  'ne_10m_admin_1_states_provinces_lines',
  'ne_10m_coastline',
  'ne_10m_lakes',
  'ne_10m_rivers_lake_centerlines',
  'ne_10m_geography_marine_polys',
  'ne_10m_populated_places',
] as const;

export const SOURCE_FILES: Record<string, SourceFile[]> = {
  naturalearth: NATURAL_EARTH_LAYERS.map((l) => ({ id: l, url: `${NE}/${l}.geojson`, file: `naturalearth/${l}.geojson` })),
  geonames: [
    { id: 'cities1000', url: 'https://download.geonames.org/export/dump/cities1000.zip', file: 'geonames/cities1000.zip' },
    { id: 'alternateNamesV2', url: 'https://download.geonames.org/export/dump/alternateNamesV2.zip', file: 'geonames/alternateNamesV2.zip' },
    { id: 'countryInfo', url: 'https://download.geonames.org/export/dump/countryInfo.txt', file: 'geonames/countryInfo.txt' },
    { id: 'admin1CodesASCII', url: 'https://download.geonames.org/export/dump/admin1CodesASCII.txt', file: 'geonames/admin1CodesASCII.txt' },
  ],
  bluemarble: ['A1', 'B1', 'C1', 'D1', 'A2', 'B2', 'C2', 'D2'].map((t) => ({
    id: `bmng-${t}`,
    url: `${BMNG}/world.topo.bathy.200407.3x21600x21600.${t}.jpg`,
    file: `bluemarble/world.topo.bathy.200407.3x21600x21600.${t}.jpg`,
  })),
  fonts: [
    ['jost/Jost%5Bwght%5D.ttf', 'Jost[wght].ttf'],
    ['jost/OFL.txt', 'OFL-Jost.txt'],
    ['inter/Inter%5Bopsz,wght%5D.ttf', 'Inter[opsz,wght].ttf'],
    ['inter/OFL.txt', 'OFL-Inter.txt'],
    ['playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf', 'PlayfairDisplay[wght].ttf'],
    ['playfairdisplay/OFL.txt', 'OFL-PlayfairDisplay.txt'],
    ['ibmplexsansarabic/IBMPlexSansArabic-Light.ttf', 'IBMPlexSansArabic-Light.ttf'],
    ['ibmplexsansarabic/IBMPlexSansArabic-Regular.ttf', 'IBMPlexSansArabic-Regular.ttf'],
    ['ibmplexsansarabic/IBMPlexSansArabic-Medium.ttf', 'IBMPlexSansArabic-Medium.ttf'],
    ['ibmplexsansarabic/IBMPlexSansArabic-SemiBold.ttf', 'IBMPlexSansArabic-SemiBold.ttf'],
    ['ibmplexsansarabic/IBMPlexSansArabic-Bold.ttf', 'IBMPlexSansArabic-Bold.ttf'],
    ['ibmplexsansarabic/OFL.txt', 'OFL-IBMPlexSansArabic.txt'],
    ['notosansarabic/NotoSansArabic%5Bwdth,wght%5D.ttf', 'NotoSansArabic[wdth,wght].ttf'],
    ['notosansarabic/OFL.txt', 'OFL-NotoSansArabic.txt'],
    ['notokufiarabic/NotoKufiArabic%5Bwght%5D.ttf', 'NotoKufiArabic[wght].ttf'],
    ['notokufiarabic/OFL.txt', 'OFL-NotoKufiArabic.txt'],
  ].map(([src, name]) => ({ id: name, url: `${GF}/${src}`, file: `fonts/${name}` })),
};

export const PMTILES_CLI = {
  version: '1.31.2',
  url: 'https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/go-pmtiles_1.31.2_Windows_x86_64.zip',
  file: 'tools/go-pmtiles_1.31.2_Windows_x86_64.zip',
  license: 'BSD-3-Clause',
};

export const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const PROTOMAPS_BUILD_BASE = 'https://build.protomaps.com';
