/**
 * Remotion composition: one MapLibre map + one output canvas per tab.
 * Each frame is held with delayRender until every tile is drawn and all
 * sub-samples are accumulated, so the screenshot is always complete.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, useCurrentFrame } from 'remotion';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { AnimationPlan } from '../packages/animation-engine/types.ts';
import { FrameRenderer } from '../packages/render-engine/browser/frame-renderer.ts';
import { themeRuntime } from '../packages/theme-engine/runtimes.ts';

export type MapAnimationProps = {
  plan: AnimationPlan | null;
  /** Studio preview: single sample, no grain. */
  preview?: boolean;
};

export const MapAnimation: React.FC<MapAnimationProps> = ({ plan, preview }) => {
  const frame = useCurrentFrame();
  const mapRef = useRef<HTMLDivElement>(null);
  const outRef = useRef<HTMLCanvasElement>(null);
  const [renderer, setRenderer] = useState<FrameRenderer | null>(null);
  const [initHandle] = useState(() => delayRender('Loading map, fonts and tiles', { timeoutInMilliseconds: 180000 }));

  useEffect(() => {
    if (!plan || !mapRef.current) return;
    // In the studio Player the composition sits inside a CSS scale() transform, and
    // MapLibre sizes its canvas from the transformed box. Preview maps therefore live
    // in an off-screen container on <body>, at the composition's true pixel size.
    let host = mapRef.current;
    let detached: HTMLDivElement | null = null;
    if (preview) {
      detached = document.createElement('div');
      Object.assign(detached.style, { position: 'fixed', left: '-20000px', top: '0', width: `${plan.width}px`, height: `${plan.height}px`, pointerEvents: 'none' });
      document.body.appendChild(detached);
      host = detached;
    }
    const r = new FrameRenderer(host, plan, themeRuntime(plan.theme), { preview });
    let alive = true;
    r.init()
      .then(() => {
        if (!alive) return;
        Object.assign(window as unknown as Record<string, unknown>, { __mapAnimationStats: r.stats, __mapAnimationRenderer: r });
        setRenderer(r);
        continueRender(initHandle);
      })
      .catch((e) => cancelRender(e));
    return () => {
      alive = false;
      r.destroy();
      detached?.remove();
    };
    // the plan object is fixed for the lifetime of a render
  }, [plan, preview, initHandle]);

  // Block capture during the frame commit, before the browser can paint.
  useLayoutEffect(() => {
    if (!renderer || !outRef.current) return;
    const ctx = outRef.current.getContext('2d')!;
    const h = delayRender(`Rendering frame ${frame}`, { timeoutInMilliseconds: 180000 });
    renderer
      .render(frame, ctx)
      .then(() => {
        // MapLibre idle precedes the output canvas paint. Give Chrome a full
        // paint cycle so a screenshot cannot reuse this tab's previous frame.
        if (preview) continueRender(h);
        else requestAnimationFrame(() => requestAnimationFrame(() => continueRender(h)));
      })
      .catch((e) => cancelRender(e));
  }, [frame, renderer, preview]);

  if (!plan) return null;
  const transparent = plan.style.background === 'transparent';
  return (
    <AbsoluteFill style={{ backgroundColor: transparent ? 'transparent' : '#000' }}>
      <div ref={mapRef} style={{ position: 'absolute', left: 0, top: 0, width: plan.width, height: plan.height, visibility: 'hidden' }} />
      <canvas ref={outRef} width={plan.width} height={plan.height} style={{ position: 'absolute', left: 0, top: 0, width: plan.width, height: plan.height }} />
    </AbsoluteFill>
  );
};
