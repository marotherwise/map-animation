import React, { useEffect, useRef, useState } from 'react';
import type { AnimationPlan } from '../../../packages/animation-engine/types.ts';
import { FrameRenderer } from '../../../packages/render-engine/browser/frame-renderer.ts';
import { themeRuntime } from '../../../packages/theme-engine/runtimes.ts';
import { DICTS, type UiLang } from './i18n.ts';
import { Icon } from './Icon.tsx';
import { StudioPreview } from './StudioPreview.tsx';

type CanvasRef = React.RefObject<HTMLCanvasElement | null>;

function Still({ plan, frame, strip, backdrop }: {
  plan: AnimationPlan;
  frame: number;
  strip: CanvasRef;
  backdrop: CanvasRef;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [engine, setEngine] = useState<FrameRenderer>();
  const renderer = engine?.plan === plan ? engine : undefined;
  const displayed = useRef<AnimationPlan | null>(null);
  const seek = useRef(Promise.resolve());
  const [failure, setFailure] = useState('');

  useEffect(() => {
    setFailure('');
    const host = document.createElement('div');
    host.className = 'preview-map-host';
    document.body.append(host);
    const engine = new FrameRenderer(host, plan, themeRuntime(plan.theme), { preview: true });
    let active = true;
    const ready = engine.init().then(() => {
      if (active) setEngine(engine);
    }).catch(error => { if (active) setFailure(error.message); });
    return () => {
      active = false;
      void ready.then(() => {
        engine.destroy();
        host.remove();
      });
    };
  }, [plan]);

  useEffect(() => {
    if (!renderer || !canvas.current) return;
    let current = true;
    const output = canvas.current;
    // Keep the last frame on screen until the replacement is fully drawn.
    const replacing = displayed.current !== plan;
    const surface = replacing ? document.createElement('canvas') : output;
    if (replacing) {
      surface.width = plan.width;
      surface.height = plan.height;
    }
    seek.current = renderer.render(frame, surface.getContext('2d')!).then(() => {
      if (!current) return;
      if (replacing) {
        output.width = plan.width;
        output.height = plan.height;
        output.getContext('2d')!.drawImage(surface, 0, 0);
        displayed.current = plan;
        const tint = backdrop.current;
        if (tint) {
          // Blur the tiny texture once instead of filtering a full-screen layer
          // during 60 fps playback. Overscan keeps the blurred edges opaque.
          const ctx = tint.getContext('2d')!;
          ctx.clearRect(0, 0, tint.width, tint.height);
          ctx.filter = 'blur(2.5px) saturate(150%)';
          ctx.drawImage(output, -5, -4, tint.width + 10, tint.height + 8);
        }
      }
      output.dataset.frame = String(frame);
    }).catch(error => {
      if (current) setFailure(error.message);
    });
    return () => { current = false; };
  }, [renderer, frame, backdrop, plan]);

  // Sample the same plan on a separate canvas. Only queue one thumbnail at a
  // time so a seek can take priority, and stop as soon as the user edits.
  useEffect(() => {
    const target = strip.current;
    if (!renderer || !target) return;
    let cancelled = false;
    const scratch = document.createElement('canvas');
    scratch.width = plan.width;
    scratch.height = plan.height;
    const ctx = scratch.getContext('2d')!;
    const track = target.getContext('2d')!;
    const count = Math.max(6, Math.min(24, Math.round(target.clientWidth / 66)));
    target.width = target.clientWidth * 2;
    target.height = target.clientHeight * 2;
    const width = target.width / count;
    const scale = Math.max(width / plan.width, target.height / plan.height);
    const w = width / scale;
    const h = target.height / scale;

    async function populate(engine: FrameRenderer) {
      for (let i = 0; i < count && !cancelled; i++) {
        // The preview renderer drops queued requests superseded by newer ones.
        // Let all pending seeks finish before submitting another thumbnail.
        let pending;
        do {
          pending = seek.current;
          await pending;
        } while (!cancelled && pending !== seek.current);
        if (cancelled) return;
        const index = Math.round(i / (count - 1) * (plan.durationInFrames - 1));
        await engine.render(index, ctx);
        if (cancelled) return;
        track.drawImage(scratch, (plan.width - w) / 2, (plan.height - h) / 2, w, h,
          i * width, 0, width + 0.5, track.canvas.height);
      }
    }
    const timer = setTimeout(() => {
      void populate(renderer).catch(error => {
        if (!cancelled) console.warn('Timeline unavailable', error);
      });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [renderer, plan, strip]);

  return failure ? <div role="alert" className="alert">{failure}</div> :
    <canvas ref={canvas} className="still" />;
}

export function Monitor({ plan, lang, position, onSeek, backdrop }: {
  plan: AnimationPlan;
  backdrop: CanvasRef;
  lang: UiLang;
  position: number;
  onSeek: (fraction: number) => void;
}) {
  const [playingPlan, setPlayingPlan] = useState<AnimationPlan | null>(null);
  const playback = playingPlan === plan;
  const strip = useRef<HTMLCanvasElement>(null);
  const last = plan.durationInFrames - 1;
  const frame = Math.round(last * position);
  const t = DICTS[lang];
  const time = (frames: number) => (frames / plan.fps).toFixed(2) + ' s';
  return <>
    <div className="player-wrap" dir="ltr">
      {playback ? <StudioPreview plan={plan} lang={lang} /> : <Still plan={plan} frame={frame} strip={strip} backdrop={backdrop} />}
    </div>
    {playback ? <div className="transport">
      <button className="ghost" onClick={() => setPlayingPlan(null)}>{t.close}</button>
      <span className="muted">{t.previewNote}</span>
    </div> : <div className="transport" dir="ltr">
      <div className="playback-bar">
        <output>{time(frame)}</output>
        <span>/</span>
        <span>{time(plan.durationInFrames)}</span>
        <div className="playback-buttons">
          <button title={t.previousFrame} aria-label={t.previousFrame} disabled={!frame} onClick={() => onSeek((frame - 1) / last)}><Icon name="previous" /></button>
          <button className="primary" title={t.preview} aria-label={t.preview} onClick={() => setPlayingPlan(plan)}><Icon name="play" size={19} /></button>
          <button title={t.nextFrame} aria-label={t.nextFrame} disabled={frame === last} onClick={() => onSeek((frame + 1) / last)}><Icon name="next" /></button>
        </div>
        <span className="frame-count">{frame + 1} / {plan.durationInFrames} f</span>
      </div>
      <div className="scrubber" style={{ '--position': (position * 100) + '%' } as React.CSSProperties}>
        <div className="ruler" aria-hidden="true">
          {Array.from({ length: 5 }, (_, i) => <span key={i}>{Number((plan.durationSec * i / 4).toFixed(3))}s</span>)}
        </div>
        <canvas ref={strip} width={1920} height={96} aria-hidden="true" />
        <div className="playhead" />
        <input type="range" aria-label={t.timeline} aria-valuetext={time(frame)} min={0} max={last} value={frame}
          onChange={e => onSeek(e.target.valueAsNumber / last)} />
      </div>
    </div>}
  </>;
}
