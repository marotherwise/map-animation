/**
 * Planner (Node): request -> fully resolved, validated AnimationPlan.
 * Resolves cities offline, builds the route, directs the camera within data
 * coverage, lays out labels, and records every data source used.
 */
import { createHash } from 'node:crypto';
import { resolveCity, type CityMatch } from '../geo-engine/city-search.ts';
import { buildRoute, validateRoute } from '../route-engine/routes.ts';
import { directCamera, sampleTrack } from '../camera-engine/director.ts';
import { project, type Viewport } from '../camera-engine/projection.ts';
import { zoomLimiter, installedCoverage, sharpZoomAt } from '../data-manager/coverage.ts';
import { countriesAlong, seasAlong } from '../geo-engine/naturalearth.ts';
import { geodesicDistanceKm, type LngLat } from '../geo-engine/geodesy.ts';
import { themeSpec } from '../theme-engine/registry.ts';
import type {
  AnimationPlan, AnimationRequest, AspectRatio, EffectsPlan, LabelPlan, PlacePlan, QualityPreset, Resolution, SafeArea, SafeZone,
} from './types.ts';
import { DATASETS } from '../data-manager/sources.ts';

export const DEFAULTS: Required<Pick<AnimationRequest, 'theme' | 'duration' | 'aspectRatio' | 'resolution' | 'fps' | 'language' | 'routeType' | 'quality' | 'cameraStyle' | 'labels' | 'format'>> = {
  theme: 'realistic',
  duration: 6,
  aspectRatio: '9:16',
  resolution: '1080p',
  fps: 60,
  language: 'ar',
  routeType: 'flight',
  quality: 'high',
  cameraStyle: 'auto',
  labels: 'all',
  format: 'mp4',
};

