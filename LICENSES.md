# Licenses and attribution

The project code is available under the [MIT License](LICENSE). Map data,
fonts and third-party software have their own terms. See the credits below
and check the [Remotion license](https://www.remotion.dev/license) before
using the renderer commercially.

## What every video must credit

Each render writes the required credit into the frame (small attribution line,
on by default) and into the sidecar `*.json` next to the video. If you turn the
on-screen line off (`--no-attribution`), put the same credit in the video
description:

| Theme | Credit line (exactly as rendered) |
|---|---|
| realistic | Place names © GeoNames (CC BY 4.0) · Imagery: NASA Blue Marble · © OpenStreetMap contributors |
| maps | Place names © GeoNames (CC BY 4.0) · © OpenStreetMap contributors |
| vox | Place names © GeoNames (CC BY 4.0) · © OpenStreetMap contributors |

Each theme declares the data sets it draws (`datasets` in `themes/<id>/spec.ts`);
the credit line is built from that list, so a theme cannot draw OSM tiles
without crediting OpenStreetMap (checked by `tests/unit/request.test.ts`).
Natural Earth (public domain) needs no credit and is listed in the sidecar only.

## Geographic data (installed by `setup.bat` into `data/`)

| Data | Used for | Licence | Obligations |
|---|---|---|---|
| **GeoNames** (cities1000, alternate names, admin codes) | City search, Arabic/English names, population | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Credit "GeoNames". |
| **Natural Earth** 1:10m / 1:50m (countries, coastlines, seas, populated places) | Country highlights, borders, sea names, vox theme | Public domain | None (credit appreciated). |
| **NASA Blue Marble Next Generation** (500 m, true colour + shaded relief + bathymetry) | Realistic theme imagery | NASA imagery, no copyright ([NASA media guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/)) | Credit "NASA Earth Observatory". Do not imply NASA endorsement. |
| **OpenStreetMap** data via **Protomaps** basemap builds (PMTiles v4) | Maps theme, roads, cities, water | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) | Credit "© OpenStreetMap contributors". Videos are *Produced Works* (credit only). If you **share the `.pmtiles` files themselves**, they are a *Derivative Database* and must be offered under ODbL. |

Data is never fetched at render time. `setup.bat` downloads it once from the
publishers (GeoNames dump server, Natural Earth CDN mirror, NASA Earth Observatory,
the Protomaps daily build) and records checksums in `data/manifests/installed.json`.
See [docs/DATA.md](docs/DATA.md).

## Fonts (bundled in `assets/fonts/`)

All under the [SIL Open Font License 1.1](https://openfontlicense.org/); licence texts are next to the fonts.

| Font | Used by |
|---|---|
| IBM Plex Sans Arabic | realistic theme (Arabic) |
| Noto Sans Arabic | maps theme (Arabic) |
| Noto Kufi Arabic | vox theme (Arabic) |
| Jost | realistic theme (Latin) |
| Inter | maps and vox themes (Latin) |
| Playfair Display | vox theme (headlines) |

OFL fonts may be embedded in videos and bundled with software; they may not be sold on their own.

## Software

| Component | Version | Licence | Notes |
|---|---|---|---|
| **Remotion** (`remotion`, `@remotion/player`, `@remotion/renderer`, `@remotion/bundler`, compositor) | 4.0.548 | [Remotion License](https://www.remotion.dev/license) | **Free for individuals, non-profits and companies with up to 3 employees.** Larger companies need a paid company licence. This is the only non-open-source dependency. See "Remotion risk" below. |
| MapLibre GL JS | 6.21.0 | BSD-3-Clause | |
| Mediabunny | 1.66.0 | MPL-2.0 | Packages browser-rendered frames into a local preview video. Licence text ships in `node_modules/mediabunny/LICENSE`. |
| PMTiles (JS) | 4.5.0 | BSD-3-Clause | |
| go-pmtiles CLI (`tools/pmtiles.exe`) | 1.31.2 | BSD-3-Clause (`tools/LICENSE`) | Used only by data build scripts. |
| @maplibre/geojson-vt | 7.0.1 | ISC | Server-side tile overzoom. |
| @maplibre/vt-pbf | 4.3.3 | MIT | |
| pbf | 5.2.1 | BSD-3-Clause | |
| React, React DOM | 19.3.1 | MIT | |
| geographiclib-geodesic | 2.2.0 | MIT | WGS84 geodesics. |
| Turf (`@turf/bbox`, `@turf/boolean-point-in-polygon`) | 7.5.1 | MIT | |
| sharp | 0.35.6 | Apache-2.0 | Ships prebuilt libvips (LGPL-3.0, dynamically linked). |
| tsx | 4.23.15 | MIT | Runs the TypeScript sources directly. |
| esbuild (via tsx/Vite) | 0.28.1 | MIT | Its `postinstall` only verifies the platform binary that npm already installed from `@esbuild/win32-x64`; it downloads nothing when that package is present. |
| Vite, @vitejs/plugin-react | 8.4.1 / 6.3.1 | MIT | Studio build only. |
| TypeScript | 7.0.2 | Apache-2.0 | Development only. |
| Vitest | 5.1.2 | MIT | Tests only. |
| Chrome Headless Shell | 158 | BSD-3-Clause and Chromium third-party licences | Downloaded once by Remotion into `node_modules/.remotion`. |
| FFmpeg | system build, or Remotion's bundled build | LGPL-2.1+ (Remotion build); GPL if your system build enables GPL encoders (e.g. libx264) | Called as a separate program; not linked. |
| NVIDIA NVENC | driver | NVIDIA driver licence | Used through FFmpeg when available. |

## Remotion risk

Remotion is the frame-accurate renderer. Its licence is free for the target user
(an individual or a team of up to 3), but a company with 4+ employees must buy a
Remotion company licence before using this program. If that becomes a problem,
the replaceable part is small: `packages/render-engine/render.ts` (bundling,
frame capture) and the `<Player>` preview in the studio. The map drawing itself
(`packages/render-engine/browser/frame-renderer.ts`) is plain MapLibre + Canvas
and does not depend on Remotion.

## Sound

The optional sound design uses no samples, music or third-party audio. Every
sound is computed by `packages/effects/sound-design.ts` from the plan, so
exported audio carries no extra licence terms. Freeverb (Jezar at
Dreampoint) is public domain; the code here is an independent implementation
of its published structure.

## No AI, no paid APIs, no runtime CDN

Nothing in this program calls an AI model, a paid API, a tile CDN, or any
other network service while planning, previewing or rendering. The offline
acceptance test (`npm run test:offline`) checks this.
