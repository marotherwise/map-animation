/**
 * Theme 03 — Editorial Explainer (browser runtime).
 * Warm paper cartography (OSM land/water/borders), Natural Earth country
 * highlights that switch on as the story moves, an ink-dashed route with a
 * paper halo, and a hand-drawn annotation circle around the destination.
 */
import type { Map as MlMap, StyleSpecification, GeoJSONSource } from 'maplibre-gl';
import type { AnimationPlan } from '../../packages/animation-engine/types.ts';
import type { OverlayContext, ThemeRuntime } from '../../packages/theme-engine/types.ts';
import { voxSpec } from './spec.ts';
import { phaseInfo, routeGeometry, arrivalTime } from '../../packages/theme-engine/overlay-kit.ts';
import { drawStroke } from '../../packages/effects/route-draw.ts';
import { drawIcon } from '../../packages/effects/icons.ts';
import { rng } from '../../packages/effects/frame-fx.ts';
import { clamp01, ease, progress } from '../../packages/camera-engine/easing.ts';

const zl = (stops: [number, number][]) => ['interpolate', ['linear'], ['zoom'], ...stops.flat()] as unknown as number;

/** Zoom range over which the country outline hands over from Natural Earth to the OSM coastline. */
const OUTLINE_HANDOVER: [number, number] = [6.5, 8];

const C = {
  water: '#BCD3DA',
  paper: '#EFE8DA',
  land2: '#E8DFCC',
  border: '#FFFFFF',
  borderDark: '#B3A68D',
  ink: '#141414',
  origin: '#F4C84A',
  transit: '#D9CBB0',
  dest: '#E2412F',
};

