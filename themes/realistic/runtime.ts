/**
 * Theme 01 — Realistic Cinematic (browser runtime).
 * NASA Blue Marble on MapLibre's globe with atmosphere, a deep-space star
 * field, a raised glowing flight arc with its ground track, and a lit plane.
 */
import type { StyleSpecification } from 'maplibre-gl';
import type { OverlayContext, ThemeRuntime } from '../../packages/theme-engine/types.ts';
import { realisticSpec } from './spec.ts';
import { arcHeightM, groundSquash, phaseInfo, ripple, routeGeometry, arrivalTime } from '../../packages/theme-engine/overlay-kit.ts';
import { drawStroke } from '../../packages/effects/route-draw.ts';
import { drawIcon } from '../../packages/effects/icons.ts';
import { drawStars } from '../../packages/effects/frame-fx.ts';
import { clamp01, ease, progress } from '../../packages/camera-engine/easing.ts';
import { rgba } from '../../packages/render-engine/browser/type.ts';

const z = (stops: [number, number][]) => ['interpolate', ['linear'], ['zoom'], ...stops.flat()] as unknown as number;

function buildStyle(plan: Parameters<ThemeRuntime['buildStyle']>[0]): StyleSpecification {
  const base = plan.dataBaseUrl;
  return {
    version: 8,
    projection: { type: 'globe' },
    transition: { duration: 0, delay: 0 },
    sky: {
      'sky-color': '#0a1c3f',
      'horizon-color': '#8fbcf0',
      'fog-color': '#b4cfe8',
      'fog-ground-blend': 0.25,
      'horizon-fog-blend': 0.45,
      'sky-horizon-blend': 0.6,
      'atmosphere-blend': z([[0, 1], [5, 1], [8, 0.55], [11, 0]]),
    },
    sources: {
      imagery: { type: 'raster', tiles: [`${base}/tiles/raster/imagery-world/{z}/{x}/{y}`], tileSize: 256, minzoom: 0, maxzoom: 8 },
      osm: { type: 'vector', tiles: [`${base}/tiles/osm/{z}/{x}/{y}`], minzoom: 0, maxzoom: 15 },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#04122a' } },
      {
        id: 'imagery',
        type: 'raster',
        source: 'imagery',
        paint: { 'raster-fade-duration': 0, 'raster-resampling': 'linear', 'raster-contrast': 0.1, 'raster-saturation': 0.08, 'raster-brightness-min': 0.015 },
      },
      {
        // warm city/road detail fades in where the imagery runs out of resolution
        id: 'roads',
        type: 'line',
        source: 'osm',
        'source-layer': 'roads',
        minzoom: 7.5,
        filter: ['in', ['get', 'kind'], ['literal', ['highway', 'major_road']]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffe2b0', 'line-width': z([[7.5, 0.4], [10, 1.1], [13, 2.4], [16, 5]]), 'line-opacity': z([[7.5, 0], [9, 0.38], [12, 0.62]]), 'line-blur': 0.5 },
      },
      {
        id: 'water-detail',
        type: 'fill',
        source: 'osm',
        'source-layer': 'water',
        minzoom: 9,
        paint: { 'fill-color': '#0d2f52', 'fill-opacity': z([[9, 0], [11, 0.45]]) },
      },
      {
        id: 'boundaries',
        type: 'line',
        source: 'osm',
        'source-layer': 'boundaries',
        filter: ['==', ['get', 'kind'], 'country'],
        layout: { 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': z([[1, 0.4], [5, 0.9], [9, 1.4]]), 'line-opacity': z([[0, 0.25], [4, 0.42], [9, 0.5]]), 'line-blur': 0.3 },
      },
    ],
  } as StyleSpecification;
}

function drawBackground(ctx: CanvasRenderingContext2D, plan: Parameters<ThemeRuntime['buildStyle']>[0], t: number, scale: number, bearing: number): void {
  const { width: W, height: H } = plan;
  const g = ctx.createRadialGradient(W * 0.5, H * 0.38, 0, W * 0.5, H * 0.45, Math.hypot(W, H) * 0.7);
  g.addColorStop(0, '#071430');
  g.addColorStop(0.55, '#030a1a');
  g.addColorStop(1, '#010309');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // stars drift opposite to the camera's rotation, slowly
  drawStars(ctx, 1337, 1.0, (-bearing * 6 + t * 4) * scale);
}

function drawOverlay(o: OverlayContext): void {
  const { ctx, plan, scale, routeColor } = o;
  const pal = realisticSpec.palette;
  const ph = phaseInfo(o);
  const p = o.routeProgress;
  const peak = plan.route.type === 'flight' ? arcHeightM(plan.route.totalKm) : 0;
  const origin = plan.places[0];
  const dest = plan.places[plan.places.length - 1];
  const squash = groundSquash(o.pitch);

  // ---- ghost of the whole journey (thin, faint) ----
  if (ph.ghost > 0.001) {
    const ghost = routeGeometry(o, 0, ph.ghost, peak);
    ctx.save();
    ctx.globalAlpha = 0.5 * (1 - 0.6 * clamp01(p * 1.4));
    drawStroke(ctx, ghost.runs, { color: pal.routeTrail, width: 1.6 * scale, dash: [2 * scale, 7 * scale] });
    ctx.restore();
  }

  // ---- ground track shadow + lit arc ----
  if (p > 0.0005) {
    if (peak > 0) {
      const groundTrack = routeGeometry(o, 0, p, 0);
      ctx.save();
      ctx.globalAlpha = 0.55;
      drawStroke(ctx, groundTrack.runs, { color: 'rgba(0,6,16,0.5)', width: 2.4 * scale, glow: 'rgba(0,6,16,0.35)', glowWidth: 7 * scale, glowBlur: 5 * scale });
      ctx.restore();
    }
    const arc = routeGeometry(o, 0, p, peak);
    drawStroke(ctx, arc.runs, { color: routeColor, width: 3.4 * scale, glow: pal.routeGlow, glowWidth: 18 * scale, glowBlur: 11 * scale });
    // hot core near the head
    const hot = routeGeometry(o, Math.max(0, p - 0.08), p, peak);
    drawStroke(ctx, hot.runs, { color: '#ffffff', width: 2.2 * scale, glow: 'rgba(255,236,200,0.9)', glowWidth: 8 * scale, glowBlur: 6 * scale });

    // ---- plane + its shadow on the ground ----
    const icon = plan.style.travelIcon;
    if (icon !== 'none' && arc.head?.visible && ph.icon > 0.003) {
      const size = 52 * scale * (0.92 + 0.12 * Math.sin(Math.PI * clamp01(p)));
      ctx.save();
      ctx.globalAlpha = ph.icon;
      if (arc.ground?.visible && peak > 0) {
        ctx.save();
        ctx.globalAlpha *= 0.45;
        ctx.translate(arc.ground.x, arc.ground.y);
        ctx.scale(1, squash);
        ctx.translate(-arc.ground.x, -arc.ground.y);
        drawIcon(ctx, icon, arc.ground.x, arc.ground.y, arc.head.angle, size * 0.85, 'rgba(0,5,14,0.9)', {});
        ctx.restore();
      }
      // glow halo behind the plane
      const halo = ctx.createRadialGradient(arc.head.x, arc.head.y, 0, arc.head.x, arc.head.y, size * 0.9);
      halo.addColorStop(0, 'rgba(255,230,190,0.45)');
      halo.addColorStop(1, 'rgba(255,230,190,0)');
      ctx.fillStyle = halo;
      ctx.fillRect(arc.head.x - size, arc.head.y - size, size * 2, size * 2);
      drawIcon(ctx, icon, arc.head.x, arc.head.y, arc.head.angle, size, '#ffffff', { stroke: 'rgba(30,40,60,0.55)', strokeWidth: 1.6 * scale, shadow: 'rgba(0,0,0,0.35)', shadowBlur: 4 * scale, shadowOffset: 3 * scale });
      ctx.restore();
    }
  }

  // ---- markers ----
  const marker = (lngLat: [number, number], color: string, appear: number, pulseT: number, big: boolean) => {
    const s = o.project(lngLat);
    if (!s.visible || appear <= 0.003) return;
    const r = (big ? 9 : 7.5) * scale * ease.outBack(1.6)(clamp01(appear));
    ctx.save();
    ctx.globalAlpha = clamp01(appear);
    const glow = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r * 4.2);
    glow.addColorStop(0, rgba(color, 0.55));
    glow.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, r * 4.2, r * 4.2 * squash, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 6 * scale;
    ctx.beginPath();
    ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 2 * scale;
    ctx.stroke();
    // slow breathing ring + arrival ripples
    ripple(ctx, s.x, s.y, pulseT % 1, r * 1.2, r * 4.5, rgba(color, 0.9), 2 * scale, squash);
    ctx.restore();
  };
  marker(origin.lngLat, pal.markerOrigin, ph.intro, o.t / 1.6, false);
  for (const stop of plan.places.slice(1, -1)) marker(stop.lngLat, pal.markerOrigin, ph.intro, o.t / 1.6, false);
  const destAppear = Math.max(ease.outCubic(progress(o.t, plan.phases.zoomOut[1] - 0.4, plan.phases.zoomOut[1])), 0);
  marker(dest.lngLat, pal.markerDestination, destAppear, Math.max(0, o.t - arrivalTime(o)) / 1.1, true);
  if (ph.arrival > 0 && ph.arrival < 1) {
    const s = o.project(dest.lngLat);
    if (s.visible) {
      ripple(ctx, s.x, s.y, ph.arrival, 10 * scale, 120 * scale, 'rgba(255,214,150,0.95)', 3 * scale, squash);
      ripple(ctx, s.x, s.y, clamp01(ph.arrival * 1.4 - 0.25), 10 * scale, 80 * scale, 'rgba(255,255,255,0.8)', 2 * scale, squash);
    }
  }
}

export const realisticRuntime: ThemeRuntime = {
  spec: realisticSpec,
  labelStyle: 'cinematic',
  buildStyle,
  drawBackground,
  drawOverlay,
};
