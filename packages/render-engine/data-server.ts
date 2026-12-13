/**
 * Local data server (127.0.0.1 only). Serves every resource the map needs —
 * raster and vector tiles from installed packs, Natural Earth GeoJSON, fonts,
 * textures and the MapLibre worker — so rendering never touches the internet.
 * It logs every request so tests can prove the render was fully local.
 */
import http from 'node:http';
import { createReadStream, existsSync, statSync, readFileSync } from 'node:fs';
import { join, extname, normalize, sep } from 'node:path';
import { open as openFile, type FileHandle } from 'node:fs/promises';
import { PMTiles, type Source, type RangeResponse } from 'pmtiles';
import { MBTilesReader } from '../data-manager/mbtiles.ts';
import { PACKS, type PackDefinition } from '../data-manager/packs.ts';
import { isPackInstalled } from '../data-manager/manifest.ts';
import { packCovers } from '../data-manager/coverage.ts';
import { DATA_DIR, GLOBAL_DIR, FONTS_DIR, ASSETS_DIR, ROOT } from '../data-manager/paths.ts';
import { overzoomTile } from './overzoom.ts';

const countriesCache: Record<string, GeoJSON.FeatureCollection> = {};

class FileSource implements Source {
  private handle: Promise<FileHandle>;
  constructor(private path: string) {
    this.handle = openFile(path, 'r');
  }
  getKey() {
    return this.path;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const fh = await this.handle;
    const buf = Buffer.allocUnsafe(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + bytesRead) as ArrayBuffer };
  }
  /** Close the file explicitly: Node 26 treats a FileHandle closed by GC as a fatal error. */
  async close(): Promise<void> {
    await (await this.handle.catch(() => undefined))?.close().catch(() => undefined);
  }
}

const MIME: Record<string, string> = {
  '.json': 'application/json', '.geojson': 'application/geo+json', '.mjs': 'text/javascript', '.js': 'text/javascript', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
};

export interface DataServerStats {
  requests: number;
  byPrefix: Record<string, number>;
  missing: string[];
  errors: string[];
}

export interface DataServer {
  url: string;
  port: number;
  stats: DataServerStats;
  close(): Promise<void>;
  /** Extra route handler hook (studio API) — return true if handled. */
  server: http.Server;
}

interface VectorPack {
  def: PackDefinition;
  file: FileSource;
  pm: PMTiles;
}

