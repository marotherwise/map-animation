import React from 'react';
import { Composition } from 'remotion';
import { MapAnimation, type MapAnimationProps } from './MapAnimation.tsx';

/** One composition; size, fps and length come from the plan passed as input props. */
export const Root: React.FC = () => (
  <Composition
    id="MapAnimation"
    component={MapAnimation as unknown as React.FC<Record<string, unknown>>}
    width={1080}
    height={1920}
    fps={60}
    durationInFrames={360}
    defaultProps={{ plan: null } as MapAnimationProps}
    calculateMetadata={({ props }) => {
      const plan = (props as MapAnimationProps).plan;
      if (!plan) throw new Error('MapAnimation needs a plan (input props: { plan })');
      return { width: plan.width, height: plan.height, fps: plan.fps, durationInFrames: plan.durationInFrames };
    }}
  />
);
