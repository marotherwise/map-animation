/**
 * CLI contract: JSON output and documented exit codes (no rendering here; the
 * render path is covered by tests/visual and the mandatory-route batch).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, [join(ROOT, 'bin', 'map-animation.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, MAP_ANIMATION_OFFLINE: '1', NO_COLOR: '1' },
    timeout: 120_000,
  });
  let json: any;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    json = undefined;
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

describe('map-animation CLI', () => {
  it('prints help and version', () => {
    const h = cli('help');
    expect(h.code).toBe(0);
    expect(h.stdout + h.stderr).toMatch(/batch --input/);
    const v = cli('version');
    expect(v.code).toBe(0);
    expect(v.stdout).toMatch(/\d+\.\d+\.\d+/);
  });

  it('searches cities as JSON', () => {
    const r = cli('search', 'الرياض', '--json', '--limit', '3');
    expect(r.code).toBe(0);
    const hits = r.json.results ?? r.json;
    expect(hits[0].countryCode ?? hits[0].country).toMatch(/SA|Saudi/);
  });

  it('plans a route as JSON', () => {
    const r = cli('plan', 'Jeddah', 'Istanbul', '--theme', 'maps', '--json');
    expect(r.code).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(r.json.plan.distanceKm).toBeGreaterThan(2360);
    expect(r.json.plan.frames).toBe(360);
    expect(r.json.plan.width).toBe(1080);
    expect(r.json.plan.height).toBe(1920);
  });

  it('honours --duration --aspect --fps --lang', () => {
    const r = cli('plan', 'London', 'Paris', '--duration', '8', '--aspect', '16:9', '--fps', '30', '--lang', 'en', '--json');
    expect(r.code).toBe(0);
    expect(r.json.plan.frames).toBe(240);
    expect(r.json.plan.width).toBe(1920);
    expect(r.json.plan.height).toBe(1080);
  });

  it('exits 3 for an unknown city with a JSON error', () => {
    const r = cli('plan', 'Xyzzyqq', 'Paris', '--json');
    expect(r.code).toBe(3);
    expect(r.json.ok).toBe(false);
    expect(r.json.error.code).toBe('CITY_NOT_FOUND');
    expect(r.json.error.hint).toBeTruthy();
  });

  it('exits 4 for an ambiguous city and lists candidates', () => {
    const r = cli('plan', 'Springfield', 'Paris, France', '--json');
    expect(r.code).toBe(4);
    expect(r.json.error.code).toBe('CITY_AMBIGUOUS');
    expect(r.json.error.candidates.length).toBeGreaterThan(1);
  });

  it('exits 2 for the same place and for bad options', () => {
    expect(cli('plan', 'Jeddah', 'جدة', '--json').code).toBe(2);
    expect(cli('plan', 'Jeddah', 'Istanbul', '--theme', 'neon', '--json').code).toBe(2);
    expect(cli('render').code).toBe(2);
    expect(cli('frobnicate').code).toBe(2);
  });

  it('validates a whole batch before rendering and reports per-route results', () => {
    const dir = mkdtempSync(join(tmpdir(), 'map-animation-batch-'));
    const input = join(dir, 'routes.json');
    writeFileSync(input, JSON.stringify({ routes: [{ from: 'Jeddah' }, { from: 'A', to: 'B', theme: 'neon' }] }));
    const report = join(dir, 'report.json');
    const r = cli('batch', '--input', input, '--output-dir', dir, '--report', report, '--json');
    expect(r.code).toBe(9);
    const rep = JSON.parse(readFileSync(report, 'utf8'));
    expect(rep.total).toBe(2);
    expect(rep.failed).toBe(2);
    expect(rep.results[0].error.code).toBe('INVALID_OPTION');
  });

  it('rejects a malformed batch file with exit 2', () => {
    const dir = mkdtempSync(join(tmpdir(), 'map-animation-batch-'));
    const input = join(dir, 'bad.json');
    writeFileSync(input, '{ not json');
    expect(cli('batch', '--input', input).code).toBe(2);
    expect(cli('batch', '--input', join(dir, 'missing.json')).code).toBe(2);
  });

  it('runs doctor without touching the network', () => {
    const r = cli('doctor', '--json');
    expect([0, 1]).toContain(r.code);
    expect(r.json.checks.length).toBeGreaterThan(5);
    expect(r.json.offline).toBe(true);
  });
});
