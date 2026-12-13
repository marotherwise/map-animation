/**
 * Resumable, verified HTTP downloader used only during setup / data-pack installation.
 *
 * - Writes to `<dest>.part` and resumes with an HTTP Range request after interruption.
 * - Verifies expected byte size and SHA-256 when the manifest pins them.
 * - Refuses to run when offline mode is active (MAP_ANIMATION_OFFLINE=1): the
 *   render path must never download anything silently.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, statSync, renameSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertOnlineAllowed } from './offline.ts';

export interface DownloadSpec {
  url: string;
  dest: string;
  /** Expected size in bytes, if pinned. */
  size?: number;
  /** Expected lowercase hex SHA-256, if pinned. */
  sha256?: string;
  /** Optional label for progress output. */
  label?: string;
}

export interface DownloadResult {
  dest: string;
  bytes: number;
  sha256: string;
  resumed: boolean;
  skipped: boolean;
}

export type ProgressFn = (info: { label: string; received: number; total: number | undefined }) => void;

export async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function download(spec: DownloadSpec, onProgress?: ProgressFn, attempts = 6): Promise<DownloadResult> {
  assertOnlineAllowed(`download ${spec.url}`);
  mkdirSync(dirname(spec.dest), { recursive: true });
  const label = spec.label ?? spec.url.split('/').pop() ?? spec.url;

  // Already complete and verified?
  if (existsSync(spec.dest)) {
    const bytes = statSync(spec.dest).size;
    if (spec.size === undefined || bytes === spec.size) {
      const sha = await sha256File(spec.dest);
      if (!spec.sha256 || sha === spec.sha256) {
        return { dest: spec.dest, bytes, sha256: sha, resumed: false, skipped: true };
      }
    }
    unlinkSync(spec.dest);
  }

  const part = `${spec.dest}.part`;
  let resumed = false;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const have = existsSync(part) ? statSync(part).size : 0;
      const headers: Record<string, string> = { 'User-Agent': 'map-animation-setup/1.0' };
      if (have > 0) headers.Range = `bytes=${have}-`;
      const res = await fetch(spec.url, { headers, redirect: 'follow' });
      if (res.status === 416 && have > 0) {
        // Range not satisfiable: the .part file is already complete (or oversized).
        break;
      }
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${spec.url}`);
      const append = res.status === 206 && have > 0;
      if (append) resumed = true;
      const lenHeader = res.headers.get('content-length');
      const total = lenHeader ? Number(lenHeader) + (append ? have : 0) : spec.size;
      let received = append ? have : 0;
      const out = createWriteStream(part, { flags: append ? 'a' : 'w' });
      const body = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream);
      let lastTick = 0;
      body.on('data', (chunk: Buffer) => {
        received += chunk.length;
        const now = Date.now();
        if (onProgress && now - lastTick > 500) {
          lastTick = now;
          onProgress({ label, received, total });
        }
      });
      await pipeline(body, out);
      onProgress?.({ label, received, total });
      break;
    } catch (err) {
      lastError = err;
      if (attempt === attempts) throw new Error(`Download failed after ${attempts} attempts: ${label}: ${(err as Error).message}`);
      await sleep(Math.min(30000, 1000 * 2 ** attempt));
    }
  }
  if (!existsSync(part)) throw new Error(`Download produced no file: ${label} (${String(lastError)})`);

  const bytes = statSync(part).size;
  if (spec.size !== undefined && bytes !== spec.size) {
    unlinkSync(part);
    throw new Error(`Size mismatch for ${label}: expected ${spec.size}, got ${bytes}. Partial file removed; rerun setup.`);
  }
  const sha = await sha256File(part);
  if (spec.sha256 && sha !== spec.sha256) {
    unlinkSync(part);
    throw new Error(`Checksum mismatch for ${label}: expected ${spec.sha256}, got ${sha}. File removed (corrupt or changed upstream).`);
  }
  renameSync(part, spec.dest);
  return { dest: spec.dest, bytes, sha256: sha, resumed, skipped: false };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 2 : 1)} ${units[i]}`;
}
