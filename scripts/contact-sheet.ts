/**
 * Contact sheet of a rendered video: every Nth frame plus the last frame, tiled.
 *
 *   npx tsx scripts/contact-sheet.ts output/video.mp4 [sheet.jpg] [--every 30] [--width 300]
 */
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { findFfmpeg, probe } from '../packages/render-engine/ffmpeg.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { every: { type: 'string', default: '30' }, width: { type: 'string', default: '300' }, cols: { type: 'string', default: '7' } },
});
const [input, outArg] = positionals;
if (!input) {
  console.error('usage: contact-sheet.ts <video> [sheet.jpg] [--every 30] [--width 300] [--cols 7]');
  process.exit(2);
}
const out = outArg ?? input.replace(/\.[^.]+$/, '') + '.sheet.jpg';
const info = probe(input);
if (!info) {
  console.error(`cannot read ${input}`);
  process.exit(1);
}
const every = Number(values.every);
const last = info.frames - 1;
const picks = new Set<number>();
for (let f = 0; f < info.frames; f += every) picks.add(f);
picks.add(last);
const cols = Number(values.cols);
const rows = Math.ceil(picks.size / cols);
const expr = [...picks].map((f) => `eq(n\\,${f})`).join('+');
const ff = findFfmpeg();
const r = spawnSync(ff.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-vf', `select='${expr}',scale=${values.width}:-1,tile=${cols}x${rows}:padding=4:color=black`, '-frames:v', '1', '-q:v', '3', out], { stdio: 'inherit' });
if (r.status !== 0) process.exit(r.status ?? 1);
console.log(`${out}  (frames ${[...picks].join(', ')})`);
