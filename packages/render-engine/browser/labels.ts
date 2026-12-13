/**
 * Place / country / sea labels and the HUD (distance, branding, attribution).
 *
 * Every function here is a pure function of (plan, time, projection): frames
 * can be rendered in any order, in parallel tabs, and still match. Collisions
 * fade labels smoothly by overlap area instead of toggling them, so nothing
 * pops between frames.
 */
import type { AnimationPlan, LabelPlan } from '../../animation-engine/types.ts';
import type { LabelStyle, Projector, ThemeSpec } from '../../theme-engine/types.ts';
import { clamp01, ease, progress } from '../../camera-engine/easing.ts';
import { formatNumber } from '../../geo-engine/text.ts';
import { sampleTrack } from '../../camera-engine/director.ts';
import { project as modelProject, type Viewport } from '../../camera-engine/projection.ts';
import { drawText, fontFor, measureText, placeText, rgba } from './type.ts';

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlapArea = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

function labelAlpha(l: LabelPlan, t: number, D: number): { a: number; e: number } {
  const fin = ease.outCubic(progress(t, l.inAt, l.inAt + 0.45));
  const fout = l.outAt >= D ? 1 : 1 - ease.inOutSine(progress(t, l.outAt - 0.35, l.outAt));
  return { a: clamp01(fin * fout), e: fin };
}

/** Pixel clearance above a point marker for each label style. */
export function markerClearance(style: LabelStyle, scale: number): number {
  // editorial (vox) draws a hand-drawn ring of radius ~52 around the
  // destination after arrival; labels stay clear of it
  return (style === 'callout' ? 66 : style === 'editorial' ? 50 : 34) * scale;
}

const belowGap = (style: LabelStyle, scale: number) => (style === 'callout' ? 18 : style === 'editorial' ? 60 : 22) * scale;

const sideCache = new WeakMap<object, Map<string, boolean>>();

/** Endpoint label box size (same maths as drawing). */
function endpointSize(ctx: CanvasRenderingContext2D, plan: AnimationPlan, spec: ThemeSpec, style: LabelStyle, l: LabelPlan, scale: number): { w: number; h: number } {
  const txt = placeText(plan.language, l.textEn, l.textAr, l.subEn, l.subAr);
  const fMain = fontFor(spec.typography, 'label', txt.main);
  const mMain = measureText(ctx, txt.main, fMain, scale);
  const mSub = txt.sub ? measureText(ctx, txt.sub, fontFor(spec.typography, style === 'callout' ? 'small' : 'sub', txt.sub), scale) : undefined;
  const padX = style === 'callout' ? 20 * scale : style === 'editorial' ? 12 * scale : 0;
  const padY = style === 'callout' ? 13 * scale : style === 'editorial' ? 7 * scale : 0;
  return { w: Math.max(mMain.width, mSub?.width ?? 0) + padX * 2, h: mMain.height + (mSub ? 6 * scale + mSub.height : 0) + padY * 2 };
}

/**
 * Decide above/below for every endpoint label by sampling the camera track
 * over the label's lifetime (camera model projection): below if "above" would
 * ever leave the safe area or hit the HUD; then resolve pairwise overlaps by
 * moving the lower-priority label.
 */