function tileBounds(z: number, x: number, y: number): [number, number] {
  const n = 2 ** z;
  const lon = ((x + 0.5) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
  return [lon, lat];
}

export async function startDataServer(opts: { port?: number; extra?: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<boolean> | boolean; staticDir?: string } = {}): Promise<DataServer> {
  const stats: DataServerStats = { requests: 0, byPrefix: {}, missing: [], errors: [] };
  const installed = PACKS.filter((p) => isPackInstalled(p.id));
  const rasters = new Map<string, MBTilesReader>();
  for (const p of installed.filter((p) => p.kind === 'raster' || p.kind === 'terrain')) rasters.set(p.id, new MBTilesReader(join(DATA_DIR, p.file)));
  const vectors: VectorPack[] = installed
    .filter((p) => p.kind === 'vector')
    .sort((a, b) => a.priority - b.priority)
    .map((def) => {
      const file = new FileSource(join(DATA_DIR, def.file));
      return { def, file, pm: new PMTiles(file) };
    });

  const send = (res: http.ServerResponse, code: number, body?: Buffer | string, type = 'text/plain', cache = true) => {
    res.writeHead(code, {
      'Content-Type': type,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cache ? 'public, max-age=31536000, immutable' : 'no-store',
      ...(body !== undefined ? { 'Content-Length': Buffer.byteLength(body) } : {}),
    });
    res.end(body);
  };
  const sendFile = (res: http.ServerResponse, path: string) => {
    if (!existsSync(path) || !statSync(path).isFile()) return send(res, 404, 'not found');
    res.writeHead(200, { 'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': statSync(path).size, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600' });
    createReadStream(path).pipe(res);
  };
  const safeJoin = (base: string, rel: string) => {
    const p = normalize(join(base, decodeURIComponent(rel)));
    if (!p.startsWith(normalize(base) + sep) && p !== normalize(base)) return undefined;
    return p;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    stats.requests++;
    const prefix = url.pathname.split('/')[1] ?? '';
    stats.byPrefix[prefix] = (stats.byPrefix[prefix] ?? 0) + 1;
    try {
      if (req.method === 'OPTIONS') return send(res, 204, '', 'text/plain');
      if (opts.extra && (await opts.extra(req, res, url))) return;
      let m: RegExpMatchArray | null;
      if ((m = url.pathname.match(/^\/tiles\/raster\/([\w-]+)\/(\d+)\/(\d+)\/(\d+)$/))) {
        const r = rasters.get(m[1]);
        if (!r) return send(res, 404, 'pack not installed');
        const data = r.getTile(Number(m[2]), Number(m[3]), Number(m[4]));
        if (!data) {
          stats.missing.push(url.pathname);
          return send(res, 404, 'no tile');
        }
        const fmt = r.metadata.format ?? 'jpg';
        return send(res, 200, Buffer.from(data), fmt === 'png' ? 'image/png' : fmt === 'webp' ? 'image/webp' : 'image/jpeg');
      }
      if ((m = url.pathname.match(/^\/tiles\/osm\/(\d+)\/(\d+)\/(\d+)$/))) {
        const z = Number(m[1]);
        const x = Number(m[2]);
        const y = Number(m[3]);
        const centre = tileBounds(z, x, y);
        // Exact tile from the highest-priority pack that has it…
        for (const v of vectors) {
          if (z > v.def.maxzoom) continue;
          if (z > 6 && !packCovers(v.def, centre)) continue;
          const t = await v.pm.getZxy(z, x, y);
          if (t?.data) return send(res, 200, Buffer.from(t.data), 'application/x-protobuf');
        }
        // …otherwise cut it out of the deepest covering pack (no blank tiles).
        const deep = vectors.filter((v) => v.def.maxzoom < z && packCovers(v.def, centre)).sort((a, b) => b.def.maxzoom - a.def.maxzoom);
        for (const v of deep) {
          const dz = z - v.def.maxzoom;
          const pz = v.def.maxzoom;
          const px = x >> dz;
          const py = y >> dz;
          const t = await v.pm.getZxy(pz, px, py);
          if (!t?.data) continue;
          stats.byPrefix['overzoom'] = (stats.byPrefix['overzoom'] ?? 0) + 1;
          const data = overzoomTile(v.def.id, new Uint8Array(t.data), pz, px, py, z, x, y);
          return send(res, 200, Buffer.from(data.buffer, data.byteOffset, data.byteLength), 'application/x-protobuf');
        }
        stats.missing.push(url.pathname);
        return send(res, 204);
      }
      if (url.pathname === '/ne/countries-subset.geojson') {
        // Only the countries a plan highlights (keeps each browser tab light).
        const a3 = new Set((url.searchParams.get('a3') ?? '').split(',').filter(Boolean));
        const res10 = url.searchParams.get('res') === '50m' ? '50m' : '10m';
        const all = countriesCache[res10] ??= readJson<GeoJSON.FeatureCollection>(join(GLOBAL_DIR, 'naturalearth', `ne_${res10}_admin_0_countries.geojson`));
        const features = all.features.filter((f) => a3.has(String(f.properties?.ADM0_A3 ?? f.properties?.a3 ?? '')));
        return send(res, 200, JSON.stringify({ type: 'FeatureCollection', features }), 'application/geo+json');
      }
      if ((m = url.pathname.match(/^\/ne\/([\w-]+\.geojson)$/))) return sendFile(res, join(GLOBAL_DIR, 'naturalearth', m[1]));
      if ((m = url.pathname.match(/^\/fonts\/(.+)$/))) {
        const p = safeJoin(FONTS_DIR, m[1]);
        return p ? sendFile(res, p) : send(res, 403);
      }
      if ((m = url.pathname.match(/^\/assets\/(.+)$/))) {
        const p = safeJoin(ASSETS_DIR, m[1]);
        return p ? sendFile(res, p) : send(res, 403);
      }
      if (url.pathname === '/vendor/maplibre-gl-worker.mjs') return sendFile(res, join(ROOT, 'node_modules', 'maplibre-gl', 'dist', 'maplibre-gl-worker.mjs'));
      if (url.pathname === '/__stats') return send(res, 200, JSON.stringify(stats), 'application/json', false);
      if (url.pathname === '/__packs') return send(res, 200, JSON.stringify(installed.map((p) => ({ id: p.id, kind: p.kind, minzoom: p.minzoom, maxzoom: p.maxzoom, coverage: p.coverage }))), 'application/json', false);
      if (opts.staticDir) {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const p = safeJoin(opts.staticDir, rel);
        if (p && existsSync(p) && statSync(p).isFile()) return sendFile(res, p);
        if (!extname(url.pathname)) return sendFile(res, join(opts.staticDir, 'index.html'));
      }
      send(res, 404, 'not found');
    } catch (e) {
      stats.errors.push(`${url.pathname}: ${(e as Error).message}`);
      if (!res.headersSent) send(res, 500, (e as Error).message, 'text/plain', false);
      else res.end();
    }
  });
  server.keepAliveTimeout = 60000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    stats,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => {
          void Promise.all(vectors.map((v) => v.file.close())).then(() => resolve());
        });
        for (const r of rasters.values()) r.close();
      }),
  };
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}
