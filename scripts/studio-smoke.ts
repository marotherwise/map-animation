/**
 * Studio smoke test: opens the running studio in headless Chrome, asks for a
 * preview, plays it, and checks that the preview really renders new frames.
 *
 *   npx tsx scripts/studio-smoke.ts [--url http://127.0.0.1:4780/] [--shot output/studio-smoke.png]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { CdpBrowser } from '../tests/support/cdp.ts';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:4780/' },
    shot: { type: 'string', default: 'output/studio-smoke.png' },
    seconds: { type: 'string', default: '6' },
  },
});

type Stats = { elapsed: number; frames: number; dropped: number; duration: number };

const browser = await CdpBrowser.launch();
let ok = false;
try {
  const page = await browser.newPage(1500, 940);
  await page.goto(values.url!);
  // The editor must show real map pixels before preparing playback.
  await page.waitFor(`(() => {
    const canvas = document.querySelector('canvas.still');
    if (!canvas) return false;
    const ctx = canvas.getContext('2d');
    return ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3] > 0;
  })()`, 30000);
  const layout = () => page.eval<string>(`(() => {
    const panel = document.querySelector('.inspector-body');
    const positions = ['.color-trigger', '.controls .choice', '.still'].map(selector =>
      document.querySelector(selector).getBoundingClientRect().top);
    return JSON.stringify([panel.scrollHeight, panel.scrollTop, ...positions]);
  })()`);
  const beforePicker = await layout();
  await page.eval("document.querySelector('.color-trigger').click()");
  await page.waitFor("!!document.querySelector('.palette-popup:popover-open')", 5000);
  if (await layout() !== beforePicker) throw new Error('Opening the route color picker shifted the editor');
  await page.eval("document.querySelector('.color-trigger').click()");
  await page.waitFor("!document.querySelector('.palette-popup:popover-open')", 5000);
  await page.eval(`(() => {
    const slider = document.querySelector('.scrubber input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '60');
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await page.waitFor("document.querySelector('.still')?.dataset.frame === '60'", 10000);
  await page.waitFor(`(() => {
    const strip = document.querySelector('.scrubber canvas');
    return strip.getContext('2d').getImageData(strip.width - 2, 2, 1, 1).data[3] > 0;
  })()`, 30000);
  await page.eval("document.querySelector('.playback-buttons button:last-child').click()");
  await page.waitFor("document.querySelector('.still')?.dataset.frame === '61'", 10000);
  await page.waitFor<boolean>(`!!document.querySelector('button.primary') && !document.querySelector('button.primary').disabled`, 30000);
  const t0 = Date.now();
  await page.eval(`document.querySelector('button.primary').click()`);
  await page.waitFor("document.querySelector('video.prepared-preview')?.readyState >= 3", 120000);
  console.log(`preview ready after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const secs = Number(values.seconds);
  const result = await page.eval<Stats>(`(async () => {
    const video = document.querySelector('video.prepared-preview');
    video.loop = false;
    await video.play();
    await new Promise(resolve => {
      const timer = setTimeout(resolve, ${secs * 1000 + 250});
      video.addEventListener('ended', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    video.pause();
    const q = video.getVideoPlaybackQuality();
    return {elapsed: video.currentTime, duration: video.duration, frames: q.totalVideoFrames, dropped: q.droppedVideoFrames};
  })()`);
  console.log(`played ${result.elapsed.toFixed(2)} s, ${result.frames} video frames, ${result.dropped} dropped`);
  mkdirSync(dirname(values.shot!), { recursive: true });
  writeFileSync(values.shot!, await page.screenshot());
  console.log(`screenshot: ${values.shot}`);
  const errors = page.console.filter((l) => /^(error|exception)/.test(l));
  if (errors.length) console.log('console errors:\n  ' + errors.slice(0, 10).join('\n  '));
  // Fresh browser profile uses the default 6-second, 60 fps route.
  const target = Math.min(secs, 6);
  ok = Math.abs(result.duration - 6) < 0.02 && result.elapsed >= target - 0.05
    && result.frames >= target * 60 - 2 && result.dropped <= result.frames * 0.02;
} finally {
  await browser.close();
}
console.log(ok ? 'STUDIO SMOKE: PASS' : 'STUDIO SMOKE: FAIL');
process.exit(ok ? 0 : 1);
