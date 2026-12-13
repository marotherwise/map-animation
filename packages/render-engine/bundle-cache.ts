/**
 * Housekeeping for the cached composition bundles in .cache/bundle/<hash>.
 * Several programs can render at once (the studio, the CLI, a batch), each
 * serving its own bundle; a bundle another program is still using must never
 * be deleted, even when the sources changed in between.
 */
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Bundles unused for this long are deleted when a new one is built. */
export const BUNDLE_KEEP_MS = 6 * 3600_000;

function lastUsed(dir: string): number {
  const marker = join(dir, '.last-used');
  try {
    return statSync(existsSync(marker) ? marker : dir).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Deletes old bundles, but never one that another render may still be serving:
 * every render marks its bundle as used, and only bundles unused for
 * BUNDLE_KEEP_MS go (a batch keeps its bundle alive with every video).
 */
export function cleanOldBundles(parent: string, keep: string): void {
  if (!existsSync(parent)) return;
  for (const old of readdirSync(parent)) {
    if (old === keep) continue;
    const dir = join(parent, old);
    if (Date.now() - lastUsed(dir) > BUNDLE_KEEP_MS) rmSync(dir, { recursive: true, force: true });
  }
}

/** Called on every render, so a long batch keeps its bundle alive. */
export function markBundleUsed(dir: string): void {
  writeFileSync(join(dir, '.last-used'), new Date().toISOString());
}
