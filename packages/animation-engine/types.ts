/**
 * Shared types between the Node planner and the browser composition.
 * An AnimationPlan is a complete, serialisable, deterministic description of
 * one video: rendering it twice produces the same frames.
 */
import type { LngLat } from '../geo-engine/geodesy.ts';

export type ThemeId = 'realistic' | 'maps' | 'vox';
export type AspectRatio = '9:16' | '16:9' | '1:1' | '4:5';
export type Resolution = '720p' | '1080p' | '1440p' | '4k';
export type Language = 'ar' | 'en' | 'bilingual';
export type Numerals = 'arab' | 'latn';
export type RouteType = 'flight' | 'straight' | 'driving' | 'walking' | 'waypoints';
export type QualityPreset = 'draft' | 'standard' | 'high' | 'cinematic';
export type CameraStyle = 'auto' | 'calm' | 'dynamic' | 'dramatic';
export type SafeZone = 'social' | 'tiktok' | 'reels' | 'shorts' | 'youtube' | 'none';
export type OutputFormat = 'mp4' | 'prores' | 'webm' | 'png-sequence' | 'still';
export type DistanceClass = 'local' | 'regional' | 'international' | 'intercontinental' | 'very-long';
export type LabelMode = 'all' | 'endpoints' | 'none';
export type TravelIcon = 'auto' | 'plane' | 'car' | 'walker' | 'none';

/** User-facing request (CLI JSON, GUI form). Everything except from/to is optional. */
export interface AnimationRequest {
  from: string;
  to: string;
  via?: string[];
  theme?: ThemeId;
  duration?: number;
  aspectRatio?: AspectRatio;
  resolution?: Resolution;
  fps?: 24 | 30 | 60;
  language?: Language;
  numerals?: Numerals;
  routeType?: RouteType;
  quality?: QualityPreset;
  cameraStyle?: CameraStyle;
  routeColor?: string;
  labels?: LabelMode;
  showDistance?: boolean;
  soundDesign?: boolean;
  travelIcon?: TravelIcon;
  motionBlur?: number;
  terrain?: boolean;
  clouds?: boolean;
  background?: 'map' | 'transparent';
  safeZone?: SafeZone;
  branding?: { text?: string; position?: 'top' | 'bottom' };
  attribution?: boolean;
  format?: OutputFormat;
  output?: string;
  stillFrame?: number;
  encoder?: 'auto' | 'x264' | 'nvenc';
  concurrency?: number;
}

export interface PlacePlan {
  id: string;
  role: 'origin' | 'destination' | 'stop';
  lngLat: LngLat;
  nameEn: string;
  nameAr: string | null;
  countryEn: string;
  countryAr: string | null;
  countryCode: string;
  population: number;
  /** GeoNames id: every displayed name is traceable to the gazetteer. */
  geonameId: number;
}

export interface RoutePlan {
  type: RouteType;
  /** Dense polyline, longitudes unwrapped (continuous across the antimeridian). */
  coordinates: LngLat[];
  /** Cumulative distance in km at each coordinate. */
  cumulativeKm: number[];
  totalKm: number;
  /** Geodesic origin->destination distance on WGS84 (what the distance label shows for flights). */
  geodesicKm: number;
  distanceClass: DistanceClass;
  crossesAntimeridian: boolean;
  /** Index ranges of each leg for multi-stop routes. */
  legs: { from: number; to: number; startIndex: number; endIndex: number; km: number }[];
  /** Short honest note shown in metadata, e.g. "Illustrative great-circle connection, not an airline track". */
  disclaimer: string;
  source: string;
}

export interface CameraTrack {
  /** Samples per output frame (sub-frame resolution for motion blur). */
  samplesPerFrame: number;
  lon: number[];
  lat: number[];
  zoom: number[];
  bearing: number[];
  pitch: number[];
  roll: number[];
}

export interface TimelineCurve {
  /** Values sampled at the same rate as the camera track. */
  values: number[];
}

export interface LabelPlan {
  id: string;
  kind: 'origin' | 'destination' | 'stop' | 'country' | 'sea' | 'city';
  lngLat: LngLat;
  textEn: string;
  textAr: string | null;
  subEn?: string;
  subAr?: string | null;
  /** Seconds. */
  inAt: number;
  outAt: number;
  priority: number;
  source: string;
}

export interface Phases {
  establish: [number, number];
  zoomOut: [number, number];
  route: [number, number];
  approach: [number, number];
  reveal: [number, number];
}

export interface EffectsPlan {
  soundDesign?: boolean;
  motionBlur: { enabled: boolean; shutter: number; maxSamples: number; pxPerSample: number };
  depthOfField: number;
  grain: number;
  vignette: number;
  focusIn: boolean;
}

export interface SafeArea {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface CoverageInfo {
  imagerySharpZoom: number;
  vectorSharpZoom: number;
  notes: string[];
}

export interface AnimationPlan {
  schema: 1;
  id: string;
  createdFrom: AnimationRequest;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  durationSec: number;
  theme: ThemeId;
  language: Language;
  numerals: Numerals;
  places: PlacePlan[];
  route: RoutePlan;
  camera: CameraTrack;
  routeProgress: TimelineCurve;
  phases: Phases;
  labels: LabelPlan[];
  effects: EffectsPlan;
  safeArea: SafeArea;
  style: {
    routeColor: string | null;
    labels: LabelMode;
    showDistance: boolean;
    travelIcon: Exclude<TravelIcon, 'auto'>;
    terrain: boolean;
    clouds: boolean;
    background: 'map' | 'transparent';
    branding: { text?: string; position?: 'top' | 'bottom' } | null;
    attribution: string | null;
  };
  /** Countries crossed by the route (ISO A3), for highlights. */
  countries: { a3: string; nameEn: string; nameAr: string | null; role: 'origin' | 'destination' | 'transit' }[];
  coverage: CoverageInfo;
  /** Filled in by the render engine / studio: local data server base URL. */
  dataBaseUrl: string;
  warnings: string[];
  sources: string[];
}
