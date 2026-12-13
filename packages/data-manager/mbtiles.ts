/**
 * Minimal MBTiles 1.3 reader/writer on Node's built-in SQLite (node:sqlite).
 * Raster data packs (satellite imagery, terrain, clouds) are stored as MBTiles.
 */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface MBTilesMetadata {
  name: string;
  format: 'jpg' | 'png' | 'webp' | 'pbf';
  minzoom: number;
  maxzoom: number;
  bounds?: [number, number, number, number];
  attribution?: string;
  description?: string;
  version?: string;
  [key: string]: unknown;
}

export class MBTilesWriter {
  private db: DatabaseSync;
  private insert: StatementSync;
  private pending = 0;

  constructor(path: string, overwrite = false) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
    if (overwrite) this.db.exec('DROP TABLE IF EXISTS tiles; DROP TABLE IF EXISTS metadata;');
    this.db.exec(`CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB,
        PRIMARY KEY (zoom_level, tile_column, tile_row)) WITHOUT ROWID;`);
    this.insert = this.db.prepare('INSERT OR REPLACE INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)');
    this.db.exec('BEGIN');
  }

  /** XYZ coordinates (y from the north); stored as TMS rows. */
  put(z: number, x: number, y: number, data: Uint8Array): void {
    this.insert.run(z, x, (1 << z) - 1 - y, data);
    if (++this.pending >= 2000) {
      this.db.exec('COMMIT; BEGIN');
      this.pending = 0;
    }
  }

  setMetadata(meta: MBTilesMetadata): void {
    const stmt = this.db.prepare('INSERT OR REPLACE INTO metadata (name, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(meta)) {
      if (v === undefined) continue;
      stmt.run(k, Array.isArray(v) ? v.join(',') : typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
  }

  close(): void {
    this.db.exec('COMMIT');
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;');
    this.db.close();
  }
}

export class MBTilesReader {
  private db: DatabaseSync;
  private get: StatementSync;
  readonly metadata: Record<string, string>;

  constructor(path: string) {
    if (!existsSync(path)) throw new Error(`MBTiles not found: ${path}`);
    this.db = new DatabaseSync(path, { readOnly: true });
    this.get = this.db.prepare('SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?');
    this.metadata = {};
    for (const row of this.db.prepare('SELECT name, value FROM metadata').all() as { name: string; value: string }[]) {
      this.metadata[row.name] = row.value;
    }
  }

  getTile(z: number, x: number, y: number): Uint8Array | undefined {
    const row = this.get.get(z, x, (1 << z) - 1 - y) as { tile_data: Uint8Array } | undefined;
    return row?.tile_data;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM tiles').get() as { n: number }).n;
  }

  /** Quick structural integrity check (SQLite page checksums / b-tree consistency). */
  integrityCheck(): string {
    const row = this.db.prepare('PRAGMA quick_check').get() as Record<string, string>;
    return Object.values(row)[0];
  }

  close(): void {
    this.db.close();
  }
}
