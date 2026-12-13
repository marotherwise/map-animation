/**
 * Installed-pack manifest (data/manifests/installed.json): what is installed,
 * from which upstream version, with size and SHA-256 for corruption detection.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DATA_DIR, MANIFEST_DIR } from './paths.ts';
import { sha256File } from './download.ts';
import { PACKS, type PackDefinition } from './packs.ts';

export interface InstalledFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface InstalledPack {
  id: string;
  installedAt: string;
  files: InstalledFile[];
  details: Record<string, unknown>;
}

export interface InstalledManifest {
  schema: 1;
  packs: Record<string, InstalledPack>;
}

const MANIFEST = join(MANIFEST_DIR, 'installed.json');

export function readInstalled(): InstalledManifest {
  if (!existsSync(MANIFEST)) return { schema: 1, packs: {} };
  return JSON.parse(readFileSync(MANIFEST, 'utf8')) as InstalledManifest;
}

function writeInstalled(m: InstalledManifest): void {
  mkdirSync(MANIFEST_DIR, { recursive: true });
  const tmp = `${MANIFEST}.tmp`;
  writeFileSync(tmp, JSON.stringify(m, null, 2));
  renameSync(tmp, MANIFEST);
}

export async function recordInstalledPack(id: string, files: string | string[], details: Record<string, unknown> = {}): Promise<InstalledPack> {
  const list = Array.isArray(files) ? files : [files];
  const entries: InstalledFile[] = [];
  for (const f of list) {
    entries.push({ path: relative(DATA_DIR, f).replace(/\\/g, '/'), bytes: statSync(f).size, sha256: await sha256File(f) });
  }
  const m = readInstalled();
  const pack: InstalledPack = { id, installedAt: new Date().toISOString(), files: entries, details };
  m.packs[id] = pack;
  writeInstalled(m);
  return pack;
}

export interface PackStatus {
  pack: PackDefinition;
  installed: boolean;
  bytes: number;
  problems: string[];
  details?: Record<string, unknown>;
}

/** Fast status (existence + size). `deep` also re-hashes every file. */
export async function packStatus(deep = false): Promise<PackStatus[]> {
  const m = readInstalled();
  const out: PackStatus[] = [];
  for (const pack of PACKS) {
    const rec = m.packs[pack.id];
    const problems: string[] = [];
    let bytes = 0;
    if (!rec) {
      out.push({ pack, installed: false, bytes: 0, problems: pack.required ? ['not installed (required)'] : [] });
      continue;
    }
    for (const f of rec.files) {
      const abs = join(DATA_DIR, f.path);
      if (!existsSync(abs)) {
        problems.push(`missing file ${f.path}`);
        continue;
      }
      const size = statSync(abs).size;
      bytes += size;
      if (size !== f.bytes) problems.push(`size changed for ${f.path} (${size} != ${f.bytes}): corrupt or partially overwritten`);
      else if (deep) {
        const sha = await sha256File(abs);
        if (sha !== f.sha256) problems.push(`checksum mismatch for ${f.path}: file is corrupt`);
      }
    }
    out.push({ pack, installed: problems.length === 0, bytes, problems, details: rec.details });
  }
  return out;
}

export function isPackInstalled(id: string): boolean {
  const rec = readInstalled().packs[id];
  if (!rec) return false;
  return rec.files.every((f) => existsSync(join(DATA_DIR, f.path)));
}
