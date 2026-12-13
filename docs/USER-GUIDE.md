# User guide

Map Animation turns two places into a short map video. This guide covers the
studio (the graphical app), the command line, batch files and every option.
For installation see the [README](../README.md).

## The studio

Start it with **`launch.bat`**. It opens `http://127.0.0.1:4780` in your browser
(another port if 4780 is busy). The studio only listens on this computer.

A new studio starts in English with English labels and a route from Jeddah, Saudi Arabia to Rotterdam, The Netherlands. Choose **English** or **العربية** in the header. The layout stays left to right
in both languages. Choose the language of the video separately under **Map**.

### Making a video

1. In **Map**, enter the two cities in Arabic or English. Check the country in
   the suggestions before choosing a city. Use **Swap** to reverse the trip
   or **Add stop** for a city along the way.
2. Choose **Cinematic**, **Navigation**, or **Editorial**. Open **Route color**
   to choose a swatch, drag to a shade, or enter a hex code. **Reset to theme**
   restores the map style's color. Under **Text & labels**, choose the video
   language and places to show. **More text options** contains numerals and branding.
3. In **Animation**, adjust the duration, camera, route type and travel icon.
   Open **Advanced settings** for motion blur. Enable **Sound effects** for a low hit on
   the first frame, a whoosh on each camera zoom, pops as markers and stops
   appear, ticks while the distance counter runs, a quiet travel sound under
   the route line, and a riser into an impact on the exact arrival frame.
   Each theme has its own set (cinematic, clean interface, paper and pencil).
   The track is mastered to −16 LUFS with peaks below −1.5 dBTP, so it is
   ready to post or to mix under music. The CLI accepts `--sound-design` and
   batch requests accept `"soundDesign": true`. Sound defaults to off.
4. In **Video**, choose a frame shape and output format. The default MP4
   works for most projects. For a transparent background, select ProRes or
   WebM. Open **Advanced settings** for frame rate, safe zone and MP4 encoder.
5. Drag the filmstrip or use the frame buttons to check the route. Select
   the distance above the map for countries crossed, arrival zoom and notes.
6. Press **Preview** to prepare a 720p video in memory at the selected frame
   rate. Once ready, press Play or drag the timeline. Replay uses the same
   prepared frames. Choose **Open live preview now** during preparation for
   immediate scrubbing. Browsers without a compatible encoder use live preview.
7. Press **Export video**. The job appears under **Exports** with its stage
   (planning, rendering frames, encoding), progress and time left. **Cancel**
   stops it and removes the partial file. When it is done, **Play** opens the
   video and **Show in folder** opens `output/`.

### Library

Open **Library** in the header. The **Interface animations** setting at the
bottom lets you follow the system preference or turn transitions on or off.

- **Exports**: the export queue. One video renders at a time; others wait.
- **Recent**: the last projects. **Load settings** restores a project's options.
- **Presets**: six built-in presets (social reel, YouTube 16:9, square, draft,
  cinematic, transparent overlay) plus your own. **Save as preset** stores the
  current settings in `userdata/presets.json`.
- **Data**: installed data packs and their sizes, **Verify integrity**, **Install
  missing** (only when online), the **System check** (same as `doctor.bat`) and the
  **Offline mode** switch. Turning offline mode on blocks every network
  connection; restart the studio to turn it off.

## Command line

From the project folder use `.\map-animation` (PowerShell) or `map-animation`
(cmd, or anywhere once setup has added it to PATH).

```powershell
.\map-animation "Jeddah" "Istanbul"
.\map-animation render "الرياض" "دبي" --theme vox --duration 8
.\map-animation render "London" "Paris" --theme maps --aspect 16:9 --lang en
.\map-animation still "Amman" "Aqaba" --frame 300 -o aqaba.png
.\map-animation plan "New York" "Tokyo" --json
.\map-animation search "Springfield"
.\map-animation data status
.\map-animation doctor
.\map-animation studio
```

The first form renders with all defaults: realistic theme, 9:16, 1080×1920,
60 fps, 6 s, Arabic, MP4. The file goes to
`output/<from>-<to>-<theme>-<id>.mp4` with a `.json` sidecar next to it
(sources, credit line, warnings, render statistics).

### Render options

