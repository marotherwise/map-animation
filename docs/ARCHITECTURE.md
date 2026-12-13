# Architecture

```
            ┌──────────── CLI (apps/cli) ───────────┐   ┌──── Studio (apps/studio) ────┐
            │ parseArgs → validateRequest → plan →  │   │ React UI ⇄ 127.0.0.1 API     │
            │ render → JSON / exit code             │   │ Player preview, export queue │
            └───────────────────┬───────────────────┘   └──────────────┬───────────────┘
                                │      AnimationRequest                │
                                ▼                                      ▼
   packages/animation-engine/request.ts   validate, aliases, defaults, typed problems
   packages/animation-engine/planner.ts   ──► AnimationPlan (pure data, JSON-serialisable)
        │  geo-engine/city-search    GeoNames SQLite: exact, prefix, skeleton, fuzzy, coords
        │  route-engine/routes       WGS84 geodesic arc / straight line, stops, antimeridian
        │  camera-engine/director    camera track + route-progress curve (sub-frame samples)
        │  data-manager/coverage     sharpest honest zoom per point, from installed packs
        │  labels, countries crossed, credit line, warnings
        ▼
   packages/render-engine/render.ts
        │  Remotion bundle (cached by source hash) + local data server (127.0.0.1)
        │  Chrome Headless Shell (ANGLE / D3D11 on the GPU), N tabs in parallel
        │     remotion/MapAnimation.tsx → browser/frame-renderer.ts
        │        MapLibre GL (globe) ← tiles from the data server
        │        theme runtime overlay: route, markers, labels, HUD, icon (2D canvas)
        │        motion-blur accumulation, grain, vignette, depth of field
        ▼
   FFmpeg (h264_nvenc after a 1-frame probe, else libx264) → .part file → ffprobe → rename
        → sidecar JSON (sources, credit, warnings, encoder, timings)
```

## Principles

- **The plan is the contract.** Everything the renderer needs (camera samples,
  route geometry, label timing, colours, credit line) is decided in Node and
  passed as one JSON object. The browser side never resolves a name, never reads
  the clock and never picks randomly, so any frame can be rendered alone, in any
  order, in any tab, and comes out identical.
- **Local only.** The browser loads the bundle, tiles, glyphs, textures and the
  MapLibre worker from the data server; the page has no other origin to talk to.
  The data server logs every request, which is how tests prove a render was
  fully local and complete (`missing tiles 0`).
- **Honest detail.** The camera never asks for more detail than is installed
  (see [DATA.md](DATA.md)); overzoomed vector tiles are cut from real parents;
  imagery is never upscaled past z8.

## Request and plan

`request.ts` accepts JSON or CLI options, normalises aliases (`aspect`, `lang`,
`camera`, …), applies defaults and returns every problem at once. `planner.ts`
then:

1. resolves both places (and stops) offline; ambiguous names fail with
   candidates instead of guessing; equal positions fail with `SAME_PLACE`;
2. builds the route: a geodesic (WGS84, geographiclib) sampled densely, unwrapped
   across the antimeridian so Sydney → Los Angeles stays one continuous line;
   distance class (local → very-long) drives the choreography;
3. runs the camera director;
4. lays out labels (endpoints, countries crossed from Natural Earth polygons,
   seas, nearby cities) with in/out times;
5. records the data sources actually used and builds the theme's credit line.

## Camera director (`packages/camera-engine/director.ts`)

Phases, scaled to the duration: **establish** the origin → **zoom out** to show
both ends → **route** with the camera tracking the travelling head →
**approach** → **reveal** the destination.

- Centre and zoom move together in the van Wijk–Nuij manner, so the anchor
  stays on screen while the scale changes.
- Framing uses a camera-model projection (`projection.ts`) of the 9:16 viewport
  and its safe area, including pitch, so both endpoints and the route fit where
  intended.
- Every channel (lon, lat, zoom, bearing, pitch, roll) is sampled four times per
  frame and Gaussian-smoothed, so velocity and acceleration are continuous and
  motion blur has real sub-frame motion to integrate.
- **Coverage limit.** For each sample the director projects a grid of points
  across the screen (`screenFootprint`), each with the zoom offset its distance
  from the camera implies, and limits zoom to what the installed data supports at
  every one of them. The limit is applied iteratively with Gaussian relaxation
  (16 passes) so the camera eases into the limit instead of hitting it.
- **World fill (flat themes).** With a Mercator map the zoom never drops below
  the level where the rotated, pitched screen is still covered by the world
  square (`screenWorldYRange`), and the centre latitude is clamped so no part of
  the frame falls beyond ±85°. If that leaves a route too wide for one frame, the
  plan warns and the camera pans.
- Theme personality sets close-up zoom per distance class, pitch range, bearing
  freedom, banking, overshoot and pacing; `--camera calm|dynamic|dramatic`
  scales it.

## Rendering

`render.ts` creates (or reuses) a webpack bundle of `remotion/` in
`.cache/bundle/<hash>`, starts the data server and asks Remotion to render the
composition in Chrome Headless Shell 158 with ANGLE on D3D11. Concurrency
defaults to `min(cpus/3, 4)` tabs (2 above 4 megapixels).

Several programs may render at once (the studio, a CLI render, a batch), each
with its own bundle. Every render marks its bundle as used, and a new bundle only
deletes bundles unused for 6 hours (`render-engine/bundle-cache.ts`), so a
source change never pulls the bundle from under a running batch.