export class PlanError extends Error {
  constructor(public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export function dimensions(aspect: AspectRatio, res: Resolution): { width: number; height: number } {
  const short = { '720p': 720, '1080p': 1080, '1440p': 1440, '4k': 2160 }[res];
  if (!short) throw new PlanError('INVALID_OPTION', `Unknown resolution ${res}`);
  const even = (n: number) => Math.round(n / 2) * 2;
  switch (aspect) {
    case '9:16':
      return { width: short, height: even((short * 16) / 9) };
    case '16:9':
      return { width: even((short * 16) / 9), height: short };
    case '1:1':
      return { width: short, height: short };
    case '4:5':
      return { width: short, height: even((short * 5) / 4) };
    default:
      throw new PlanError('INVALID_OPTION', `Unknown aspect ratio ${aspect}`);
  }
}

const SAFE: Record<SafeZone, { top: number; right: number; bottom: number; left: number }> = {
  social: { top: 0.11, right: 0.14, bottom: 0.21, left: 0.06 },
  tiktok: { top: 0.09, right: 0.14, bottom: 0.2, left: 0.05 },
  reels: { top: 0.12, right: 0.12, bottom: 0.2, left: 0.05 },
  shorts: { top: 0.1, right: 0.14, bottom: 0.18, left: 0.05 },
  youtube: { top: 0.06, right: 0.05, bottom: 0.08, left: 0.05 },
  none: { top: 0.04, right: 0.04, bottom: 0.04, left: 0.04 },
};

export function safeArea(zone: SafeZone, width: number, height: number): SafeArea {
  const s = SAFE[zone];
  return { top: Math.round(s.top * height), right: Math.round(s.right * width), bottom: Math.round(s.bottom * height), left: Math.round(s.left * width) };
}

function effectsFor(q: QualityPreset, themeMb: number, req: AnimationRequest, shutter: number, dof: number, grain: number, vignette: number, focusIn: boolean): EffectsPlan {
  const strength = req.motionBlur ?? 1;
  const maxSamples = { draft: 1, standard: 6, high: 10, cinematic: 16 }[q];
  return {
    motionBlur: { enabled: maxSamples > 1 && strength * themeMb > 0, shutter: shutter * Math.min(1.5, strength * themeMb), maxSamples, pxPerSample: q === 'cinematic' ? 1.6 : 2.4 },
    depthOfField: q === 'draft' || q === 'standard' ? 0 : dof,
    grain: q === 'draft' ? 0 : grain,
    vignette,
    focusIn,
  };
}

function placePlan(c: CityMatch, role: PlacePlan['role'], id: string): PlacePlan {
  return {
    id, role, lngLat: [c.lon, c.lat], nameEn: c.displayEn, nameAr: c.displayAr, countryEn: c.countryEn, countryAr: c.countryAr, countryCode: c.countryCode, population: c.population, geonameId: c.id,
  };
}

export async function planAnimation(request: AnimationRequest): Promise<AnimationPlan> {
  const req = { ...DEFAULTS, ...request };
  const spec = themeSpec(req.theme);
  if (!(req.duration >= 2 && req.duration <= 60)) throw new PlanError('INVALID_OPTION', 'duration must be between 2 and 60 seconds');
  if (![24, 25, 30, 50, 60].includes(req.fps)) throw new PlanError('INVALID_OPTION', 'fps must be 24, 25, 30, 50 or 60');
  const warnings: string[] = [];

  // ---- places ----
  const origin = resolveCity(req.from);
  const destination = resolveCity(req.to);
  const stops = (req.via ?? []).map((v) => resolveCity(v));
  // Same place = the same point on the ground (two coordinate inputs can share a nearest gazetteer name).
  const samePoint = geodesicDistanceKm([origin.lon, origin.lat], [destination.lon, destination.lat]) < 0.5;
  const sameEntry = origin.id === destination.id && origin.id !== 0 && origin.matchType !== 'coordinates' && destination.matchType !== 'coordinates';
  if ((samePoint || sameEntry) && stops.length === 0) {
    throw new PlanError('SAME_PLACE', `Origin and destination are the same place (${origin.displayEn}). Choose two different cities.`);
  }
  const places = [placePlan(origin, 'origin', 'origin'), ...stops.map((s, i) => placePlan(s, 'stop', `stop${i + 1}`)), placePlan(destination, 'destination', 'destination')];
  const waypoints = places.map((p) => p.lngLat);
  if (req.language !== 'en') for (const p of places) if (!p.nameAr) warnings.push(`No Arabic name for ${p.nameEn} in GeoNames; showing the English name.`);

  // ---- route ----
  const routeType = req.routeType === 'waypoints' ? 'flight' : req.routeType;
  const route = await buildRoute(waypoints, routeType);
  route.type = req.routeType;
  const routeIssues = validateRoute(route, waypoints);
  if (routeIssues.length) throw new PlanError('ROUTE_INVALID', `Route validation failed: ${routeIssues.join('; ')}`);

  // ---- viewport & camera ----
  const { width, height } = dimensions(req.aspectRatio, req.resolution);
  const zone: SafeZone = req.safeZone ?? (req.aspectRatio === '9:16' ? 'social' : req.aspectRatio === '16:9' ? 'youtube' : 'none');
  const safe = safeArea(zone, width, height);
  const viewport: Viewport = { width, height, padding: safe };
  const zoomLimitAt = zoomLimiter(spec.coverage, spec.maxZoom);
  for (const p of places) {
    const z = zoomLimitAt(p.lngLat);
    if (!Number.isFinite(z) || z < 0) throw new PlanError('DATA_MISSING', `No installed ${spec.coverage} data covers ${p.nameEn}. Install the required data pack (map-animation data install).`);
  }
  const spf = 4;
  const dir = directCamera({
    route, origin: waypoints[0], destination: waypoints[waypoints.length - 1], stops: waypoints.slice(1, -1), durationSec: req.duration, fps: req.fps, samplesPerFrame: spf, viewport, personality: spec.camera, style: req.cameraStyle, zoomLimitAt,
    footprintSlack: spec.coverage === 'vector' ? 2 : spec.coverage === 'imagery' ? 0.35 : 0,
  });
  warnings.push(...dir.warnings);
  // Options without installed data are reported, never silently ignored.
  if (req.clouds) warnings.push('Clouds are not available: no licensed offline cloud layer is installed (NASA Blue Marble is cloud-free). The video is rendered without clouds.');
  if (req.terrain) warnings.push('3D terrain is not available: no elevation pack is installed. Relief comes from the shaded Blue Marble imagery only.');

  // ---- coverage notes ----
  const cov = installedCoverage();
  const coverage = {
    imagerySharpZoom: Math.min(sharpZoomAt(cov.imagery, waypoints[0]), sharpZoomAt(cov.imagery, waypoints[waypoints.length - 1])),
    vectorSharpZoom: Math.min(sharpZoomAt(cov.vector, waypoints[0]), sharpZoomAt(cov.vector, waypoints[waypoints.length - 1])),
    notes: [] as string[],
  };
  const endZoom = dir.camera.zoom[dir.camera.zoom.length - 1];
  if (spec.coverage === 'imagery' && endZoom < spec.camera.closeZoom[route.distanceClass] - 0.5) {
    coverage.notes.push(`Close-ups limited to zoom ${endZoom.toFixed(1)}: no high-resolution imagery pack covers this area, so the camera stays within the sharp range of NASA Blue Marble.`);
  }
  if (spec.coverage === 'vector' && endZoom < spec.camera.closeZoom[route.distanceClass] - 0.5) {
    // the destination itself may be detailed while the edges of a closer
    // frame would fall outside the detailed area: say which one it is
    const destSharp = sharpZoomAt(cov.vector, waypoints[waypoints.length - 1]);
    coverage.notes.push(
      destSharp >= spec.camera.closeZoom[route.distanceClass]
        ? `Detailed map data does not reach far enough around the destination for a closer frame; arrival framed at zoom ${endZoom.toFixed(1)} so the whole picture stays sharp.`
        : `City-level detail is not installed for this area; arrival framed at zoom ${endZoom.toFixed(1)}.`,
    );
  }
  warnings.push(...coverage.notes);

  // ---- countries & labels ----
  const crossed = countriesAlong(route.coordinates, 120, [places[0].countryCode, places[places.length - 1].countryCode]);
  const countries = crossed.map((c, i) => ({ a3: c.a3, nameEn: c.a2 === 'TR' ? 'Türkiye' : c.nameEn, nameAr: c.nameAr, role: (i === 0 ? 'origin' : i === crossed.length - 1 ? 'destination' : 'transit') as 'origin' | 'destination' | 'transit' }));
  const ph = dir.phases;
  const D = req.duration;
  const tAtProgress = (p: number) => {
    const vals = dir.routeProgress.values;
    for (let i = 0; i < vals.length; i++) if (vals[i] >= p) return i / (req.fps * spf);
    return D;
  };
  const labels: LabelPlan[] = [];
  if (req.labels !== 'none') {
    labels.push({ id: 'origin', kind: 'origin', lngLat: waypoints[0], textEn: origin.displayEn, textAr: origin.displayAr, subEn: origin.countryEn, subAr: origin.countryAr, inAt: 0.12 * (D / 6), outAt: ph.approach[0] + 0.25 * (D / 6), priority: 100, source: `GeoNames ${origin.id}` });
    stops.forEach((s, i) => {
      const leg = route.legs[i];
      const p = route.cumulativeKm[leg.endIndex] / route.totalKm;
      labels.push({ id: `stop${i + 1}`, kind: 'stop', lngLat: waypoints[i + 1], textEn: s.displayEn, textAr: s.displayAr, subEn: s.countryEn, subAr: s.countryAr, inAt: tAtProgress(p) - 0.1, outAt: D, priority: 90, source: `GeoNames ${s.id}` });
    });
    labels.push({ id: 'destination', kind: 'destination', lngLat: waypoints[waypoints.length - 1], textEn: destination.displayEn, textAr: destination.displayAr, subEn: destination.countryEn, subAr: destination.countryAr, inAt: tAtProgress(0.9), outAt: D + 1, priority: 100, source: `GeoNames ${destination.id}` });
  }
  if (req.labels === 'all' && route.distanceClass !== 'local' && spec.countries.labels) {
    const ov = dir.keyframes.overview;
    const used: { x: number; y: number; w: number; h: number }[] = [];
    const scale = Math.min(width, height) / 1080;
    const heroBox = (p: LngLat) => {
      const s = project(p, ov, viewport, spec.camera.projection);
      return { x: s.x - 160 * scale, y: s.y - 60 * scale, w: 320 * scale, h: 120 * scale };
    };
    used.push(heroBox(waypoints[0]), heroBox(waypoints[waypoints.length - 1]));
    const overlaps = (a: { x: number; y: number; w: number; h: number }) => used.some((b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y);
    const nearRoute = (x: number, y: number) => {
      for (let i = 0; i < route.coordinates.length; i += Math.max(1, Math.floor(route.coordinates.length / 80))) {
        const s = project(route.coordinates[i], ov, viewport, spec.camera.projection);
        if (Math.hypot(s.x - x, s.y - y) < 46 * scale) return true;
      }
      return false;
    };
    const candidates: LabelPlan[] = [];
    const inT = ph.zoomOut[0] + 0.55 * (ph.zoomOut[1] - ph.zoomOut[0]);
    const outT = ph.approach[0] + 0.3 * (ph.approach[1] - ph.approach[0]);
    for (const c of crossed) {
      const isEnd = c.a3 === crossed[0].a3 || c.a3 === crossed[crossed.length - 1].a3;
      candidates.push({ id: `country-${c.a3}`, kind: 'country', lngLat: c.label, textEn: c.a2 === 'TR' ? 'Türkiye' : c.nameEn, textAr: c.nameAr, inAt: inT, outAt: outT, priority: isEnd ? 60 : 50 - c.labelRank, source: 'Natural Earth admin-0' });
    }
    for (const s of seasAlong(route.coordinates).slice(0, 2)) {
      candidates.push({ id: `sea-${s.nameEn}`, kind: 'sea', lngLat: s.label, textEn: s.nameEn, textAr: s.nameAr, inAt: inT + 0.1, outAt: outT, priority: 45 - s.scalerank, source: 'Natural Earth marine polygons' });
    }
    candidates.sort((a, b) => b.priority - a.priority);
    let kept = 0;
    for (const c of candidates) {
      if (kept >= spec.countries.maxContextLabels) break;
      const s = project(c.lngLat, ov, viewport, spec.camera.projection);
      if (!s.visible) continue;
      const len = Math.max(c.textEn.length, (c.textAr ?? '').length);
      const box = { x: s.x - len * 9 * scale, y: s.y - 22 * scale, w: len * 18 * scale, h: 44 * scale };
      if (box.x < safe.left || box.x + box.w > width - safe.right || box.y < safe.top || box.y + box.h > height - safe.bottom) continue;
      if (overlaps(box) || nearRoute(s.x, s.y)) continue;
      used.push(box);
      labels.push(c);
      kept++;
    }
  }

  const q = req.quality;
  const effects = effectsFor(q, spec.effects.motionBlur, req, spec.effects.shutter, spec.effects.depthOfField, spec.effects.grain, spec.effects.vignette, spec.effects.focusIn);
  if (req.soundDesign && req.format !== 'still' && req.format !== 'png-sequence') effects.soundDesign = true;
  const datasetIds = new Set<string>(['geonames', 'naturalearth', 'fonts', ...spec.datasets]);
  const attribution = [...datasetIds].map((d) => DATASETS[d]?.attribution).filter((a): a is string => !!a && !a.startsWith('Fonts') && !a.startsWith('Made with'));
  const icon = req.travelIcon && req.travelIcon !== 'auto' ? req.travelIcon : req.routeType === 'driving' ? 'car' : req.routeType === 'walking' ? 'walker' : spec.travelIconDefault;

  const plan: AnimationPlan = {
    schema: 1,
    id: '',
    createdFrom: request,
    width,
    height,
    fps: req.fps,
    durationInFrames: Math.round(D * req.fps),
    durationSec: D,
    theme: spec.id,
    language: req.language,
    numerals: req.numerals ?? 'arab',
    places,
    route,
    camera: dir.camera,
    routeProgress: dir.routeProgress,
    phases: ph,
    labels,
    effects,
    safeArea: safe,
    style: {
      routeColor: req.routeColor ?? null,
      labels: req.labels,
      showDistance: req.showDistance ?? true,
      travelIcon: icon,
      terrain: req.terrain ?? false,
      clouds: req.clouds ?? false,
      background: req.background ?? 'map',
      branding: req.branding ?? null,
      attribution: req.attribution === false ? null : attribution.join(' · '),
    },
    countries,
    coverage,
    dataBaseUrl: '',
    warnings: [...new Set(warnings)],
    sources: [...datasetIds].map((d) => `${DATASETS[d].name} — ${DATASETS[d].license}`),
  };
  plan.id = createHash('sha1').update(JSON.stringify({ ...plan, createdFrom: undefined })).digest('hex').slice(0, 12);
  return plan;
}

/** Plain-language summary used by CLI --json and the studio. */
export function describePlan(plan: AnimationPlan) {
  const o = plan.places[0];
  const d = plan.places[plan.places.length - 1];
  const end = sampleTrack(plan.camera, plan.fps, plan.durationSec);
  return {
    id: plan.id,
    from: { name: o.nameEn, nameAr: o.nameAr, country: o.countryEn, lon: o.lngLat[0], lat: o.lngLat[1], geonameId: o.geonameId },
    to: { name: d.nameEn, nameAr: d.nameAr, country: d.countryEn, lon: d.lngLat[0], lat: d.lngLat[1], geonameId: d.geonameId },
    distanceKm: Math.round(plan.route.geodesicKm * 10) / 10,
    straightLineCheckKm: Math.round(geodesicDistanceKm(o.lngLat, d.lngLat) * 10) / 10,
    distanceClass: plan.route.distanceClass,
    crossesAntimeridian: plan.route.crossesAntimeridian,
    countries: plan.countries.map((c) => c.nameEn),
    theme: plan.theme,
    width: plan.width,
    height: plan.height,
    fps: plan.fps,
    durationSec: plan.durationSec,
    frames: plan.durationInFrames,
    arrivalZoom: Math.round(end.zoom * 100) / 100,
    routeNote: plan.route.disclaimer,
    warnings: plan.warnings,
  };
}
