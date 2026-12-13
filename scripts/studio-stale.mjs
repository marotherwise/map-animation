// Exit 1 when the built studio UI is missing or older than any source it bundles
// (studio UI, Remotion composition, packages, themes); exit 0 when it is current.
// Used by launch.bat so a source change is never served from a stale build.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const built = 'apps/studio/dist/index.html';
if (!existsSync(built)) process.exit(1);
const t = statSync(built).mtimeMs;
const newer = (dir) =>
  readdirSync(dir, { withFileTypes: true }).some((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? newer(p) : statSync(p).mtimeMs > t;
  });
const stale = ['apps/studio/src', 'apps/studio/index.html', 'remotion', 'packages', 'themes'].some((p) =>
  existsSync(p) && (statSync(p).isDirectory() ? newer(p) : statSync(p).mtimeMs > t),
);
process.exit(stale ? 1 : 0);
