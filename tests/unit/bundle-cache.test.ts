/**
 * Bundle housekeeping: a newer bundle must not delete one that another render
 * (a running batch, the studio) is still serving.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLE_KEEP_MS, cleanOldBundles, markBundleUsed } from '../../packages/render-engine/bundle-cache.ts';

let root = '';
afterEach(() => rmSync(root, { recursive: true, force: true }));

function bundleDir(name: string, ageMs: number, marker: boolean): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<html></html>');
  const t = new Date(Date.now() - ageMs);
  if (marker) {
    markBundleUsed(dir);
    utimesSync(join(dir, '.last-used'), t, t);
  }
  utimesSync(dir, t, t);
  return dir;
}

describe('bundle cache', () => {
  it('keeps the current bundle and bundles used recently, deletes stale ones', () => {
    root = mkdtempSync(join(tmpdir(), 'map-animation-bundles-'));
    const current = bundleDir('aaaa', BUNDLE_KEEP_MS * 3, true);
    const inUse = bundleDir('bbbb', 60_000, true); // a batch rendered with it a minute ago
    const stale = bundleDir('cccc', BUNDLE_KEEP_MS + 60_000, true);
    const staleNoMarker = bundleDir('dddd', BUNDLE_KEEP_MS + 60_000, false); // made by an older version
    const building = bundleDir('eeee.building-1234', 60_000, false); // another program is bundling right now
    cleanOldBundles(root, 'aaaa');
    expect(existsSync(current)).toBe(true);
    expect(existsSync(inUse)).toBe(true);
    expect(existsSync(building)).toBe(true);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(staleNoMarker)).toBe(false);
  });

  it('marking a bundle as used protects it', () => {
    root = mkdtempSync(join(tmpdir(), 'map-animation-bundles-'));
    const old = bundleDir('ffff', BUNDLE_KEEP_MS * 2, true);
    markBundleUsed(old);
    cleanOldBundles(root, 'other');
    expect(existsSync(old)).toBe(true);
  });

  it('does nothing when there is no bundle folder yet', () => {
    root = join(tmpdir(), 'map-animation-no-such-folder');
    expect(() => cleanOldBundles(root, 'x')).not.toThrow();
  });
});
