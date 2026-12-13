# Local Map Animation MCP

The MCP server runs on this Windows PC over standard input/output. It does not need the web editor, open an MCP network port, or download data. Run the existing setup once to install maps, FFmpeg, and the render browser.

## Connect a client

Open **Local MCP** in the studio footer to copy a command with the correct path. For manual setup, replace `C:/path/to/map-animation` below with your project folder.

In Claude Code, from the map-animation project, run:

    claude mcp add --transport stdio --scope local map-animation -- node "C:/path/to/map-animation/bin/map-animation-mcp.mjs"

In Codex, either use **Settings → MCP servers** (STDIO, command `node`, argument `C:/path/to/map-animation/bin/map-animation-mcp.mjs`) or run:

    codex mcp add map-animation -- node "C:/path/to/map-animation/bin/map-animation-mcp.mjs"

Other local MCP clients can use the same command and argument. If the client cannot find Node, use the absolute path to `node.exe`. A cloud-only AI host cannot launch a process on your PC unless it has a local executor.

## Make a video

1. `map_capabilities` shows themes and installed data.
2. `map_search_cities` finds the exact cities if a name is ambiguous.
3. `map_plan` checks a route without rendering.
4. `map_render` starts a job, and `map_job` checks progress and returns the output path, verification and sidecar when done. Poll every few seconds. `map_cancel` stops the current job if needed.

Example prompt: “Make a 6-second 9:16 map from Jeddah to Istanbul. Use the realistic theme, Arabic labels, 1080p, 60 fps. Check the render and give me the MP4 path.”

The server never accepts custom output paths. Each export gets its own folder under `output/mcp/`. Job status is held by the current process; completed files stay on disk after disconnecting. An active job is cancelled on normal client disconnect. Do not run multiple render clients or Studio exports at the same time on this workstation.

## Verify

    node scripts/mcp-smoke.mjs
    node scripts/mcp-smoke.mjs --render

The second command writes a two-second draft MP4 for verification. It does not publish anything.
