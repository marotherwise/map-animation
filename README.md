<p align="center">
  <img src="assets/logo.svg" width="84" alt="">
</p>
<h1 align="center">Map Animation</h1>
<p align="center">Make a route video on Windows. Pick two cities, set the pace, and export an MP4.</p>
<p align="center">
  <a href="https://github.com/marotherwise/map-animation/archive/refs/heads/main.zip"><img src="assets/download.svg" alt="Download ZIP"></a>
  <a href="docs/USER-GUIDE.md"><img src="assets/guide.svg" alt="User guide"></a>
  <a href="docs/MCP.md"><img src="assets/mcp.svg" alt="Local MCP"></a>
</p>

**Watch the showcase**

https://github.com/user-attachments/assets/15484b1e-a49b-4aad-91ac-b615d4a0b518

If Map Animation saved you some editing time, sponsoring helps me keep it free and make it better.

<p align="center">
  <a href="https://github.com/sponsors/marotherwise"><img src="assets/sponsor-calico.webp" width="680" alt="Keep the maps moving. Sponsor on GitHub."></a>
</p>

## Make your first video

You’ll need Windows 10 or 11 (64-bit), [Node.js 22.13 or newer](https://nodejs.org/), and about 3 GB of free space plus room for your videos.

1. Extract the ZIP and run **setup.bat**. It downloads the renderer and about 2.3 GB of map data. If the download stops, run setup again to resume.
2. Open **launch.bat**. The studio runs in your browser on this computer. You can disconnect from the internet now.
3. Press the play button to try the flight from Jeddah to Rotterdam. Change either city or add a stop. Under **Text & labels**, choose English, Arabic, or both.
4. Click **Export video**. Follow the export in **Library** or open the `output` folder.

The default video is six seconds long, in portrait at 1080 × 1920 and 60 fps. For a widescreen video, choose **16:9** in the **Video** tab.

<p lang="ar" dir="rtl">للبدء، شغّل <bdi>setup.bat</bdi> مرة واحدة، ثم افتح <bdi>launch.bat</bdi> واختر «العربية» أعلى الصفحة. يمكنك تغيير لغة أسماء المدن داخل الفيديو بشكل مستقل عن لغة الواجهة.</p>

## Map styles

| Cinematic | Navigation | Editorial |
|:---:|:---:|:---:|
| ![Satellite imagery](assets/thumbnails/realistic.jpg) | ![Street map](assets/thumbnails/maps.jpg) | ![Highlighted countries](assets/thumbnails/vox.jpg) |
| `realistic` | `maps` | `vox` |

Flight paths are illustrative. The distance counter uses the geodesic distance between stops. Driving and walking directions are [currently unavailable](docs/KNOWN-LIMITATIONS.md).

## Command line

From PowerShell in the project folder, render a single video or a [batch of routes](examples/routes.json).

```powershell
.\map-animation.cmd render Jeddah Rotterdam --theme realistic --aspect 16:9 --lang en
.\map-animation.cmd batch --input examples\routes.json
```

For a local MCP client, open **Local MCP** in the studio footer and copy the setup command. The [MCP guide](docs/MCP.md) covers planning, rendering, and checking a job.

## Working on the project

After setup, run `npm run typecheck` and `npm test`. Rebuild the studio with `npm run studio:build`. The [architecture guide](docs/ARCHITECTURE.md) explains how a route becomes a video. See [testing](docs/TESTING.md) for GPU and offline checks.

If something fails, run **doctor.bat** and check [troubleshooting](docs/TROUBLESHOOTING.md) or [map coverage](docs/DATA.md).

## License and credits

The project code is [MIT licensed](LICENSE). Remotion, map data, and fonts have [separate terms](LICENSES.md). Keep the credit line in the video or copy the attribution from the accompanying JSON file into your video description.

Map preview credits include GeoNames, NASA Earth Observatory, Natural Earth, and [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).