function labelSides(plan: AnimationPlan, spec: ThemeSpec, style: LabelStyle, scale: number, ctx: CanvasRenderingContext2D, reserved: Box[]): Map<string, boolean> {
  const hit = sideCache.get(plan);
  if (hit) return hit;
  const vp: Viewport = { width: plan.width, height: plan.height, padding: plan.safeArea };
  const mode = spec.camera.projection;
  const safe = plan.safeArea;
  const eps = plan.labels.filter((l) => l.kind === 'origin' || l.kind === 'destination' || l.kind === 'stop').sort((a, b) => b.priority - a.priority);
  const clear = markerClearance(style, scale) + (style === 'cinematic' ? 26 * scale : 10 * scale);
  const times = (l: LabelPlan) => Array.from({ length: 16 }, (_, i) => l.inAt + ((Math.min(l.outAt, plan.durationSec) - l.inAt) * i) / 15);
  const boxAt = (l: LabelPlan, t: number, above: boolean, size: { w: number; h: number }): Box | null => {
    const cam = sampleTrack(plan.camera, plan.fps, Math.max(0, Math.min(plan.durationSec, t)));
    const s = modelProject(l.lngLat, cam, vp, mode);
    if (!s.visible) return null;
    return { x: s.x - size.w / 2, y: above ? s.y - clear - size.h : s.y + belowGap(style, scale), w: size.w, h: size.h };
  };
  const sides = new Map<string, boolean>();
  const sizes = new Map(eps.map((l) => [l.id, endpointSize(ctx, plan, spec, style, l, scale)] as const));
  for (const l of eps) {
    const size = sizes.get(l.id)!;
    let bad = false;
    for (const t of times(l)) {
      const b = boxAt(l, t, true, size);
      if (b && (b.y < safe.top || reserved.some((r) => overlapArea(r, b) > 0))) bad = true;
    }
    sides.set(l.id, !bad);
  }
  for (let i = 0; i < eps.length; i++)
    for (let j = i + 1; j < eps.length; j++) {
      const a = eps[i];
      const b = eps[j];
      const clash = (sa: boolean, sb: boolean) =>
        times(b).some((t) => {
          const ba = boxAt(a, t, sa, sizes.get(a.id)!);
          const bb = boxAt(b, t, sb, sizes.get(b.id)!);
          return !!ba && !!bb && t >= a.inAt && t <= a.outAt && overlapArea(ba, bb) > 0;
        });
      if (clash(sides.get(a.id)!, sides.get(b.id)!) && !clash(sides.get(a.id)!, !sides.get(b.id)!)) sides.set(b.id, !sides.get(b.id));
    }
  sideCache.set(plan, sides);
  return sides;
}

interface Placed {
  box: Box;
  draw: () => void;
}

