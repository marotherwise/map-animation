#!/usr/bin/env node
// Entry point for the `map-animation` command (npm link / npx). Loads the
// TypeScript sources through tsx, so no build step is needed.
import { register } from 'tsx/esm/api';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

register();
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { main } = await import(pathToFileURL(join(root, 'apps', 'cli', 'main.ts')).href);
await main(process.argv.slice(2));
