# Known limitations

What version 1.0.0 does not do, or does only partly. Each item says what happens
instead, so nothing fails silently.

## Routes and geography

- **No driving or walking routes.** No offline road router or routing graph
  ships. The studio offers only *Flight* and *Straight line*; the CLI rejects
  `--route driving|walking` with `ROUTING_UNAVAILABLE` (exit 5) instead of drawing
  an invented road.
- **Flight routes are illustrative.** They are WGS84 great-circle (geodesic) arcs,
  not airline tracks. Every plan and sidecar says so.
- **Places closer than 0.5 km** are treated as the same place (`SAME_PLACE`, exit 2).
- **Borders** follow the data's default worldview: Natural Earth for country
  fills and outlines, OpenStreetMap for boundaries in the vector themes. Disputed
  areas are not marked specially, and there is no per-country worldview option.
- **Arabic names** come from GeoNames. A small place without an Arabic name is
  shown in English and the plan notes it.
- **City points can differ between datasets.** The app uses GeoNames for
  route endpoints, while vector maps can display a different OpenStreetMap
  locality point. The [city coordinate audit](TESTING.md#city-coordinate-audit)
  lists discrepancies. Use explicit coordinates for a specific landmark or
  point in a city.

## Map detail

- **Street-level vector detail (z15) only in 22 city boxes**: 16 in the Middle East
  and London, Paris, New York, Tokyo, Sydney, Los Angeles. District level (z12)
  covers the Middle East (lon 24–64, lat 11–43) and six world metro areas.
  Everywhere else the closest honest view is region level (world pack z6, shown
  to about z8). The camera stops where detail ends and the plan says why. To
  add cities, see [DATA.md](DATA.md#adding-or-rebuilding-data-online-only).
- **Even inside a city box, a portrait frame can reach past it.** London → Paris
  (maps) arrives at zoom 9.9 rather than ~11 because a closer 9:16 frame would
  show the z6 area beyond Île-de-France.
- **Satellite imagery is 500 m per pixel** (NASA Blue Marble, z8). The realistic
  theme therefore never shows street-level satellite views; its arrival is at about
  zoom 7.35 with OSM roads and labels over the imagery. No higher-resolution
  imagery (for example Sentinel-2) ships.
- **No 3D terrain** (no elevation pack). Relief comes from Blue Marble's shaded
  colours. `terrain: true` in a request is accepted and reported as unavailable.
- **No clouds.** Blue Marble is cloud-free and no licensed offline cloud layer
  ships. `clouds: true` is accepted and reported as unavailable.
- **Country highlights (Editorial Explainer) use Natural Earth 1:10 million
  outlines.** The sea is cut out along the detailed OSM coastline and the ink
  outline switches to the OSM coast from zoom 6.5–8, so highlights never spill
  over water. On land, though, a highlight can stop a few pixels short of the
  real coast at city zoom, leaving thin paper-coloured slivers along lagoons
  and inlets. Land borders between two countries also follow Natural Earth;
  at city zoom the OSM border (white line) is the accurate one.
- **OSM snapshot**: vector packs are from the Protomaps build of 2026-12-05.
  Later map edits appear only after rebuilding the packs (online).

## Video

- **Sound design** is optional for video. Every sound is synthesized locally
  from the plan (filtered noise, oscillators, a shared reverb); there are no
  recorded samples, music or voice. It suits motion graphics; it cannot sound
  like a recorded jet or a library of foley. Levels were set by measurement
  (ITU-R BS.1770 loudness per cue and for the mix), not by a listening panel.
  The PCM master measures −16.0 LUFS; AAC encoding takes about 0.5 LU off, so
  MP4 files measure about −16.5 LUFS. Stills and PNG sequences contain images
  only.
- **Preview ≠ final in one respect**: the studio preview runs at 720p with one
  sample per frame. Motion blur, grain and full resolution appear only in the export.
- **Duration 2–60 s.** Longer videos are rejected by validation.
- **Transparent background** needs ProRes 4444 or WebM (`--format prores|webm`);
  MP4 has no alpha channel.
- **One export at a time** in the studio (queued). Batch renders run one after
  another.

## Platform

- **Windows 10/11 x64** is the supported and tested platform. The Node code is
  portable, but the `.bat` scripts, FFmpeg discovery and tests were run only on
  Windows 11.
- **GPU**: tested on an NVIDIA RTX 3060 (ANGLE/D3D11 + NVENC). Other GPUs should
  work through ANGLE; without NVENC the encoder falls back to x264. Rendering with
  no GPU at all (software WebGL) was not tested and would be much slower.
- **Remotion licence**: free for individuals and companies of up to 3 employees;
  larger companies need a Remotion company licence. See [LICENSES.md](../LICENSES.md).

## Very long routes on flat maps

- The maps and vox themes use a flat (Web Mercator) map. The camera never zooms
  out past the point where the world fills the frame, so there are no empty bands
  above the Arctic or below Antarctica. In a 9:16 frame this means a long northern
  route such as New York → Tokyo sits in the upper part of the overview, with
  ocean below.
- Routes over the pole (for example Anchorage → Moscow in maps) are too wide for
  one flat 9:16 frame: the camera pans along the route instead of showing both
  ends at once, and the plan says so. The realistic theme (globe) shows them whole.

## Layout

- Labels avoid each other, the HUD and the safe area, and stay on one side of their
  marker for the whole video. In rare framings an endpoint label can sit over the
  route line (it is drawn above the line, so both stay readable).