export function drawLabels(ctx: CanvasRenderingContext2D, plan: AnimationPlan, spec: ThemeSpec, style: LabelStyle, project: Projector, t: number, scale: number, reserved: Box[] = []): Box[] {
  const { width: W, height: H } = plan;
  const safe = plan.safeArea;
  const pal = spec.palette;
  const typo = spec.typography;
  const lang = plan.language;
  const D = plan.durationSec;
  const occupied: Box[] = [...reserved];

  const endpoints = plan.labels.filter((l) => l.kind === 'origin' || l.kind === 'destination' || l.kind === 'stop').sort((a, b) => b.priority - a.priority);
  const context = plan.labels.filter((l) => l.kind === 'country' || l.kind === 'sea' || l.kind === 'city').sort((a, b) => b.priority - a.priority);
  const placed: Placed[] = [];

  // ---- endpoint labels (anchored to markers) ----
  for (const l of endpoints) {
    const { a, e } = labelAlpha(l, t, D);
    if (a <= 0.003) continue;
    const s = project(l.lngLat);
    if (!s.visible || s.x < -W * 0.2 || s.x > W * 1.2 || s.y < -H * 0.2 || s.y > H * 1.2) continue;
    const txt = placeText(lang, l.textEn, l.textAr, l.subEn, l.subAr);
    const fMain = fontFor(typo, 'label', txt.main);
    const fSub = txt.sub ? fontFor(typo, style === 'callout' ? 'small' : 'sub', txt.sub) : undefined;
    const mMain = measureText(ctx, txt.main, fMain, scale);
    const mSub = txt.sub && fSub ? measureText(ctx, txt.sub, fSub, scale) : undefined;
    const gap = 6 * scale;
    const padX = style === 'callout' ? 20 * scale : style === 'editorial' ? 12 * scale : 0;
    const padY = style === 'callout' ? 13 * scale : style === 'editorial' ? 7 * scale : 0;
    const w = Math.max(mMain.width, mSub?.width ?? 0) + padX * 2;
    const h = mMain.height + (mSub ? gap + mSub.height : 0) + padY * 2;
    const clear = markerClearance(style, scale) + (style === 'cinematic' ? 26 * scale : 10 * scale);
    // side (above/below the marker) is decided once per label over its whole
    // visible window, so a label never jumps sides between frames
    const above = labelSides(plan, spec, style, scale, ctx, reserved).get(l.id) ?? true;
    let bx = s.x - w / 2;
    let by = above ? s.y - clear - h : s.y + belowGap(style, scale);
    bx = Math.max(safe.left, Math.min(W - safe.right - w, bx));
    by = Math.max(safe.top * 0.6, Math.min(H - safe.bottom - h, by));
    const rise = (1 - e) * 16 * scale * (above ? 1 : -1);
    const box = { x: bx, y: by + rise, w, h };
    occupied.push(box);
    const cx = box.x + w / 2;
    placed.push({
      box,
      draw: () => {
        ctx.save();
        ctx.globalAlpha = a;
        if (style === 'cinematic') {
          // leader line grows from the marker toward the text
          const y0 = above ? s.y - markerClearance(style, scale) * 0.55 : s.y + 12 * scale;
          const y1 = above ? box.y + box.h + 8 * scale : box.y - 8 * scale;
          ctx.strokeStyle = rgba('#ffffff', 0.85);
          ctx.lineWidth = 1.6 * scale;
          ctx.shadowColor = pal.textShadow;
          ctx.shadowBlur = 6 * scale;
          ctx.beginPath();
          ctx.moveTo(s.x, y0);
          ctx.lineTo(s.x + (cx - s.x) * e, y0 + (y1 - y0) * e);
          ctx.stroke();
          ctx.shadowBlur = 0;
          const shadow = { color: pal.textShadow, blur: 16 * scale, dy: 2 * scale };
          drawText(ctx, txt.main, cx, box.y + mMain.ascent, fMain, scale, { color: pal.text, shadow });
          if (txt.sub && fSub && mSub) drawText(ctx, txt.sub, cx, box.y + mMain.height + gap + mSub.ascent, fSub, scale, { color: pal.textMuted, shadow });
        } else if (style === 'callout') {
          ctx.shadowColor = 'rgba(16, 24, 40, 0.22)';
          ctx.shadowBlur = 22 * scale;
          ctx.shadowOffsetY = 6 * scale;
          ctx.fillStyle = pal.panel;
          ctx.beginPath();
          ctx.roundRect(box.x, box.y, box.w, box.h, 16 * scale);
          // pointer toward the pin
          if (above) {
            const px = Math.max(box.x + 22 * scale, Math.min(box.x + box.w - 22 * scale, s.x));
            ctx.moveTo(px - 11 * scale, box.y + box.h - 1);
            ctx.lineTo(px, box.y + box.h + 11 * scale);
            ctx.lineTo(px + 11 * scale, box.y + box.h - 1);
          }
          ctx.fill();
          ctx.shadowColor = 'transparent';
          drawText(ctx, txt.main, cx, box.y + padY + mMain.ascent, fMain, scale, { color: pal.text });
          if (txt.sub && fSub && mSub) drawText(ctx, txt.sub, cx, box.y + padY + mMain.height + gap + mSub.ascent, fSub, scale, { color: pal.textMuted });
        } else {
          // editorial: ink headline on a marker-pen highlight that wipes in
          const hlH = mMain.height + padY * 2;
          // ink box for the origin (sits on a yellow country), accent for the destination
          ctx.fillStyle = l.kind === 'destination' ? pal.accent : pal.panel;
          ctx.save();
          ctx.translate(box.x, box.y);
          ctx.transform(1, 0, -0.08, 1, 0, 0);
          ctx.fillRect(0, 0, box.w * e, hlH);
          ctx.restore();
          drawText(ctx, txt.main, cx, box.y + padY + mMain.ascent, fMain, scale, { color: '#FFFFFF' });
          if (txt.sub && fSub && mSub) drawText(ctx, txt.sub, cx, box.y + hlH + gap + mSub.ascent, fSub, scale, { color: pal.textMuted, halo: { color: pal.textShadow, width: 5 * scale } });
        }
        ctx.restore();
      },
    });
  }

  // ---- context labels: countries, seas, cities ----
  for (const l of context) {
    const { a, e } = labelAlpha(l, t, D);
    if (a <= 0.003) continue;
    const s = project(l.lngLat);
    if (!s.visible) continue;
    const txt = placeText(lang, l.textEn, l.textAr);
    const role = l.kind === 'city' ? 'sub' : 'small';
    const f = fontFor(typo, role, txt.main);
    const sizeMul = l.kind === 'sea' ? 0.95 : 1;
    const m = measureText(ctx, txt.main, f, scale, { sizeMul });
    const box = { x: s.x - m.width / 2 - 6 * scale, y: s.y - m.height / 2 - 4 * scale, w: m.width + 12 * scale, h: m.height + 8 * scale };
    if (box.x < 0 || box.x + box.w > W || box.y < safe.top * 0.5 || box.y + box.h > H - safe.bottom * 0.5) continue;
    let hidden = 0;
    for (const o of occupied) hidden = Math.max(hidden, overlapArea(o, box) / (box.w * box.h));
    const k = a * clamp01(1 - hidden * 2.5);
    if (k <= 0.003) continue;
    occupied.push(box);
    const italic = l.kind === 'sea';
    placed.push({
      box,
      draw: () => {
        ctx.save();
        ctx.globalAlpha = k;
        const y = s.y + (m.ascent - m.descent) / 2 + (1 - e) * 8 * scale;
        if (style === 'cinematic') {
          drawText(ctx, txt.main, s.x, y, f, scale, { color: italic ? 'rgba(200,225,255,0.82)' : 'rgba(255,255,255,0.86)', sizeMul, shadow: { color: pal.textShadow, blur: 12 * scale } });
        } else if (style === 'callout') {
          drawText(ctx, txt.main, s.x, y, f, scale, { color: italic ? '#3F78B5' : pal.textMuted, sizeMul, halo: { color: 'rgba(255,255,255,0.92)', width: 5 * scale } });
        } else {
          drawText(ctx, txt.main, s.x, y, f, scale, { color: italic ? '#4F7A96' : '#3B352C', sizeMul, halo: { color: rgba(pal.background, 0.85), width: 5 * scale } });
        }
        ctx.restore();
      },
    });
  }

  // draw context first (underneath), endpoints on top
  for (const p of placed.slice(endpoints.length)) p.draw();
  for (const p of placed.slice(0, endpoints.length)) p.draw();
  return occupied;
}