function buildStyle(plan: AnimationPlan): StyleSpecification {
  const base = plan.dataBaseUrl;
  return {
    version: 8,
    projection: { type: 'mercator' },
    transition: { duration: 0, delay: 0 },
    sources: {
      osm: { type: 'vector', tiles: [`${base}/tiles/osm/{z}/{x}/{y}`], minzoom: 0, maxzoom: 15 },
      hl: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
    },
    layers: [
      { id: 'water-bg', type: 'background', paint: { 'background-color': C.water } },
      { id: 'earth', type: 'fill', source: 'osm', 'source-layer': 'earth', paint: { 'fill-color': C.paper } },
      {
        id: 'land-tone',
        type: 'fill',
        source: 'osm',
        'source-layer': 'landcover',
        paint: { 'fill-color': ['match', ['get', 'kind'], ['forest', 'wood', 'grassland', 'scrub', 'farmland'], '#E3DCC2', 'barren', '#EEE4CF', C.paper] as unknown as string, 'fill-opacity': 0.7 },
      },
      // country highlights (Natural Earth admin-0), opacity animated per frame. They
      // sit below the OSM water, so the sea is cut out along the detailed coastline
      // instead of the generalised Natural Earth one (which is off by up to a
      // kilometre at city zoom).
      { id: 'hl-transit', type: 'fill', source: 'hl', filter: ['==', ['get', 'role'], 'transit'], paint: { 'fill-color': C.transit, 'fill-opacity': 0 } },
      { id: 'hl-origin', type: 'fill', source: 'hl', filter: ['==', ['get', 'role'], 'origin'], paint: { 'fill-color': C.origin, 'fill-opacity': 0 } },
      { id: 'hl-dest', type: 'fill', source: 'hl', filter: ['==', ['get', 'role'], 'destination'], paint: { 'fill-color': C.dest, 'fill-opacity': 0 } },
      { id: 'water', type: 'fill', source: 'osm', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': C.water } },
      { id: 'roads', type: 'line', source: 'osm', 'source-layer': 'roads', minzoom: 6, filter: ['in', ['get', 'kind'], ['literal', ['highway', 'major_road']]], paint: { 'line-color': '#D8CCB4', 'line-width': zl([[6, 0.4], [10, 1.2], [14, 3]]), 'line-opacity': zl([[6, 0], [8, 0.8]]) } },
      { id: 'coast', type: 'line', source: 'osm', 'source-layer': 'water', filter: ['==', ['get', 'kind'], 'ocean'], paint: { 'line-color': '#9DB6BF', 'line-width': 1 } },
      { id: 'border-region', type: 'line', source: 'osm', 'source-layer': 'boundaries', minzoom: 5, filter: ['==', ['get', 'kind'], 'region'], paint: { 'line-color': C.borderDark, 'line-width': 0.7, 'line-dasharray': [3, 3], 'line-opacity': 0.45 } },
      { id: 'border-country', type: 'line', source: 'osm', 'source-layer': 'boundaries', filter: ['==', ['get', 'kind'], 'country'], layout: { 'line-join': 'round' }, paint: { 'line-color': C.border, 'line-width': zl([[1, 1], [6, 2.2], [10, 3]]) } },
      // ink outline of the highlighted countries: Natural Earth while zoomed out,
      // handed over to the OSM coastline from zoom OUTLINE_HANDOVER (see updateMap)
      { id: 'hl-outline', type: 'line', source: 'hl', layout: { 'line-join': 'round' }, paint: { 'line-color': C.ink, 'line-width': zl([[1, 1.2], [6, 2.2], [10, 3]]), 'line-opacity': 0 } },
      { id: 'coast-ink', type: 'line', source: 'osm', 'source-layer': 'water', filter: ['==', ['get', 'kind'], 'ocean'], layout: { 'line-join': 'round' }, paint: { 'line-color': C.ink, 'line-width': zl([[1, 1.2], [6, 2.2], [10, 3]]), 'line-opacity': 0 } },
    ],
  } as StyleSpecification;
}

async function setup(map: MlMap, plan: AnimationPlan): Promise<void> {
  if (!plan.countries.length) return;
  const a3 = [...new Set(plan.countries.map((c) => c.a3))].join(',');
  const res = await fetch(`${plan.dataBaseUrl}/ne/countries-subset.geojson?a3=${encodeURIComponent(a3)}`);
  if (!res.ok) throw new Error(`Country highlights unavailable (${res.status})`);
  const fc = (await res.json()) as GeoJSON.FeatureCollection;
  const role = new Map(plan.countries.map((c) => [c.a3, c.role] as const));
  // the same country can be origin and destination (domestic routes): destination wins
  const origin = plan.countries.find((c) => c.role === 'origin')?.a3;
  const dest = plan.countries.find((c) => c.role === 'destination')?.a3;
  for (const f of fc.features) {
    const a = String(f.properties?.ADM0_A3);
    f.properties = { ...f.properties, role: a === dest ? 'destination' : a === origin ? 'origin' : role.get(a) ?? 'transit' };
  }
  (map.getSource('hl') as GeoJSONSource).setData(fc);
}

function updateMap(map: MlMap, plan: AnimationPlan, t: number): boolean {
  const ph = plan.phases;
  const origin = 0.55 * ease.outCubic(progress(t, ph.establish[0] + 0.15, ph.establish[1] + 0.35));
  const transit = 0.6 * ease.outCubic(progress(t, ph.route[0], ph.route[0] + 0.6));
  const dest = 0.5 * ease.outCubic(progress(t, ph.approach[0], ph.approach[0] + 0.6));
  const outline = 0.9 * ease.outCubic(progress(t, ph.zoomOut[0], ph.zoomOut[1]));
  // a domestic route has one country, planned as the origin: it keeps the origin
  // colour, so the red destination label, dot and ring stand out against it
  map.setPaintProperty('hl-origin', 'fill-opacity', origin);
  map.setPaintProperty('hl-transit', 'fill-opacity', transit);
  map.setPaintProperty('hl-dest', 'fill-opacity', dest);
  // Natural Earth is drawn for 1:10 million; past about zoom 7 its coastline
  // visibly misses the real one, so the ink outline crossfades to the OSM coast
  const [z0, z1] = OUTLINE_HANDOVER;
  map.setPaintProperty('hl-outline', 'line-opacity', ['interpolate', ['linear'], ['zoom'], z0, outline, z1, 0]);
  map.setPaintProperty('coast-ink', 'line-opacity', ['interpolate', ['linear'], ['zoom'], z0, 0, z1, outline]);
  return true;
}

let paper: HTMLCanvasElement | undefined;
function paperTexture(w: number, h: number): HTMLCanvasElement {
  if (paper && paper.width === w && paper.height === h) return paper;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const r = rng(20240611);
  // fine tooth + low-frequency mottling
  const cells = 48;
  const lf: number[] = [];
  for (let i = 0; i < (cells + 1) * (cells + 1); i++) lf.push(r());
  for (let y = 0; y < h; y++) {
    const gy = (y / h) * cells;
    const y0 = Math.floor(gy);
    const fy = gy - y0;
    for (let x = 0; x < w; x++) {
      const gx = (x / w) * cells;
      const x0 = Math.floor(gx);
      const fx = gx - x0;
      const i0 = y0 * (cells + 1) + x0;
      const m = (lf[i0] * (1 - fx) + lf[i0 + 1] * fx) * (1 - fy) + (lf[i0 + cells + 1] * (1 - fx) + lf[i0 + cells + 2] * fx) * fy;
      const v = 236 + (r() - 0.5) * 26 + (m - 0.5) * 22;
      const k = (y * w + x) * 4;
      img.data[k] = v;
      img.data[k + 1] = v - 3;
      img.data[k + 2] = v - 10;
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // a few long fibres
  ctx.strokeStyle = 'rgba(120,100,70,0.08)';
  for (let i = 0; i < (w * h) / 6000; i++) {
    const x = r() * w;
    const y = r() * h;
    const a = r() * Math.PI;
    const l = 6 + r() * 22;
    ctx.lineWidth = 0.6 + r() * 0.8;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }
  paper = c;
  return c;
}

function drawOverlay(o: OverlayContext): void {
  const { ctx, plan, scale, routeColor } = o;
  const pal = voxSpec.palette;
  const ph = phaseInfo(o);
  const p = o.routeProgress;

  // paper grain multiplies over the cartography
  if (voxSpec.effects.paperTexture > 0 && plan.style.background !== 'transparent') {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = voxSpec.effects.paperTexture;
    ctx.drawImage(paperTexture(plan.width, plan.height), 0, 0);
    ctx.restore();
  }

  const dash = [16 * scale, 10 * scale];
  if (p > 0.0005) {
    const g = routeGeometry(o, 0, p, 0);
    // paper halo separates ink from the map
    drawStroke(ctx, g.runs, { color: 'rgba(239,232,218,0.9)', width: 12 * scale });
    drawStroke(ctx, g.runs, { color: routeColor, width: 5 * scale, dash, dashOffset: -o.t * 30 * scale, cap: 'butt' });
    const icon = plan.style.travelIcon;
    if (g.head?.visible && ph.icon > 0.003) {
      ctx.save();
      ctx.globalAlpha = ph.icon;
      if (icon !== 'none') {
        drawIcon(ctx, icon, g.head.x, g.head.y, g.head.angle, 46 * scale, pal.text, { stroke: 'rgba(239,232,218,0.95)', strokeWidth: 5 * scale });
      } else {
        // ink arrowhead
        ctx.translate(g.head.x, g.head.y);
        ctx.rotate(g.head.angle);
        ctx.fillStyle = pal.text;
        ctx.beginPath();
        ctx.moveTo(14 * scale, 0);
        ctx.lineTo(-10 * scale, 11 * scale);
        ctx.lineTo(-5 * scale, 0);
        ctx.lineTo(-10 * scale, -11 * scale);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // markers: ink dot for the origin and stops, red dot for the destination
  const dot = (lngLat: [number, number], fill: string, r: number, a: number) => {
    const s = o.project(lngLat);
    if (!s.visible || a <= 0.003) return;
    const k = ease.outBack(2)(clamp01(a));
    ctx.save();
    ctx.globalAlpha = clamp01(a);
    ctx.fillStyle = C.paper;
    ctx.beginPath();
    ctx.arc(s.x, s.y, (r + 4 * scale) * k, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(s.x, s.y, r * k, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  dot(plan.places[0].lngLat, pal.text, 9 * scale, ph.intro);
  for (const s of plan.places.slice(1, -1)) dot(s.lngLat, pal.text, 7 * scale, ph.intro);
  const dest = plan.places[plan.places.length - 1];
  dot(dest.lngLat, pal.accent, 10 * scale, progress(o.t, plan.phases.zoomOut[1] - 0.4, plan.phases.zoomOut[1]));

  // hand-drawn annotation circle around the destination after arrival
  const draw = ease.inOutCubic(progress(o.t, arrivalTime(o) + 0.05, arrivalTime(o) + 0.75));
  const sd = o.project(dest.lngLat);
  if (draw > 0 && sd.visible) {
    ctx.save();
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 4.5 * scale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    const R = 46 * scale;
    const turns = 1.12;
    const steps = 90;
    const r = rng(77);
    const wobble = Array.from({ length: 7 }, () => r());
    for (let i = 0; i <= steps * draw; i++) {
      const a = -Math.PI * 0.6 + (i / steps) * Math.PI * 2 * turns;
      const rr = R * (1 + 0.06 * Math.sin(a * 2 + wobble[0] * 6) + 0.04 * Math.sin(a * 3 + wobble[1] * 6) + 0.05 * (i / steps));
      const x = sd.x + Math.cos(a) * rr * 1.12;
      const y = sd.y + Math.sin(a) * rr * 0.92;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }
}

export const voxRuntime: ThemeRuntime = {
  spec: voxSpec,
  labelStyle: 'editorial',
  buildStyle,
  setup,
  updateMap,
  drawOverlay,
};
