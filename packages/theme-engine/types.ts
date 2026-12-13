/**
 * Theme contract. A theme owns its map style, palette, typography, camera
 * personality, route/marker drawing, label treatment, effects and background.
 * All themes share the same geographic, route and camera systems.
 *
 * `ThemeSpec` is pure data (used by the Node planner and the browser).
 * `ThemeRuntime` holds browser-side behaviour (style builder, canvas drawing).
 */
import type { StyleSpecification, Map as MlMap } from 'maplibre-gl';
import type { CameraPersonality } from '../camera-engine/director.ts';
import type { AnimationPlan, ThemeId } from '../animation-engine/types.ts';
import type { LngLat } from '../geo-engine/geodesy.ts';

export interface FontSpec {
  family: string;
  weight: number;
  /** Px at 1080 px short side; scaled with the frame. */
  size: number;
  letterSpacing?: number;
  uppercase?: boolean;
  lineHeight?: number;
  style?: 'normal' | 'italic';
}

export interface ThemeTypography {
  en: { title: FontSpec; label: FontSpec; sub: FontSpec; small: FontSpec; numeric: FontSpec };
  ar: { title: FontSpec; label: FontSpec; sub: FontSpec; small: FontSpec; numeric: FontSpec };
}

export interface ThemePalette {
  background: string;
  route: string;
  routeGlow: string;
  routeTrail: string;
  markerOrigin: string;
  markerDestination: string;
  markerRing: string;
  text: string;
  textMuted: string;
  textShadow: string;
  accent: string;
  panel: string;
}

export interface ThemeEffects {
  grain: number;
  vignette: number;
  depthOfField: number;
  focusIn: boolean;
  /** CSS filter applied to the composited map. */
  grade: string;
  /** 0..1 velocity-driven motion blur strength scale. */
  motionBlur: number;
  shutter: number;
  paperTexture: number;
  space: boolean;
}

export interface ThemeSpec {
  id: ThemeId;
  name: string;
  nameAr: string;
  description: string;
  descriptionAr: string;
  /** Which data limits zoom sharpness for this theme. */
  coverage: 'imagery' | 'vector' | 'naturalearth';
  /** Absolute max zoom for the theme's own data (e.g. Natural Earth 1:10m). */
  maxZoom: number;
  camera: CameraPersonality;
  palette: ThemePalette;
  typography: ThemeTypography;
  effects: ThemeEffects;
  fonts: { family: string; file: string; weight: string; style?: string }[];
  /** Country label/highlight behaviour. */
  countries: { highlight: boolean; labels: boolean; maxContextLabels: number };
  travelIconDefault: 'plane' | 'none';
  /** Data sets drawn by this theme (ids in packages/data-manager/sources.ts): drive the credit line. */
  datasets: ('bluemarble' | 'protomaps' | 'naturalearth' | 'geonames')[];
}

export interface Projector {
  (p: LngLat): { x: number; y: number; visible: boolean };
}

export interface OverlayContext {
  ctx: CanvasRenderingContext2D;
  plan: AnimationPlan;
  spec: ThemeSpec;
  /** Exact MapLibre projection of a ground point (+ horizon visibility). */
  project: Projector;
  /** Projection of a point raised `altitudeM` metres above the ground (flight arcs). */
  projectRaised: (p: LngLat, altitudeM: number) => { x: number; y: number; visible: boolean };
  /** Seconds. */
  t: number;
  routeProgress: number;
  zoom: number;
  pitch: number;
  bearing: number;
  /** Frame scale: 1 at 1080 px short side. */
  scale: number;
  /** Output frame number (for deterministic per-frame variation). */
  frame: number;
  /** Final route colour (request override or theme palette). */
  routeColor: string;
}

export type LabelStyle = 'cinematic' | 'callout' | 'editorial';

export interface ThemeRuntime {
  spec: ThemeSpec;
  /** How place / country labels and the HUD are drawn. */
  labelStyle: LabelStyle;
  /** Extra one-time setup after the style loads (e.g. fetch highlight geometry). */
  setup?(map: MlMap, plan: AnimationPlan): Promise<void>;
  buildStyle(plan: AnimationPlan): StyleSpecification;
  /** Deterministic per-time map updates (paint properties etc.). Return true if the map changed. */
  updateMap?(map: MlMap, plan: AnimationPlan, t: number): boolean;
  /** Draw route, markers and travel icon for one (sub)frame. */
  drawOverlay(o: OverlayContext): void;
  /** Background painted under the map canvas (space, paper). */
  drawBackground?(ctx: CanvasRenderingContext2D, plan: AnimationPlan, t: number, scale: number, bearing: number): void;
}
