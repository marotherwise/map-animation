# Troubleshooting

Start with **`doctor.bat`** (in PowerShell: `.\doctor.bat`). It checks Node, the
npm packages, the render browser, FFmpeg, NVENC (with a real test encode), the GPU,
CPU/RAM, fonts, every data pack, the output folder and offline mode, without using
the network. Each failed check prints the fix.

## Common problems

| Symptom | Cause | Fix |
|---|---|---|
| `'doctor.bat' is not recognized` in PowerShell | PowerShell does not run scripts from the current folder by bare name | Type `.\doctor.bat` (same for `.\setup.bat`, `.\launch.bat`, `.\map-animation`) |
| `Chrome Headless Shell` missing (doctor or exit 6) | `npm ci` or a clean reinstall removed `node_modules\.remotion` | Run `setup.bat` again (online), or `npx remotion browser ensure` |
| `City not found` (exit 3) | Spelling too far off, or a very small place | Try the Arabic or English name, add the country (`"Tabuk, Saudi Arabia"`), give coordinates, or look it up: `map-animation search <name>` |
| `City ambiguous` (exit 4) | Several places share the name | Use one of the listed candidates, e.g. `"Paris, France"` |
| `Data missing` (exit 5) | A required pack is not installed | `map-animation data status`, then `setup.bat` (online) |
| Driving/walking route rejected (exit 5) | No offline road routing ships | Use `--route flight` or `--route straight` |
| `Encoder missing` (exit 7) | FFmpeg not found, or the requested encoder is absent | Install FFmpeg (`winget install Gyan.FFmpeg`) or set `MAP_ANIMATION_FFMPEG` to `ffmpeg.exe`; use `--encoder x264` |
| NVENC not used | Driver too old, or another program holds all NVENC sessions | The render falls back to x264 automatically; update the NVIDIA driver or close other encoders (OBS, browser streams) |
| `Offline violation` (exit 8) | Something tried to reach the internet while offline mode is on | Rendering never needs it; this points to a data install or an option that downloads. Turn offline mode off only for `setup.bat` |
| The plan says *Close-ups limited…* or *City-level detail is not installed…* | The destination has no detailed pack (see [DATA.md](DATA.md)) | Expected; the camera stays sharp. Add a city box to get closer |
| First render is slow to start | The composition is bundled once (cached in `.cache\bundle`) | Later renders start in seconds |
| A render ends with `Output has N frames, expected M` | The encoder stopped early (disk full, file locked) | Free disk space; close any player that has the output open; render again |
| Studio does not open | Port 4780 busy | The studio picks the next free port and prints it; open that address |
| Studio shows `missing or wrong studio token` | The page was opened from an old launch | Close the tab and open the address `launch.bat` prints |
| Arabic text shows boxes | A font file was removed from `assets\fonts` | Run `setup.bat` again |
| Map tiles look blank or blurry in one area | A tile is missing or corrupt | `map-animation data verify`; reinstall the pack named in the result |

## Logs and reports

- Every render writes a sidecar `<video>.json` with the plan summary, data
  sources, warnings, encoder, frame count and timings.
- `--json` prints one machine-readable object; errors carry `code`, `message`,
  `hint` and, for ambiguous names, `candidates`.
- Batch: `--report <file>` writes per-route status, output and error code.
- The studio's **Data → System check** shows the same checks as `doctor.bat`.

## Exit codes

0 ok · 1 unexpected error · 2 bad usage / invalid option / same place ·
3 city not found · 4 city ambiguous · 5 data missing / routing unavailable ·
6 render failed · 7 encoder missing · 8 offline violation · 9 batch had failures ·
130 cancelled.
