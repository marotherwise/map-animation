# Data

All map data lives in `data/` and is installed once by `setup.bat` (or
`map-animation data install`). Rendering reads only these files, through the local
data server on 127.0.0.1. Licences and required credits: [LICENSES.md](../LICENSES.md).

## Installed packs

`map-animation data status` on the reference machine:

| Pack | Size | Contents | Zoom | Coverage |
|---|---|---|---|---|
| `core` | 136.9 MB | `cities/cities.sqlite` (GeoNames, 172,297 places with Arabic and English names), Natural Earth layers, fonts | – | world |
| `imagery-world` | 730.5 MB | `global/bluemarble.mbtiles`: NASA Blue Marble NG (July, topography + bathymetry), 256 px JPEG | z0–8 | world |
| `vector-world` | 43.1 MB | `global/world-z6.pmtiles`: OpenStreetMap overview (Protomaps build 20261205) | z0–6 | world |
| `vector-middle-east` | 614.2 MB | `regions/middle-east-z12.pmtiles` | z0–12 | lon 24–64, lat 11–43 |
| `vector-metro-world` | 153.5 MB | `regions/metro-world-z12.pmtiles` | z0–12 | 6 metro areas (below) |
| `vector-cities-middle-east` | 203.2 MB | `cities/cities-middle-east-z15.pmtiles` | z0–15 | 16 city boxes (below) |
| `vector-cities-world` | 361.6 MB | `cities/cities-world-z15.pmtiles` | z0–15 | 6 city boxes (below) |
| **Total** | **2.19 GB** | | | |

Natural Earth layers (`global/naturalearth/`, public domain, v5.1.2): countries
1:10m and 1:50m, land boundary lines, disputed areas, admin-1 lines, coastline,
marine polygons (sea names), lakes, rivers, populated places. Coordinates are
rounded to 1e-4° (~11 m), well below the 1:10m source accuracy.

**City detail boxes (z15)**

- Middle East: Jeddah + Makkah, Taif, Madinah, Riyadh, Dammam + Khobar,
  Dubai + Sharjah, Abu Dhabi, Doha, Kuwait City, Manama, Muscat, Amman, Aqaba,
  Cairo, Istanbul, Beirut.
- World: London, Paris, New York, Tokyo, Sydney, Los Angeles.

**Metro areas (z12):** Greater London & South East, Île-de-France, New York metro,
Greater Tokyo, Greater Sydney, Greater Los Angeles.

The exact boxes are in `packages/data-manager/packs.ts`.

## How detail is chosen

For every request the data server answers with the exact tile from the
highest-priority pack that covers it (city z15 before metro z12 before Middle
East z12 before world z6). When MapLibre asks for a tile deeper than the best
pack holds, the server cuts it from the deepest parent (`render-engine/overzoom.ts`):
same geometry, no blank tiles, no invented detail.

The camera director knows the coverage too. `data-manager/coverage.ts` gives the
sharpest honest zoom at any point, and the director keeps the camera within it
along the whole track (with a small allowance for vector overzoom and 0.35 zoom
levels for imagery). When this limits a close-up the plan says so, for example:
*City-level detail is not installed for this area; arrival framed at zoom 9.4.*

Arrival zoom also depends on the theme and the route length (a long flight ends on
a wider frame). Measured with `map-animation plan` on the installed data:

| Route | km | realistic | maps | vox |
|---|---|---|---|---|
| Jeddah → Makkah | 67 | 7.35 | 12.6 | 9.4 |
| Makkah → Madinah | 338 | 7.35 | 11.2 | 7.4 |
| Amman → Aqaba | 284 | 7.35 | 11.2 | 7.4 |
| Riyadh → Dubai | 869 | 7.35 | 11.2 | 7.4 |
| London → Paris | 344 | 7.35 | 9.9 * | 7.4 |
| Jeddah → Istanbul | 2,370 | 7.35 | 10.4 | 5.6 |
| New York → Tokyo | 10,873 | 5.6 | 9.4 | 3.8 |
| Sydney → Los Angeles | 12,063 | 5.6 | 9.4 | 3.8 |
| Cairo → Nairobi | 3,519 | 7.35 | 7.45 * | 5.6 |

\* limited by coverage. London → Paris: Paris itself has street detail, but a
closer 9:16 frame would reach past the Île-de-France box into the z6 world pack.
Nairobi has no regional or city pack. The realistic theme is always capped at
~7.35 by the 500 m imagery (the plan notes this); vox frames wide by design.

Imagery is never upscaled past its native 500 m/pixel (z8); the realistic theme
frames its arrival on that limit and adds OSM roads and labels on top.

## Integrity

Every pack is recorded in `data/manifests/installed.json` with file sizes and
SHA-256 hashes, the source URL and, for OSM packs, the Protomaps build date.
`map-animation data verify` (or **Verify integrity** in the studio) re-hashes the
files. `doctor.bat` checks that every required pack is present.

## Adding or rebuilding data (online only)

Setup and rebuilds are the only steps that use the network, and they refuse to
run in offline mode.

```powershell
npx tsx scripts/setup-data.ts --list                  # packs and their state
npx tsx scripts/setup-data.ts vector-cities-world --force   # rebuild one pack
```

To add a city at street level:

1. Add a box to `WORLD_CITY_BOXES` (or `MIDDLE_EAST_CITY_BOXES`) in
   `packages/data-manager/packs.ts`: `{ id: 'rome', name: 'Rome', bbox: [12.35, 41.8, 12.6, 41.98] }`
   (west, south, east, north). Add a matching, larger box to `WORLD_METRO_BOXES`
   for a smooth approach.
2. Rebuild the pack(s): `npx tsx scripts/setup-data.ts vector-cities-world vector-metro-world --force`.
   `scripts/build-vector.ts` extracts only the boxes from the Protomaps planet build
   with `tools/pmtiles.exe extract --region` (HTTP range requests; only the needed
   bytes are downloaded).
3. Run `map-animation data verify`, then render a test route. The camera picks up
   the new coverage automatically.

Builders: `scripts/build-cities.ts` (GeoNames → SQLite), `scripts/build-naturalearth.ts`,
`scripts/build-bluemarble.ts` (eight 21600×21600 NASA source tiles → MBTiles z0–8),
`scripts/build-vector.ts`. `scripts/record-pack.ts` records a pack you built by hand.

## Not included

- **Terrain / elevation**: no DEM pack ships, so there is no 3D relief. Blue Marble
  already contains shaded relief in its colours.
- **Clouds**: no cloud layer ships.
- **Higher-resolution imagery** than 500 m/pixel (for example Sentinel-2).
- **Road routing graphs**: driving and walking routes are not offered.

See [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md).