| Option | Values (default first) |
|---|---|
| `-t, --theme` | `realistic`, `maps`, `vox` |
| `-d, --duration` | seconds, 2–60 (6) |
| `-a, --aspect` | `9:16`, `16:9`, `1:1`, `4:5` |
| `-r, --resolution` | `1080p`, `720p`, `1440p`, `4k` |
| `--fps` | `60`, `30`, `24` |
| `-l, --lang` | `ar`, `en`, `bilingual` |
| `--numerals` | `arab` (١٢٣), `latn` (123) |
| `--route` | `flight`, `straight` |
| `--via <city>` | a stop on the way; repeat for more |
| `-q, --quality` | `high`, `draft`, `standard`, `cinematic` |
| `--camera` | `auto`, `calm`, `dynamic`, `dramatic` |
| `--route-color` | `#RRGGBB` (theme colour) |
| `--labels` | `all`, `endpoints`, `none` |
| `--no-distance` | hide the distance counter |
| `--icon` | `auto`, `plane`, `car`, `walker`, `none` |
| `--motion-blur` | 0–1 (quality preset) |
| `--background` | `map`, `transparent` (needs `prores` or `webm`) |
| `--safe-zone` | `social`, `tiktok`, `reels`, `shorts`, `youtube`, `none` |
| `--branding <text>` | small brand line |
| `--sound-design` | synchronized stereo effects in MP4 (AAC 256 kb/s), WebM (Opus) and ProRes (PCM) |
| `--no-attribution` | hide the credit line (you must then credit the data elsewhere, see `LICENSES.md`) |
| `-f, --format` | `mp4`, `prores`, `webm`, `png-sequence`, `still` |
| `-o, --output` | output file |
| `--encoder` | `auto`, `nvenc`, `x264` |
| `--concurrency` | browser tabs rendering in parallel |

General: `--json` (one JSON object on stdout, progress on stderr), `--offline`
(refuse all network access; also `MAP_ANIMATION_OFFLINE=1`), `--quiet`,
`-h`, `-v`.

### Naming places

- Arabic or English, with spelling tolerance: `جدة`, `Jeddah`, `Jedda`, `Makkah`,
  `Mecca`, `مكه`.
- Add a country when a name is shared: `Paris, France`, `Paris, Texas`,
  `Tripoli, Libya`. An ambiguous name is never guessed: the CLI exits with code 4
  and lists the candidates.
- Coordinates: `"21.4858,39.1925"` (latitude, longitude). An unambiguous
  longitude-first pair also works. A point within 3 km of a known place takes its
  name; otherwise it is labelled *Near X* / *قرب X*.

### Batch files

```powershell
.\map-animation batch --input examples\routes.json --output-dir output\batch --report output\batch\report.json
```

```json
{
  "defaults": { "theme": "maps", "duration": 6, "language": "en" },
  "routes": [
    { "from": "London", "to": "Paris" },
    { "from": "Riyadh", "to": "Dubai", "theme": "vox", "language": "ar", "output": "riyadh-dubai.mp4" }
  ]
}
```

Each route accepts the same fields as the render options in their long form
(`aspectRatio`, `routeType`, `cameraStyle`, `travelIcon`, `routeColor`, …) and
these short aliases: `aspect`, `lang`, `camera`, `icon`, `route`, `color`, `stops`.
Unknown fields are reported as errors before anything renders. The whole file is
validated first; then routes render one after another. `--stop-on-error` stops at
the first failure. The report lists every route with its status, output file,
time and error code. Exit code 9 means some routes failed.

`examples/mandatory-routes.json` renders the eight reference routes in all three
themes (24 videos).

### Exit codes

| Code | Meaning |
|---|---|
| 0 | OK |
| 1 | Unexpected error |
| 2 | Bad usage or invalid option (also: both places are the same) |
| 3 | City not found |
| 4 | City ambiguous |
| 5 | Data missing (or road routing requested) |
| 6 | Render failed |
| 7 | Encoder missing |
| 8 | Offline violation (something tried to use the network in offline mode) |
| 9 | Batch finished with failures |
| 130 | Cancelled |

With `--json`, errors are printed as
`{ "ok": false, "error": { "code", "message", "hint", "candidates" } }`.

## Output files

- **MP4**: H.264 High profile, yuv420p, `+faststart`, optional AAC audio. NVENC when the GPU
  supports it, otherwise x264.
- **ProRes 4444** (`.mov`) and **WebM VP9** keep an alpha channel with
  `--background transparent`, for overlays in an editor.
- **PNG sequence**: one PNG per frame in a folder.
- **Still**: one PNG (`still` command or `--format still`).
- **Sidecar** `<video name>.json` (`render.json` inside a PNG-sequence folder): the request, resolved places, distance, data sources,
  credit line, warnings, encoder and timings.

Every video carries a credit line for the data it shows. Read
[LICENSES.md](../LICENSES.md) before publishing.
