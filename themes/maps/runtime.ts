/**
 * Theme 02 — Navigation Clean (browser runtime).
 * Original light navigation-style cartography over OpenStreetMap data
 * (Protomaps v4 schema): road hierarchy, soft water, green space, buildings;
 * a cased blue route, a badge-style travel icon, origin dot and dropping pin.
 */
import type { StyleSpecification } from 'maplibre-gl';
import type { OverlayContext, ThemeRuntime } from '../../packages/theme-engine/types.ts';
import { mapsSpec } from './spec.ts';
import { groundSquash, phaseInfo, ripple, routeGeometry } from '../../packages/theme-engine/overlay-kit.ts';
import { drawStroke } from '../../packages/effects/route-draw.ts';
import { drawIcon, drawPin } from '../../packages/effects/icons.ts';
import { clamp01, ease, progress } from '../../packages/camera-engine/easing.ts';
import { rgba } from '../../packages/render-engine/browser/type.ts';

const z = (stops: [number, number][]) => ['interpolate', ['exponential', 1.6], ['zoom'], ...stops.flat()] as unknown as number;
const zl = (stops: [number, number][]) => ['interpolate', ['linear'], ['zoom'], ...stops.flat()] as unknown as number;
const kind = (...k: string[]) => ['in', ['get', 'kind'], ['literal', k]] as unknown as boolean;

const C = {
  water: '#A7D2F2',
  waterDeep: '#9CCBEF',
  land: '#F4F2ED',
  urban: '#EEEBE5',
  green: '#D4EBC7',
  park: '#C9E6B9',
  sand: '#F3EAD3',
  industrial: '#ECE9F1',
  medical: '#F8E4E2',
  edu: '#F4EEDC',
  building: '#E5E1DA',
  buildingLine: '#D9D3CA',
  minor: '#FFFFFF',
  minorCase: '#DEDAD3',
  major: '#FFFFFF',
  majorCase: '#D3CDC4',
  highway: '#FFD877',
  highwayCase: '#E6B54D',
  rail: '#C9C4CE',
  border: '#9E92B8',
};