/**
 * Distance counter (top of the safe area, clear of social-app captions at the
 * bottom), branding and data attribution. With `measureOnly` nothing is drawn
 * and the counter's box is returned so labels can keep out of it.
 */
export function drawHud(ctx: CanvasRenderingContext2D, plan: AnimationPlan, spec: ThemeSpec, style: LabelStyle, t: number, routeProgress: number, scale: number, measureOnly = false): Box | null {
  let hudBox: Box | null = null;
  const { width: W, height: H } = plan;
  const safe = plan.safeArea;
  const pal = spec.palette;
  const typo = spec.typography;
  const lang = plan.language === 'en' ? 'en' : 'ar';

  if (plan.style.showDistance && plan.route.geodesicKm > 0) {
    const ph = plan.phases;
    const a = ease.outCubic(progress(t, ph.route[0] - 0.25, ph.route[0] + 0.25));
    if (a > 0.003 || measureOnly) {
      const km = plan.route.type === 'flight' || plan.route.type === 'straight' ? plan.route.geodesicKm : plan.route.totalKm;
      const value = km * clamp01(routeProgress);
      // count in steps of 10 km (calmer digits), land on the exact rounded value
      const shown = routeProgress >= 0.999 ? Math.round(km) : value >= 100 ? Math.round(value / 10) * 10 : Math.round(value);
      const num = formatNumber(shown, lang, plan.numerals);
      const unit = lang === 'ar' ? 'كم' : 'km';
      const caption = lang === 'ar' ? (plan.route.type === 'flight' ? 'مسافة الرحلة' : 'المسافة') : plan.route.type === 'flight' ? 'Flight distance' : 'Distance';
      const fNum = lang === 'ar' ? typo.ar.numeric : typo.en.numeric;
      const fCap = lang === 'ar' ? typo.ar.small : typo.en.small;
      const big = style === 'cinematic' ? 1.55 : 1.25;
      const text = `${num} ${unit}`;
      const mN = measureText(ctx, text, fNum, scale, { sizeMul: big });
      const mC = measureText(ctx, caption, fCap, scale);
      const cx = W / 2;
      const capH = mC.height + 6 * scale;
      const baseY = safe.top + capH + mN.ascent + 18 * scale;
      const bw = Math.max(mN.width, mC.width) + 60 * scale;
      hudBox = { x: cx - bw / 2, y: safe.top, w: bw, h: baseY - safe.top + 36 * scale };
      if (measureOnly) return hudBox;
      ctx.save();
      ctx.globalAlpha = a;
      const rise = (1 - a) * 18 * scale;
      if (style === 'cinematic') {
        const sh = { color: pal.textShadow, blur: 18 * scale, dy: 2 * scale };
        drawText(ctx, caption, cx, baseY - mN.ascent - 12 * scale + rise, fCap, scale, { color: pal.textMuted, shadow: sh });
        drawText(ctx, text, cx, baseY + rise, fNum, scale, { color: pal.text, sizeMul: big, shadow: sh });
        // hairline progress rule under the number
        const w = Math.max(mN.width, mC.width) * 1.1;
        ctx.fillStyle = rgba('#ffffff', 0.25);
        ctx.fillRect(cx - w / 2, baseY + 16 * scale + rise, w, 2 * scale);
        ctx.fillStyle = pal.accent;
        const pw = w * clamp01(routeProgress);
        if (lang === 'ar') ctx.fillRect(cx + w / 2 - pw, baseY + 16 * scale + rise, pw, 2 * scale);
        else ctx.fillRect(cx - w / 2, baseY + 16 * scale + rise, pw, 2 * scale);
      } else if (style === 'callout') {
        const padX = 26 * scale;
        const w = Math.max(mN.width, mC.width) + padX * 2;
        const h = mN.height + mC.height + 22 * scale;
        const y = baseY - h + 14 * scale + rise;
        ctx.shadowColor = 'rgba(16,24,40,0.2)';
        ctx.shadowBlur = 24 * scale;
        ctx.shadowOffsetY = 6 * scale;
        ctx.fillStyle = pal.panel;
        ctx.beginPath();
        ctx.roundRect(cx - w / 2, y, w, h, h / 2.6);
        ctx.fill();
        ctx.shadowColor = 'transparent';
        drawText(ctx, caption, cx, y + 10 * scale + mC.ascent, fCap, scale, { color: pal.textMuted });
        drawText(ctx, text, cx, y + 12 * scale + mC.height + mN.ascent, fNum, scale, { color: pal.accent, sizeMul: big });
      } else {
        const padX = 22 * scale;
        const w = Math.max(mN.width, mC.width) + padX * 2;
        const h = mN.height + 16 * scale;
        const y = baseY - h + 10 * scale + rise;
        ctx.fillStyle = pal.panel;
        ctx.fillRect(cx - w / 2, y, w, h);
        ctx.fillStyle = pal.accent;
        ctx.fillRect(cx - w / 2, y + h, w * clamp01(routeProgress), 6 * scale);
        drawText(ctx, text, cx, y + 8 * scale + mN.ascent, fNum, scale, { color: '#FFFFFF', sizeMul: big });
        drawText(ctx, caption, cx, y - 12 * scale, fCap, scale, { color: pal.text, halo: { color: rgba(pal.background, 0.9), width: 5 * scale } });
      }
      ctx.restore();
    }
  }

  if (measureOnly) return hudBox;
  const b = plan.style.branding;
  if (b?.text) {
    const f = fontFor(typo, 'sub', b.text);
    const y = b.position === 'top' ? safe.top * 0.6 : H - safe.bottom * 0.55;
    drawText(ctx, b.text, W / 2, y, f, scale, { color: style === 'cinematic' ? pal.text : pal.text, alpha: 0.9, halo: style === 'cinematic' ? undefined : { color: rgba(pal.background, 0.8), width: 4 * scale }, shadow: style === 'cinematic' ? { color: pal.textShadow, blur: 10 * scale } : undefined });
  }

  if (plan.style.attribution) {
    const f = { family: 'Inter', weight: 500, size: 12.5 };
    ctx.save();
    const text = plan.style.attribution;
    const x = W - 14 * scale;
    const y = H - 12 * scale;
    drawText(ctx, text, x, y, f, scale, {
      color: style === 'cinematic' ? 'rgba(255,255,255,0.78)' : 'rgba(40,40,40,0.78)',
      align: 'right',
      halo: style === 'cinematic' ? { color: 'rgba(0,0,0,0.35)', width: 3 * scale } : { color: 'rgba(255,255,255,0.7)', width: 3 * scale },
    });
    ctx.restore();
  }
  return hudBox;
}
