/**
 * Offline acceptance test.
 *
 *   npm run test:offline            (needs the GPU; about 1-2 minutes)
 *
 * Proves, with the network guard active, that:
 *  1. Node cannot open any non-loopback connection (fetch, net, tls),
 *  2. data installs refuse to run instead of downloading silently, and leave data untouched,
 *  3. doctor passes without the network,
 *  4. a full video renders end to end with zero missing tiles,
 *  5. the studio preview in Chrome makes requests to 127.0.0.1 only (plus data:/blob:).
 * Writes output/offline/offline-acceptance.json.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { join } from 'node:path';
import { installNetworkGuard, setOffline, OfflineViolationError, blockedAttempts } from '../../packages/data-manager/offline.ts';
import { startDataServer } from '../../packages/render-engine/data-server.ts';
import { OFFLINE_CHROME_FLAGS } from '../../packages/render-engine/render.ts';
import { CdpBrowser } from '../support/cdp.ts';

const ROOT = process.cwd();
const OUT = join(ROOT, 'output', 'offline');
mkdirSync(OUT, { recursive: true });

type Check = { name: string; ok: boolean; detail: string; seconds: number };
const checks: Check[] = [];

async function check(name: string, fn: () => Promise<string> | string): Promise<void> {
  const t0 = performance.now();
  try {
    const detail = await fn();
    checks.push({ name, ok: true, detail, seconds: Math.round((performance.now() - t0) / 100) / 10 });
    console.log(`[PASS] ${name}: ${detail}`);
  } catch (e) {
    checks.push({ name, ok: false, detail: (e as Error).message, seconds: Math.round((performance.now() - t0) / 100) / 10 });
    console.log(`[FAIL] ${name}: ${(e as Error).message}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function cli(args: string[], timeout = 600_000) {
  return spawnSync(process.execPath, [join(ROOT, 'bin', 'map-animation.mjs'), ...args, '--offline'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, MAP_ANIMATION_OFFLINE: '1' },
    timeout,
  });
}

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

setOffline(true);
installNetworkGuard();

await check('Node network guard blocks the internet', async () => {
  const tries: [string, () => unknown][] = [
    ['fetch https://example.com', () => fetch('https://example.com')],
    ['net.connect 1.1.1.1:443', () => net.connect({ host: '1.1.1.1', port: 443 })],
    ['tls.connect tile.openstreetmap.org', () => tls.connect({ host: 'tile.openstreetmap.org', port: 443 })],
  ];
  for (const [label, fn] of tries) {
    let blocked = false;
    try {
      await fn();
    } catch (e) {
      blocked = e instanceof OfflineViolationError;
    }
    assert(blocked, `${label} was not blocked`);
  }
  return `${blockedAttempts().length} outbound attempts blocked (${blockedAttempts().join(', ')})`;
});

await check('Loopback still works under the guard', async () => {
  const s = await startDataServer({ port: 0 });
  try {
    const r = await fetch(`${s.url}/tiles/osm/0/0/0`);
    assert(r.status === 200, `data server answered ${r.status}`);
    return `${s.url}/tiles/osm/0/0/0 -> 200 (${(await r.arrayBuffer()).byteLength} bytes)`;
  } finally {
    await s.close();
  }
});

await check('Data install refuses to download offline and changes nothing', () => {
  const manifest = join(ROOT, 'data', 'manifests', 'installed.json');
  const before = sha(manifest);
  const r = cli(['data', 'install', 'vector-world', '--force']);
  assert(r.status === 8, `expected exit 8 (OFFLINE_VIOLATION), got ${r.status}: ${r.stderr.slice(-300)}`);
  assert(sha(manifest) === before, 'installed.json changed');
  return `exit ${r.status}; manifest unchanged`;
});

await check('doctor passes offline', () => {
  const r = cli(['doctor', '--json'], 180_000);
  const j = JSON.parse(r.stdout);
  const failed = j.checks.filter((c: { level: string }) => c.level === 'fail');
  assert(r.status === 0 && failed.length === 0 && j.offline === true, `doctor exit ${r.status}, offline ${j.offline}, failures: ${failed.map((c: { title: string }) => c.title).join(', ')}`);
  return `${j.summary.ok} ok, ${j.summary.warn} warnings, 0 failures (offline mode on)`;
});

await check('Full render offline (Amman → Aqaba, vox, 1080×1920, 60 fps)', () => {
  const output = join(OUT, 'offline-amman-aqaba-vox.mp4');
  const r = cli(['render', 'Amman', 'Aqaba', '--theme', 'vox', '--sound-design', '--output', output, '--json']);
  assert(r.status === 0, `render exit ${r.status}: ${r.stderr.slice(-400)}`);
  const j = JSON.parse(r.stdout);
  assert(j.ok && existsSync(output), 'no output file');
  assert(j.render.missingTiles === 0, `${j.render.missingTiles} missing tiles`);
  assert(j.render.probe.width === 1080 && j.render.probe.height === 1920 && j.render.probe.frames === 360, 'wrong video shape');
  assert(j.render.probe.hasAudio, 'sound design missing from offline export');
  assert(j.network.offline === true, 'render did not run in offline mode');
  assert(j.network.blockedAttempts.length === 0, `the renderer tried to reach: ${j.network.blockedAttempts.join(', ')}`);
  return `${j.render.probe.frames} frames, ${j.render.encoder}, ${j.render.renderSec} s, ${j.render.dataRequests} local data requests, 0 missing tiles, 0 outbound attempts`;
});

await check('Render browser cannot reach the internet (offline Chrome flags)', async () => {
  // The renderer launches Chrome with OFFLINE_CHROME_FLAGS in offline mode; launch
  // the same Chrome with the same flags and try to leave the machine.
  const s = await startDataServer({ port: 0 });
  const args = Object.entries(OFFLINE_CHROME_FLAGS)
    .filter(([, v]) => v !== false)
    .map(([k, v]) => `--${k}=${v}`);
  const browser = await CdpBrowser.launch({ gpu: false, args });
  try {
    const page = await browser.newPage(800, 600);
    await page.goto(`${s.url}/`);
    const probe = (u: string) =>
      page.eval<string>(
        `(async () => { const t = performance.now(); try { await fetch(${JSON.stringify(u)}, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(10000) }); return 'reached'; } catch (e) { return (e.name === 'TimeoutError' ? 'timeout' : 'refused') + ' ' + Math.round(performance.now() - t) + ' ms'; } })()`,
      );
    const local = await probe(`${s.url}/tiles/osm/0/0/0`);
    assert(local === 'reached', `loopback data server not reachable: ${local}`);
    const results: string[] = [];
    for (const u of ['http://example.com/', 'https://tile.openstreetmap.org/0/0/0.png', 'http://1.1.1.1/']) {
      const r = await probe(u);
      assert(r.startsWith('refused'), `${u}: ${r}`);
      results.push(`${new URL(u).host} ${r}`);
    }
    return `loopback reached; ${results.join(', ')}`;
  } finally {
    await browser.close();
    await s.close();
  }
});

await check('Studio preview in Chrome requests 127.0.0.1 only', async () => {
  const studio = spawn(process.execPath, ['--import', 'tsx', join('apps', 'studio', 'server', 'main.ts'), '--port', '0', '--no-build', '--offline'], {
    cwd: ROOT,
    env: { ...process.env, MAP_ANIMATION_OFFLINE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const browser = await CdpBrowser.launch();
  try {
    const url = await new Promise<string>((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`studio did not start: ${out}`)), 60_000);
      const onData = (d: Buffer) => {
        out += d.toString();
        const m = /running at (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      studio.stdout!.on('data', onData);
      studio.stderr!.on('data', onData);
    });
    const page = await browser.newPage(1500, 940);
    await page.goto(`${url}/`);
    await page.waitFor(`!!document.querySelector('button.primary') && !document.querySelector('button.primary').disabled`, 30_000);
    await page.eval(`[...document.querySelectorAll('label.toggle')].find(l => /Sound design|مؤثرات صوتية/.test(l.textContent)).querySelector('input').click()`);
    await page.eval(`document.querySelector('button.primary').click()`);
    await page.waitFor("document.querySelector('video.prepared-preview')?.readyState >= 3", 120_000);
    await page.send('Runtime.evaluate', { expression: "document.querySelector('video.prepared-preview').play()", awaitPromise: true, userGesture: true });
    await page.waitFor("document.querySelector('video.prepared-preview').currentTime >= 2", 10_000);
    const frames = await page.eval<number>("document.querySelector('video.prepared-preview').getVideoPlaybackQuality().totalVideoFrames");
    assert(await page.eval("document.querySelector('video.prepared-preview').captureStream().getAudioTracks().length === 1"), 'preview has no audio track');
    const foreign = page.requests.filter((u) => !/^(http:\/\/127\.0\.0\.1:\d+\/|data:|blob:|about:)/.test(u));
    writeFileSync(join(OUT, 'studio-requests.txt'), page.requests.join('\n') + '\n');
    assert(foreign.length === 0, `non-local requests: ${[...new Set(foreign)].slice(0, 5).join(', ')}`);
    assert(frames > 30, `preview played only ${frames} frames`);
    return `${page.requests.length} requests, all local; prepared preview played ${frames} frames`;
  } finally {
    await browser.close();
    studio.kill();
  }
});

const ok = checks.every((c) => c.ok);
const report = { ok, date: new Date().toISOString(), machine: { platform: process.platform, node: process.version }, checks };
writeFileSync(join(OUT, 'offline-acceptance.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nOFFLINE ACCEPTANCE: ${ok ? 'PASS' : 'FAIL'} (${checks.filter((c) => c.ok).length}/${checks.length})  report: output/offline/offline-acceptance.json`);
process.exit(ok ? 0 : 1);