function buildStyle(plan: Parameters<ThemeRuntime['buildStyle']>[0]): StyleSpecification {
  const base = plan.dataBaseUrl;
  const roadWidth = (minor: number) => z([[6, 0.3 * minor], [10, 1 * minor], [13, 2.6 * minor], [16, 9 * minor], [18, 22 * minor]]);
  return {
    version: 8,
    projection: { type: 'mercator' },
    transition: { duration: 0, delay: 0 },
    sources: { osm: { type: 'vector', tiles: [`${base}/tiles/osm/{z}/{x}/{y}`], minzoom: 0, maxzoom: 15 } },
    layers: [
      { id: 'water-bg', type: 'background', paint: { 'background-color': C.water } },
      { id: 'earth', type: 'fill', source: 'osm', 'source-layer': 'earth', paint: { 'fill-color': C.land } },
      {
        id: 'landcover',
        type: 'fill',
        source: 'osm',
        'source-layer': 'landcover',
        paint: {
          'fill-color': ['match', ['get', 'kind'], ['forest', 'wood'], '#CFE6C0', ['grassland', 'scrub', 'farmland'], '#E2EED6', 'barren', '#F1ECE0', 'glacier', '#FFFFFF', 'urban_area', C.urban, C.land] as unknown as string,
          'fill-opacity': zl([[0, 0.9], [9, 0.7], [12, 0.35]]),
        },
      },
      {
        id: 'landuse',
        type: 'fill',
        source: 'osm',
        'source-layer': 'landuse',
        paint: {
          'fill-color': [
            'match', ['get', 'kind'],
            ['park', 'garden', 'grass', 'nature_reserve', 'national_park', 'golf_course', 'pitch', 'playground', 'forest', 'wood', 'cemetery'], C.park,
            ['sand', 'beach', 'bare_rock'], C.sand,
            ['industrial', 'railway', 'military', 'aerodrome'], C.industrial,
            ['hospital'], C.medical,
            ['school', 'university', 'college'], C.edu,
            ['residential', 'commercial', 'retail'], C.urban,
            C.urban,
          ] as unknown as string,
          'fill-opacity': zl([[8, 0], [10, 0.85]]),
        },
      },
      { id: 'water', type: 'fill', source: 'osm', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': C.water } },
      { id: 'waterways', type: 'line', source: 'osm', 'source-layer': 'water', filter: ['==', ['geometry-type'], 'LineString'], minzoom: 9, paint: { 'line-color': C.water, 'line-width': z([[9, 0.6], [14, 2.5]]) } },
      { id: 'buildings', type: 'fill', source: 'osm', 'source-layer': 'buildings', minzoom: 13, paint: { 'fill-color': C.building, 'fill-outline-color': C.buildingLine, 'fill-opacity': zl([[13, 0], [14, 0.9]]) } },
      // casings
      { id: 'minor-case', type: 'line', source: 'osm', 'source-layer': 'roads', minzoom: 12, filter: kind('minor_road'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.minorCase, 'line-width': z([[12, 1.6], [14, 4.4], [16, 11], [18, 26]]) } },
      { id: 'major-case', type: 'line', source: 'osm', 'source-layer': 'roads', minzoom: 8, filter: kind('major_road', 'medium_road'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.majorCase, 'line-width': roadWidth(1.5), 'line-opacity': zl([[8, 0], [9, 1]]) } },
      { id: 'highway-case', type: 'line', source: 'osm', 'source-layer': 'roads', filter: kind('highway'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.highwayCase, 'line-width': roadWidth(2), 'line-opacity': zl([[4, 0], [6, 0.9]]) } },
      // fills
      { id: 'rail', type: 'line', source: 'osm', 'source-layer': 'roads', minzoom: 10, filter: kind('rail'), paint: { 'line-color': C.rail, 'line-width': z([[10, 0.6], [16, 2]]), 'line-dasharray': [3, 2] } },
      { id: 'minor', type: 'line', source: 'osm', 'source-layer': 'roads', minzoom: 12, filter: kind('minor_road'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.minor, 'line-width': z([[12, 0.8], [14, 3], [16, 8.5], [18, 22]]) } },
      { id: 'major', type: 'line', source: 'osm', 'source-layer': 'roads', minzoom: 7, filter: kind('major_road', 'medium_road'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.major, 'line-width': roadWidth(1.05), 'line-opacity': zl([[7, 0], [8.5, 1]]) } },
      { id: 'highway', type: 'line', source: 'osm', 'source-layer': 'roads', filter: kind('highway'), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': C.highway, 'line-width': roadWidth(1.45), 'line-opacity': zl([[4, 0], [6, 1]]) } },
      { id: 'runways', type: 'line', source: 'osm', 'source-layer': 'roads', minzoom: 10, filter: kind('aeroway'), paint: { 'line-color': '#DAD6E0', 'line-width': z([[10, 1], [14, 14]]) } },
      // boundaries
      { id: 'border-country', type: 'line', source: 'osm', 'source-layer': 'boundaries', filter: ['==', ['get', 'kind'], 'country'], layout: { 'line-join': 'round' }, paint: { 'line-color': C.border, 'line-width': zl([[1, 0.6], [6, 1.3], [12, 2]]), 'line-opacity': 0.85 } },
      { id: 'border-region', type: 'line', source: 'osm', 'source-layer': 'boundaries', minzoom: 4, filter: ['==', ['get', 'kind'], 'region'], paint: { 'line-color': C.border, 'line-width': zl([[4, 0.4], [10, 1]]), 'line-dasharray': [2, 2], 'line-opacity': 0.45 } },
    ],
  } as StyleSpecification;
}

function drawOverlay(o: OverlayContext): void {
  const { ctx, plan, scale, routeColor } = o;
  const pal = mapsSpec.palette;
  const ph = phaseInfo(o);
  const p = o.routeProgress;
  const squash = groundSquash(o.pitch);
  const origin = plan.places[0];
  const dest = plan.places[plan.places.length - 1];
  const W = 7.5 * scale;

  // planned route draws on during the reveal (light), travelled part in full blue on top
  if (ph.ghost > 0.001) {
    const ghost = routeGeometry(o, 0, ph.ghost, 0);
    drawStroke(ctx, ghost.runs, { color: '#FFFFFF', width: W + 5 * scale, shadow: { color: 'rgba(20,40,80,0.25)', dx: 0, dy: 2 * scale, blur: 4 * scale } });
    drawStroke(ctx, ghost.runs, { color: rgba(routeColor, 0.38), width: W });
  }
  let head: ReturnType<typeof routeGeometry>['head'] = null;
  if (p > 0.0005) {
    const done = routeGeometry(o, 0, p, 0);
    drawStroke(ctx, done.runs, { color: '#0F4BB0', width: W + 3.2 * scale });
    drawStroke(ctx, done.runs, { color: routeColor, width: W });
    head = done.head;
  }

  // origin: "you are here" dot
  const so = o.project(origin.lngLat);
  if (so.visible && ph.intro > 0.003) {
    const r = 11 * scale * ease.outBack(1.7)(clamp01(ph.intro));
    ctx.save();
    ctx.globalAlpha = clamp01(ph.intro);
    ctx.fillStyle = rgba(pal.markerOrigin, 0.18);
    ctx.beginPath();
    ctx.ellipse(so.x, so.y, r * 2.6, r * 2.6 * squash, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = 'rgba(20,40,80,0.35)';
    ctx.shadowBlur = 8 * scale;
    ctx.shadowOffsetY = 2 * scale;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(so.x, so.y, r * 1.28, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = pal.markerOrigin;
    ctx.beginPath();
    ctx.arc(so.x, so.y, r, 0, Math.PI * 2);
    ctx.fill();
    ripple(ctx, so.x, so.y, (o.t / 1.8) % 1, r * 1.3, r * 4, rgba(pal.markerOrigin, 0.7), 2.2 * scale, squash);
    ctx.restore();
  }
  for (const stop of plan.places.slice(1, -1)) {
    const s = o.project(stop.lngLat);
    if (!s.visible) continue;
    ctx.save();
    ctx.globalAlpha = clamp01(ph.intro);
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(s.x, s.y, 9 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = routeColor;
    ctx.beginPath();
    ctx.arc(s.x, s.y, 5.5 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // destination pin drops in at the end of the reveal, bounces on arrival
  const sd = o.project(dest.lngLat);
  const drop = progress(o.t, plan.phases.zoomOut[1] - 0.5, plan.phases.zoomOut[1] + 0.1);
  if (sd.visible && drop > 0) {
    const fall = 1 - ease.spring(8, 1.6)(drop);
    const bounce = Math.sin(Math.PI * clamp01(ph.arrival * 2.2)) * (1 - ph.arrival) * 12 * scale;
    const h = 62 * scale;
    ctx.save();
    ctx.globalAlpha = clamp01(drop * 3);
    if (ph.arrival > 0) ripple(ctx, sd.x, sd.y, ph.arrival, 6 * scale, 70 * scale, rgba(pal.markerDestination, 0.85), 3 * scale, squash);
    drawPin(ctx, sd.x, sd.y - fall * 80 * scale - bounce, h, pal.markerDestination, '#FFFFFF', `rgba(40,20,10,${0.28 * (1 - fall)})`);
    ctx.restore();
  }

  // travel icon in a white badge, rotated with the route
  const icon = plan.style.travelIcon;
  if (icon !== 'none' && head?.visible && ph.icon > 0.003) {
    const R = 24 * scale;
    ctx.save();
    ctx.globalAlpha = ph.icon;
    ctx.shadowColor = 'rgba(16,32,64,0.32)';
    ctx.shadowBlur = 12 * scale;
    ctx.shadowOffsetY = 3 * scale;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(head.x, head.y, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = rgba(routeColor, 0.25);
    ctx.lineWidth = 2 * scale;
    ctx.stroke();
    drawIcon(ctx, icon, head.x, head.y, head.angle, R * 1.45, routeColor);
    ctx.restore();
  }
}

export const mapsRuntime: ThemeRuntime = {
  spec: mapsSpec,
  labelStyle: 'callout',
  buildStyle,
  drawOverlay,
};
