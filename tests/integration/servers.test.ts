/**
 * Local data server (tiles, fonts, Natural Earth) and studio server security:
 * loopback only, per-launch token, Host-header check, no path traversal.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDataServer } from '../../packages/render-engine/data-server.ts';

type DataServer = Awaited<ReturnType<typeof startDataServer>>;

/** Raw HTTP GET so the Host header can be forged (fetch() does not allow it). */
function rawGet(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Buffer; type: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers, method: 'GET' }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), type: String(res.headers['content-type'] ?? '') }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('local data server', () => {
  let server: DataServer;
  beforeAll(async () => {
    server = await startDataServer({ port: 0 });
  });
  afterAll(async () => {
    await server.close();
  });

  it('listens on loopback only', () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('serves world vector tiles', async () => {
    const r = await rawGet(server.port, '/tiles/osm/0/0/0');
    expect(r.status).toBe(200);
    expect(r.type).toBe('application/x-protobuf');
    expect(r.body.length).toBeGreaterThan(1000);
  });

  it('serves city-level vector tiles from the city packs (Jeddah z14)', async () => {
    // tile containing Jeddah's centre at z14
    const z = 14;
    const lon = 39.1862;
    const lat = 21.4901;
    const x = Math.floor(((lon + 180) / 360) * 2 ** z);
    const y = Math.floor(((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z);
    const r = await rawGet(server.port, `/tiles/osm/${z}/${x}/${y}`);
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThan(5000);
  });

  it('overzooms beyond the deepest pack instead of returning blanks', async () => {
    const r = await rawGet(server.port, '/tiles/osm/10/300/400'); // mid-ocean-ish, world pack only
    expect([200, 204]).toContain(r.status);
  });

  it('serves Blue Marble imagery tiles', async () => {
    const r = await rawGet(server.port, '/tiles/raster/imagery-world/2/2/1');
    expect(r.status).toBe(200);
    expect(r.type).toMatch(/image\//);
  });

  it('serves Natural Earth layers and the MapLibre worker', async () => {
    expect((await rawGet(server.port, '/ne/countries-subset.geojson?a3=SAU,TUR')).status).toBe(200);
    expect((await rawGet(server.port, '/vendor/maplibre-gl-worker.mjs')).status).toBe(200);
  });

  it('blocks path traversal', async () => {
    const r = await rawGet(server.port, '/fonts/..%2F..%2Fpackage.json');
    expect([403, 404]).toContain(r.status);
    expect(r.body.toString()).not.toMatch(/"dependencies"/);
  });

  it('counts requests and reports missing tiles', () => {
    expect(server.stats.requests).toBeGreaterThan(5);
    expect(Array.isArray(server.stats.missing)).toBe(true);
  });
});

describe('studio server', () => {
  let proc: ChildProcess;
  let port = 0;
  let token = '';
  // presets and recent projects go to a throw-away folder, not the user's userdata/
  const userdata = mkdtempSync(join(tmpdir(), 'map-animation-userdata-'));

  beforeAll(async () => {
    proc = spawn(process.execPath, ['--import', 'tsx', join('apps', 'studio', 'server', 'main.ts'), '--port', '0', '--no-build', '--offline'], {
      cwd: process.cwd(),
      env: { ...process.env, MAP_ANIMATION_OFFLINE: '1', MAP_ANIMATION_USERDATA: userdata },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    port = await new Promise<number>((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`studio did not start: ${out}`)), 60_000);
      const onData = (d: Buffer) => {
        out += d.toString();
        const m = /running at http:\/\/127\.0\.0\.1:(\d+)/.exec(out);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      };
      proc.stdout!.on('data', onData);
      proc.stderr!.on('data', onData);
    });
    const page = await rawGet(port, '/', { Host: `127.0.0.1:${port}` });
    token = /name="studio-token" content="([^"]+)"/.exec(page.body.toString())?.[1] ?? '';
  });

  afterAll(() => {
    proc?.kill();
    rmSync(userdata, { recursive: true, force: true });
  });

  it('serves the UI with an injected per-launch token and a strict CSP', async () => {
    const page = await rawGet(port, '/', { Host: `127.0.0.1:${port}` });
    expect(page.status).toBe(200);
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(page.body.toString()).toMatch(/Content-Security-Policy/);
    expect(page.body.toString()).toMatch(/<html lang="en" dir="ltr">/);
  });

  it('refuses API calls without the token', async () => {
    expect((await rawGet(port, '/api/info', { Host: `127.0.0.1:${port}` })).status).toBe(403);
    expect((await rawGet(port, '/api/info', { Host: `127.0.0.1:${port}`, 'x-studio-token': 'nope' })).status).toBe(403);
  });

  it('refuses foreign Host headers (DNS rebinding)', async () => {
    const r = await rawGet(port, '/api/info', { Host: 'evil.example:80', 'x-studio-token': token });
    expect(r.status).toBe(421);
  });

  it('answers API calls with the token', async () => {
    const r = await rawGet(port, '/api/info', { Host: `127.0.0.1:${port}`, 'x-studio-token': token });
    expect(r.status).toBe(200);
    const info = JSON.parse(r.body.toString());
    expect(info.themes.length).toBe(3);
    expect(info.mcpEntry).toBe(join(process.cwd(), 'bin', 'map-animation-mcp.mjs'));
  });

  it('plans through the API', async () => {
    const body = JSON.stringify({ request: { from: 'Riyadh', to: 'Dubai', theme: 'vox' } });
    const res = await fetch(`http://127.0.0.1:${port}/api/plan`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-token': token }, body });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.plan.durationInFrames).toBe(360);
    expect(j.plan.width).toBe(720); // previews are planned at 720p: same choreography, fewer pixels
    expect(j.plan.dataBaseUrl).toBe(`http://127.0.0.1:${port}`);
    expect(j.summary.distanceKm).toBeGreaterThan(800);
  });

  it('returns structured errors through the API', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/plan`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-studio-token': token }, body: JSON.stringify({ request: { from: 'Xyzzyqq', to: 'Paris' } }) });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const j = await res.json();
    expect(j.error?.code ?? j.code).toBe('CITY_NOT_FOUND');
  });
  const api = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-studio-token': token, ...(init.headers ?? {}) } });

  it('saves, lists and deletes presets in the user data folder', async () => {
    const before = (await (await api('/api/presets')).json()) as { name: string; builtIn?: boolean }[];
    expect(before.some((p) => p.builtIn)).toBe(true);
    const save = await api('/api/presets', { method: 'POST', body: JSON.stringify({ name: 'Test preset', request: { theme: 'maps', fps: 30, aspectRatio: '1:1' } }) });
    expect(save.status).toBe(200);
    const stored = JSON.parse(readFileSync(join(userdata, 'presets.json'), 'utf8'));
    expect(stored).toEqual([{ name: 'Test preset', request: expect.objectContaining({ theme: 'maps', fps: 30, aspectRatio: '1:1' }) }]);
    expect(stored[0].request.from).toBeUndefined(); // presets keep settings, not cities
    const listed = (await (await api('/api/presets')).json()) as { name: string }[];
    expect(listed.map((p) => p.name)).toContain('Test preset');
    expect((await api(`/api/presets/${encodeURIComponent('Test preset')}`, { method: 'DELETE' })).status).toBe(200);
    const after = (await (await api('/api/presets')).json()) as { name: string }[];
    expect(after.map((p) => p.name)).not.toContain('Test preset');
    const bad = await api('/api/presets', { method: 'POST', body: JSON.stringify({ name: 'Bad', request: { fps: 7 } }) });
    expect(bad.status).toBe(400);
  });

  it('lists and clears recent projects', async () => {
    const r = await api('/api/recent');
    expect(r.status).toBe(200);
    expect(Array.isArray(await r.json())).toBe(true);
    expect((await api('/api/recent', { method: 'DELETE' })).status).toBe(200);
    expect(await (await api('/api/recent')).json()).toEqual([]);
  });

  it('cancels an export job', async () => {
    const start = await api('/api/render', { method: 'POST', body: JSON.stringify({ request: { from: 'Riyadh', to: 'Dubai', theme: 'maps', resolution: '720p', fps: 30, quality: 'draft' } }) });
    expect(start.status).toBe(202);
    const job = (await start.json()) as { id: string };
    expect((await api(`/api/jobs/${job.id}/cancel`, { method: 'POST' })).status).toBe(200);
    let status = '';
    for (let i = 0; i < 120 && status !== 'cancelled'; i++) {
      const jobs = (await (await api('/api/jobs')).json()) as { id: string; status: string }[];
      status = jobs.find((j) => j.id === job.id)?.status ?? '';
      if (status === 'done' || status === 'failed') break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(status).toBe('cancelled');
    expect(await (await api('/api/recent')).json()).toEqual([]); // a cancelled export is not a recent project
  }, 60_000);
});
