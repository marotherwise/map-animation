/** Record an already-built pack file in the installed manifest: tsx scripts/record-pack.ts <packId> <file...> */
import { resolve } from 'node:path';
import { recordInstalledPack } from '../packages/data-manager/manifest.ts';
const [id, ...files] = process.argv.slice(2);
const rec = await recordInstalledPack(id, files.map((f) => resolve(f)));
console.log(JSON.stringify(rec));
