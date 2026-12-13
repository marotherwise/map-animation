/**
 * Original vector travel icons (drawn on canvas; no third-party icon assets).
 * Each path is designed pointing right (+x) on a 100x100 box centred at 0,0.
 */

const PLANE = new Path2D(
  // fuselage, wings, tailplane — simple airliner silhouette, nose to +x
  'M46 -3 C50 -3 52 -1.5 52 0 C52 1.5 50 3 46 3 L14 3 L-4 30 L-12 30 L-2 3 L-26 3 L-34 14 L-40 14 L-35 0 L-40 -14 L-34 -14 L-26 -3 L-2 -3 L-12 -30 L-4 -30 L14 -3 Z',
);
const CAR = new Path2D('M-30 -14 L18 -14 L32 -6 L36 0 L32 6 L18 14 L-30 14 C-34 14 -36 12 -36 8 L-36 -8 C-36 -12 -34 -14 -30 -14 Z M6 -10 L16 -10 L24 -3 L24 3 L16 10 L6 10 Z');
const WALKER = new Path2D('M0 -22 A8 8 0 1 1 0.1 -22 Z M-4 -10 L6 -10 L10 4 L18 22 L10 22 L2 8 L-6 22 L-14 22 L-4 2 Z');

export type IconKind = 'plane' | 'car' | 'walker';

export function drawIcon(ctx: CanvasRenderingContext2D, kind: IconKind, x: number, y: number, angle: number, size: number, fill: string, opts: { stroke?: string; strokeWidth?: number; shadow?: string; shadowBlur?: number; shadowOffset?: number } = {}): void {
  const path = kind === 'plane' ? PLANE : kind === 'car' ? CAR : WALKER;
  ctx.save();
  if (opts.shadow) {
    ctx.save();
    ctx.translate(x + (opts.shadowOffset ?? size * 0.12), y + (opts.shadowOffset ?? size * 0.12) * 1.4);
    ctx.rotate(kind === 'walker' ? 0 : angle);
    ctx.scale(size / 100, size / 100);
    ctx.filter = `blur(${opts.shadowBlur ?? size * 0.06}px)`;
    ctx.fillStyle = opts.shadow;
    ctx.fill(path);
    ctx.restore();
  }
  ctx.translate(x, y);
  ctx.rotate(kind === 'walker' ? 0 : angle);
  ctx.scale(size / 100, size / 100);
  if (opts.stroke) {
    ctx.lineWidth = ((opts.strokeWidth ?? 3) * 100) / size;
    ctx.strokeStyle = opts.stroke;
    ctx.lineJoin = 'round';
    ctx.stroke(path);
  }
  ctx.fillStyle = fill;
  ctx.fill(path);
  ctx.restore();
}

/** Classic teardrop map pin with inner dot; tip at (x, y). */
export function drawPin(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, fill: string, inner: string, shadow = 'rgba(0,0,0,0.28)'): void {
  const r = h * 0.36;
  const cy = y - h + r;
  ctx.save();
  ctx.fillStyle = shadow;
  ctx.filter = `blur(${h * 0.06}px)`;
  ctx.beginPath();
  ctx.ellipse(x, y, r * 0.55, r * 0.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.bezierCurveTo(x - r * 0.35, y - h * 0.32, x - r, cy + r * 0.55, x - r, cy);
  ctx.arc(x, cy, r, Math.PI, 0);
  ctx.bezierCurveTo(x + r, cy + r * 0.55, x + r * 0.35, y - h * 0.32, x, y);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = inner;
  ctx.beginPath();
  ctx.arc(x, cy, r * 0.42, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
