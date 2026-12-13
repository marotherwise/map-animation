# Testing

| Suite | Command | Needs | What it proves |
|---|---|---|---|
| Typecheck | `npm run typecheck` | – | The whole code base (CLI, studio, renderer, themes, tests) type-checks |
| Unit | `npm run test:unit` | data | Geodesy, Arabic text, city search, request validation, exit codes, attribution, camera director on every mandatory route × theme, studio translations, bundle-cache housekeeping, sound design (cue timing against the picture, determinism, BS.1770 loudness meter against the reference sine, −16 LUFS / −1.5 dBTP master on all themes) |
| Integration | `npm run test:integration` | data | The real CLI (exit codes, JSON, batch validation, doctor offline), the real data and studio servers (loopback only, tiles, overzoom, path traversal, token, Host check, CSP, API, presets, recent projects, export cancel) and render cancellation at every early stage |
| Visual | `npm run test:visual` | GPU | Renders key frames of Jeddah → Istanbul in all three themes and compares them with golden thumbnails; checks that frames are real maps, labels are drawn and city detail appears |
| Offline acceptance | `npm run test:offline` | GPU | With the network guard on: no internet connection possible from Node, installs refuse to download, doctor passes, a full video renders with zero missing tiles, the render browser (with the offline Chrome flags) cannot reach the internet, the studio preview only talks to 127.0.0.1 |
| Studio smoke | `npm run test:studio -- --url <studio address>` | GPU, running studio | The studio previews and the Player really advances frames |
| Mandatory routes | `.\map-animation batch --input examples\mandatory-routes.json --output-dir output\mandatory --report output\mandatory\batch-report.json --offline` | GPU | All 8 reference routes × 3 themes render end to end |

`npm test` runs unit + integration. `npm run test:all` runs those, the visual
tests and the offline acceptance test.

Golden images for the visual test live in `tests/visual/golden/`. They are
created on the first run; after an intended visual change, inspect the new
stills in `output/visual/` and refresh with `UPDATE_GOLDEN=1 npm run test:visual`.

## Latest results

- Typecheck passed. Unit and integration tests passed 147/147 across 13 files.
- Visual tests passed 11/11, including sampled frames from all three themes.
- Studio smoke passed. On the default 60 fps route the live renderer drew 243
  frames in six seconds before the playback change. The prepared preview took
  8.3 s to generate. Chrome reported 360 total video frames and two dropped
  during playback. The smoke check measures the browser's video playback counters.
- Offline acceptance passed 7/7. The Amman → Aqaba export produced 360 frames
  at 1080×1920 and 60 fps with zero missing tiles and zero outbound attempts.
  The render browser could only reach loopback. Preparing and playing the
  studio preview made 320 local requests. See `output/offline/offline-acceptance.json`.
- The final batch rendered 24/24 mandatory videos. All 24 sidecars, the three
  Jeddah → Istanbul demo sidecars, and the four-city waypoint sidecar report
  zero missing tiles. Coverage warnings include satellite zoom and London → Paris
  arrival framing limits.

## Sound design measurements

Measured with FFmpeg's EBU R128 meter (`-af ebur128=peak=true`) on Jeddah →
Istanbul and Riyadh → Dubai exports. Nobody has listened to these as a panel;
the numbers below are what was checked.

| File | Audio | Integrated | True peak |
|---|---|---:|---:|
| PCM master (WAV), realistic / maps / vox | 48 kHz stereo s16 | −16.1 / −16.1 / −16.0 LUFS | −1.7 / −1.8 / −1.7 dBTP |
| MP4, realistic / maps / vox | AAC | −16.5 / −16.5 / −16.5 LUFS | −1.7 / −1.8 / −1.5 dBTP |
| WebM (maps, Riyadh → Dubai) | Opus | −16.3 LUFS | −2.0 dBTP |
| ProRes (vox, Riyadh → Dubai) | PCM s16 | −16.1 LUFS | −1.8 dBTP |

Per-cue momentary loudness relative to the mix sets the hierarchy: the
arrival impact is the loudest event (+2 to +7 LU), whooshes about +2 LU,
the intro hit about 0 LU, riser −2, pops −3 to −4, counter ticks −9 to −12,
the travel bed −7 to −12 and the theme bed −19 to −23 LU. The limiter takes
about 2–4 dB off the impact transient only. In the decoded MP4 the impact
onset lands 1 ms (one analysis window) after the arrival time. The studio's
prepared preview carries the same track (Chrome decoded its audio; 360 frames,
one dropped). Synthesis takes 0.3–0.6 s for six seconds.

## City coordinate audit

Run `npx tsx scripts/audit-places.ts --json output/place-audit.json` against the
installed packs. Of 1,208 GeoNames places with population at least 500,000,
845 matched an OSM locality by name within 60 km. The median separation was
1.0 km and the 90th percentile was 3.7 km. Fifteen pairs differed by more
than 8 km. Name and distance alone cannot prove which point is the centre, so
each was reviewed by hand. Three are clear GeoNames errors and are corrected in
`assets/place-corrections.json`, which city search applies: Dubai (20.8 km,
GeoNames point in the southern suburbs, now at Dubai Creek), Ho Chi Minh City
(11.0 km, near the airport, now District 1) and Sagamihara (11.9 km, in the
mountains, now the urban centre). The other twelve are genuinely ambiguous
(for example Muscat's old town versus its modern centre) and stay on GeoNames.
The audit exits 1 only for unreviewed discrepancies. Riyadh → Dubai was
re-rendered in all three themes after the correction; the destination country
now comes from the city's own country code when a coastal point falls just
outside the generalised Natural Earth outline.
