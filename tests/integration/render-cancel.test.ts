/**
 * Cancelling an export must work at every stage. The awkward moments are the
 * awaits before the render has its own cancel hook (bundling, data server
 * start): a cancel there used to be missed and the whole video rendered anyway.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { planAnimation } from '../../packages/animation-engine/planner.ts';
import { validateRequest } from '../../packages/animation-engine/request.ts';
import { RenderCancelledError, renderPlan } from '../../packages/render-engine/render.ts';

const dir = mkdtempSync(join(tmpdir(), 'map-animation-cancel-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function smallPlan() {
  const v = validateRequest({ from: 'Riyadh', to: 'Dubai', theme: 'maps', resolution: '720p', fps: 30, quality: 'draft' });
  if (!v.ok) throw new Error(v.problems.join('; '));
  return planAnimation(v.request);
}

describe('render cancellation', () => {
  for (const stage of ['bundling', 'starting'] as const) {
    it(`stops when cancelled during "${stage}" and leaves no file`, async () => {
      const plan = await smallPlan();
      const ac = new AbortController();
      const output = join(dir, `cancel-${stage}.mp4`);
      const stages: string[] = [];
      const t0 = performance.now();
      const run = renderPlan({
        plan,
        output,
        signal: ac.signal,
        onProgress: (p) => {
          stages.push(p.stage);
          if (p.stage === stage) ac.abort();
        },
      });
      await expect(run).rejects.toBeInstanceOf(RenderCancelledError);
      expect(stages).not.toContain('rendering');
      expect(existsSync(output)).toBe(false);
      expect(existsSync(`${output}.part.mp4`)).toBe(false);
      // bundling may take a while on the first run; the render itself must not start
      expect(performance.now() - t0).toBeLessThan(90_000);
    });
  }

  it('refuses to start when already cancelled', async () => {
    const plan = await smallPlan();
    const ac = new AbortController();
    ac.abort();
    await expect(renderPlan({ plan, output: join(dir, 'never.mp4'), signal: ac.signal })).rejects.toBeInstanceOf(RenderCancelledError);
  });
});
