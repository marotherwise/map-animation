/**
 * Download raw upstream sources into data/raw (resumable, verified).
 * Usage: tsx scripts/fetch-raw.ts naturalearth geonames bluemarble fonts pmtiles-cli
 */
import { join } from 'node:path';
import { download, formatBytes } from '../packages/data-manager/download.ts';
import { SOURCE_FILES, PMTILES_CLI } from '../packages/data-manager/sources.ts';
import { RAW_DIR, ROOT } from '../packages/data-manager/paths.ts';

const ids = process.argv.slice(2);
if (ids.length === 0) {
  console.error('usage: fetch-raw <dataset...>');
  process.exit(2);
}

interface Job {
  url: string;
  dest: string;
  label: string;
}

const jobs: Job[] = [];
for (const id of ids) {
  if (id === 'pmtiles-cli') {
    jobs.push({ url: PMTILES_CLI.url, dest: join(ROOT, PMTILES_CLI.file), label: 'go-pmtiles' });
    continue;
  }
  const files = SOURCE_FILES[id];
  if (!files) throw new Error(`Unknown dataset ${id}`);
  for (const f of files) jobs.push({ url: f.url, dest: join(RAW_DIR, f.file), label: f.id });
}

const concurrency = 3;
let next = 0;
let failed = 0;
async function worker() {
  while (next < jobs.length) {
    const job = jobs[next++];
    try {
      const r = await download({ url: job.url, dest: job.dest, label: job.label }, (p) => {
        if (p.total) process.stdout.write(`  ${p.label}: ${formatBytes(p.received)} / ${formatBytes(p.total)}\n`);
      });
      console.log(`${r.skipped ? 'OK (cached)' : r.resumed ? 'OK (resumed)' : 'OK'} ${job.label} ${formatBytes(r.bytes)} sha256=${r.sha256.slice(0, 16)}…`);
    } catch (e) {
      failed++;
      console.error(`FAILED ${job.label}: ${(e as Error).message}`);
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
if (failed) {
  console.error(`${failed} download(s) failed; rerun to resume.`);
  process.exit(1);
}
console.log('All downloads complete.');