Inside each tab `FrameRenderer` owns one MapLibre map:

1. For a frame it picks N camera sub-samples across the shutter interval. N
   grows with on-screen motion (one sample per 2.4 px of movement, 1.6 px for
   cinematic) up to the quality cap: draft 1, standard 6, high 10,
   cinematic 16. Motion is measured with MapLibre's own transform: ground
   points under a 3×3 screen grid are projected at shutter open and close, so
   the fast-moving near ground of a pitched camera counts. The streak is
   capped at what the samples cover without gaps and at 0.8 % of the frame
   width (`planBlur` in `effects/frame-fx.ts`); on fast zooms the shutter is
   shortened instead of letting copies spread apart into stepped ghosts.
2. For each sample it moves the camera, waits until MapLibre is idle (every
   tile loaded and drawn, 45 s guard) and composites background, map and route
   overlay.
3. It averages the samples in a float buffer (true temporal motion blur), then
   applies depth of field, focus pull and vignette, draws labels and the HUD
   sharp on top, and adds grain.

Frames stream to FFmpeg in order. NVENC is used only after a one-frame test
encode succeeds on this machine; otherwise x264. The output is written as
`<name>.part.mp4`, checked with ffprobe (the frame count must match) and
renamed.

## Sound design (`packages/effects/sound-design.ts`)

Optional, procedural and deterministic. `soundCues(plan)` turns picture
events into a cue sheet: an intro hit at 0 s; one whoosh per run of fast
zoom (0.55–1.2 s, loudest 60 % in, falling pitch when pulling out, rising
when pushing in, panned with the direction of travel); pops for stop
crossings and marker labels (pentatonic steps, panned to the label's screen
side, at least 120 ms apart); counter ticks at fixed shares of route progress
so they slow as the line eases; a travel bed for the route (jet, road, steps,
pencil); a riser that stops 35 ms short of the impact on `arrivalTime`.
Each cue is synthesized with TPT state-variable filters, pink/white noise and
oscillators; a Freeverb send gives the theme's room. The master is a 30 Hz
high-pass, normalization to −16 LUFS (BS.1770-4 gated integrated loudness),
a 1.5 ms look-ahead limiter on a 4× oversampled true-peak estimate at
−1.8 dBTP (0.3 dB under the published −1.5 dBTP ceiling) and TPDF dither to
16-bit. `render.ts` muxes the WAV; the studio encodes the same samples into
its prepared preview.

## Themes

A theme is a `ThemeSpec` (data: palette, typography, camera personality,
effects, datasets) plus a `ThemeRuntime` (code: MapLibre style builder, per-frame
map updates, overlay drawing, label style). The registry exposes them to the
planner, the renderer and the studio. Adding a theme means adding
`themes/<id>/spec.ts` and `runtime.ts` and registering both.

| | realistic | maps | vox |
|---|---|---|---|
| Base | Blue Marble globe + atmosphere, OSM roads and places at close range | OSM vector style: road hierarchy, water, landuse | OSM vector on paper texture, Natural Earth country fills |
| Labels | cinematic (leader lines) | callout bubbles | editorial highlight boxes |
| Route | glowing arc, plane | blue route with casing, pins | dashed ink line, red destination ring |
| Fonts | IBM Plex Sans Arabic, Jost | Noto Sans Arabic, Inter | Noto Kufi Arabic, Inter, Playfair Display |

## Arabic text

Labels are drawn on a 2D canvas by Chromium's text engine (HarfBuzz shaping,
bidi). Arabic is never letter-spaced or case-transformed. Digits follow the
numerals setting (Arabic-Indic by default for Arabic). Names come from GeoNames
alternate names, with Natural Earth Arabic country names; when no Arabic name
exists the English name is shown and the plan notes it.

## Studio

`apps/studio/server/main.ts` serves the built UI and a JSON API on 127.0.0.1
only, with a per-launch token, a Host-header check (DNS-rebinding protection)
and a strict CSP. Exports run one at a time from a queue, with progress events
and cancellation. The preview uses Remotion's Player with the same composition
at 720p and one sample per frame.

## Offline guard

`data-manager/offline.ts` patches Node's `net`/`tls` connect when offline mode is
on: any connection to a non-loopback address throws `OfflineViolationError`
(exit code 8). Download code calls `assertOnlineAllowed()` first.

Chrome's sockets are outside Node, so the guard cannot see them. In offline mode
the renderer therefore starts Chrome with `OFFLINE_CHROME_FLAGS`
(`render-engine/render.ts`): every request that is not to a loopback address is
sent to a closed local proxy port, and no host name other than `localhost`
resolves. Requests to the local data server and Remotion's bundle server still
work. The offline acceptance test launches Chrome with the same flags and checks
that `example.com`, the OpenStreetMap tile server and `1.1.1.1` all fail while the
data server answers. The studio preview runs in the user's own browser; there
the page's Content-Security-Policy allows only the studio's own address.

## Repository map

- `apps/studio/` contains the React editor and its local HTTP server.
- `apps/cli/` handles command-line options. The MCP entry point lives in `bin/`.
- `packages/` contains city search, route planning, camera movement, data management, effects and rendering.
- `themes/` pairs each style specification with its drawing code.
- `remotion/` assembles the composition used by the studio and the export worker.
- `scripts/` builds map packs and runs diagnostics. See [Testing](TESTING.md) for the test suites in `tests/`.
