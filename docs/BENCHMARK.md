# Benchmark

Measured on the reference machine with `npm run bench` (script:
`scripts/benchmark.ts`). The script writes its raw results to
`output/benchmark/benchmark.md` and `output/benchmark/benchmark.json`; the
numbers below are copied from that run, not estimated.

| | |
|---|---|
| Date | 2026-12-07 |
| CPU | AMD Ryzen 5 3600, 6 cores / 12 threads |
| GPU | NVIDIA GeForce RTX 3060 12 GB (Chrome Headless Shell 158, ANGLE on Direct3D 11) |
| RAM | 16 GB |
| OS | Windows 11 Pro (10.0.26300), SSD |
| Software | Node 26.13.1, FFmpeg 9.1 (gyan.dev full build) |
| Network | Offline mode on (`--offline`), all data from the local data server |

## Planning

Planning is city lookup, route building, camera direction and label layout,
everything before the first frame is drawn.

24 plans (8 mandatory routes × 3 themes): **median 38 ms, slowest 250 ms**.

## Rendering one video

Route: Jeddah → Istanbul, 6-second video. The data server was already running
(warm), so the times show rendering, not first start-up.

| Configuration | Frames | Render time | Frames/s | Render time ÷ video length | Encoder | File size | Missing tiles |
|---|---:|---:|---:|---:|---|---:|---:|
| realistic 1080×1920 60 fps, quality high | 360 | 57.5 s | 6.26 | 9.6 | h264_nvenc | 39.5 MB | 0 |
| maps 1080×1920 60 fps, quality high | 360 | 45.3 s | 7.95 | 7.6 | h264_nvenc | 24.1 MB | 0 |
| vox 1080×1920 60 fps, quality high | 360 | 32.5 s | 11.08 | 5.4 | h264_nvenc | 44.0 MB | 0 |
| realistic 1080×1920 60 fps, quality draft | 360 | 52.9 s | 6.80 | 8.8 | h264_nvenc | 11.7 MB | 0 |
| maps 720×1280 30 fps, quality standard | 180 | 10.6 s | 16.95 | 1.8 | h264_nvenc | 4.3 MB | 0 |
| vox 1080×1920 60 fps, quality high, CPU encode | 360 | 38.9 s | 9.26 | 6.5 | libx264 | 36.8 MB | 0 |
| maps 1920×1080 60 fps, quality high (16:9) | 360 | 32.2 s | 11.20 | 5.4 | h264_nvenc | 24.1 MB | 0 |

Render time is wall-clock time from the render command to the finished file:
browser start, tile loading, frame capture and encoding. A 6-second 1080×1920
60 fps video takes about 32–58 s on this machine.

## What the numbers say

- **Frame capture is the bottleneck, not encoding.** NVENC and x264 produce the
  same frames; x264 adds about 6 s per video (vox: 32.5 s → 38.9 s).
- **Realistic is the slowest theme** because every frame composites satellite
  imagery, atmosphere and the vector detail on a globe.
- **Draft quality saves little time** (57.5 s → 52.9 s). It turns off motion
  blur, depth of field and grain and lowers the bitrate, but the map still has
  to be drawn for every frame. Use a lower resolution or 30 fps for quick
  checks: 720×1280 at 30 fps renders in 10.6 s.
- **Missing tiles: 0** in every configuration. Rendering waits for the map to be
  idle on every frame (`delayRender` in `remotion/MapAnimation.tsx`), so there
  are no tile-loading flashes.

## Batch

The final mandatory run rendered 24 videos in 717.9 s (11 min 58 s), with
zero failures and zero missing tiles across the render sidecars. Individual
videos took 24.9–50.5 s, with a median of 28.8 s. See
`output/mandatory/batch-report.json` for per-route timing and coverage warnings.

## Change since the first benchmark

The motion-blur fix (see [ARCHITECTURE.md](ARCHITECTURE.md), Rendering) measures
camera motion with the map engine at every frame, which costs extra camera
moves. High-quality realistic and maps renders got slower by about 9 s and 11 s;
the other configurations are within noise or faster. In exchange the fast
zooms no longer show stepped, pixelated blur. Two sets of numbers were taken on
different days with other programs running, so differences of a few seconds
are not significant.

## Re-running

```powershell
npm run bench
```

Close other GPU-heavy programs first. The first run after a reboot is slower
because Windows has not cached the data files yet; run it twice and use the
second result.
