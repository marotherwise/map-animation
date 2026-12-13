/** Typed client for the local studio API (same origin; token from the page). */
import type { AnimationPlan, AnimationRequest } from '../../../packages/animation-engine/types.ts';

const TOKEN = document.querySelector<HTMLMetaElement>('meta[name="studio-token"]')?.content ?? '';

export interface ApiError {
  code: string;
  message: string;
  hint?: string;
  candidates?: string[];
  problems?: string[];
}

export class StudioApiError extends Error {
  constructor(public info: ApiError) {
    super(info.message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', 'X-Studio-Token': TOKEN, ...(init.headers ?? {}) } });
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) throw new StudioApiError(typeof body.error === 'object' ? body.error : { code: String(res.status), message: String(body.error ?? res.statusText) });
  return body as T;
}

export interface ThemeInfo {
  id: 'realistic' | 'maps' | 'vox';
  name: string;
  nameAr: string;
  description: string;
  descriptionAr: string;
  palette: Record<string, string>;
}
export interface Info {
  version: string;
  offline: boolean;
  dataBaseUrl: string;
  mcpEntry: string;
  outputDir: string;
  settings: { offline?: boolean; uiLanguage?: 'ar' | 'en'; defaults?: Partial<AnimationRequest> };
  themes: ThemeInfo[];
}
export interface CityHit {
  id: number;
  name: string;
  nameAr: string | null;
  country: string;
  countryAr: string | null;
  admin1: string | null;
  admin1Ar: string | null;
  lat: number;
  lon: number;
  population: number;
  match: string;
}
export interface PlanSummary {
  id: string;
  from: { name: string; nameAr: string | null; country: string };
  to: { name: string; nameAr: string | null; country: string };
  distanceKm: number;
  distanceClass: string;
  crossesAntimeridian: boolean;
  countries: string[];
  theme: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  frames: number;
  arrivalZoom: number;
  routeNote: string;
  warnings: string[];
}
export type JobStatus = 'queued' | 'planning' | 'rendering' | 'encoding' | 'done' | 'failed' | 'cancelled';
export interface Job {
  id: string;
  kind: 'render' | 'install';
  title: string;
  request?: AnimationRequest;
  status: JobStatus;
  progress: number;
  fps: number;
  etaSec: number | null;
  message: string;
  output?: string;
  thumbnail?: string;
  summary?: PlanSummary;
  error?: ApiError;
  log: string[];
  createdAt: string;
  renderSec?: number;
}
export interface Preset {
  name: string;
  nameAr?: string;
  builtIn?: boolean;
  request: Partial<AnimationRequest>;
}
export interface RecentItem {
  id: string;
  title: string;
  request: AnimationRequest;
  output: string;
  thumbnail?: string;
  distanceKm?: number;
  createdAt: string;
  exists: boolean;
}
export interface PackInfo {
  id: string;
  title: string;
  description: string;
  required: boolean;
  installed: boolean;
  bytes: number;
  problems: string[];
}
export interface DoctorCheck {
  id: string;
  title: string;
  level: 'ok' | 'warn' | 'fail';
  detail: string;
  fix?: string;
}
export interface DoctorReport {
  ok: boolean;
  offline: boolean;
  checks: DoctorCheck[];
  summary: { ok: number; warn: number; fail: number };
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const api = {
  info: () => call<Info>('/api/info'),
  status: (refresh = false) => call<DoctorReport>(`/api/status${refresh ? '?refresh=1' : ''}`),
  search: (q: string) => call<{ results: CityHit[] }>(`/api/search?q=${encodeURIComponent(q)}&limit=8`),
  plan: (request: AnimationRequest) => call<{ plan: AnimationPlan; summary: PlanSummary }>('/api/plan', post({ request, preview: true })),
  render: (request: AnimationRequest) => call<Job>('/api/render', post({ request })),
  jobs: () => call<Job[]>('/api/jobs'),
  cancel: (id: string) => call<Job>(`/api/jobs/${id}/cancel`, { method: 'POST' }),
  presets: () => call<Preset[]>('/api/presets'),
  savePreset: (name: string, request: Partial<AnimationRequest>) => call<Preset[]>('/api/presets', post({ name, request })),
  deletePreset: (name: string) => call<{ ok: true }>(`/api/presets/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  recent: () => call<RecentItem[]>('/api/recent'),
  settings: (s: Partial<Info['settings']>) => call<{ offline: boolean; note?: string }>('/api/settings', post(s)),
  packs: (deep = false) => call<PackInfo[]>(`/api/packs${deep ? '?deep=1' : ''}`),
  installPacks: (ids: string[]) => call<Job>('/api/packs/install', post({ ids })),
  reveal: (path: string) => call<{ ok: true }>('/api/reveal', post({ path })),
};

/** URL for a file inside the output folder (served with HTTP range support). */
export function mediaUrl(absPath: string, outputDir: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/');
  const rel = norm(absPath).startsWith(`${norm(outputDir)}/`) ? norm(absPath).slice(norm(outputDir).length + 1) : norm(absPath).split('/').pop()!;
  return `/media/${rel.split('/').map(encodeURIComponent).join('/')}?token=${TOKEN}`;
}

export function relativeToOutput(absPath: string, outputDir: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/');
  return norm(absPath).startsWith(`${norm(outputDir)}/`) ? norm(absPath).slice(norm(outputDir).length + 1) : absPath;
}

export function subscribeJobs(onJob: (j: Job) => void): () => void {
  const es = new EventSource(`/api/events?token=${TOKEN}`);
  es.onmessage = (e) => onJob(JSON.parse(e.data));
  return () => es.close();
}
