import { AudioSample, AudioSampleSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, WebMOutputFormat, canEncodeAudio, canEncodeVideo } from 'mediabunny';
import { SOUND_RATE, synthesizeSound } from '../../../packages/effects/sound-design.ts';
import type { AnimationPlan } from '../../../packages/animation-engine/types.ts';
import { FrameRenderer } from '../../../packages/render-engine/browser/frame-renderer.ts';
import { themeRuntime } from '../../../packages/theme-engine/runtimes.ts';

/** Encode on the timeline clock so tile loads affect preparation time only. */
export async function preparePreview(plan: AnimationPlan, signal: AbortSignal, progress: (percent: number) => void): Promise<Blob> {
  const { width, height, fps, durationInFrames } = plan;
  const bitrate = 5_000_000;
  const options = { width, height, frameRate: fps, bitrate };
  const codec = await canEncodeVideo('avc', options) ? 'avc' : 'vp8';
  if (codec === 'vp8' && !(await canEncodeVideo(codec, options))) throw new Error('No preview video encoder available');
  signal.throwIfAborted();

  const host = document.createElement('div');
  host.className = 'preview-map-host';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false })!;
  let packets = 0;
  const source = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 1, onEncodedPacket: () => { packets++; } });
  const format = codec === 'avc' ? new Mp4OutputFormat() : new WebMOutputFormat();
  const output = new Output({ format, target: new BufferTarget() });
  output.addVideoTrack(source, { frameRate: fps });
  let sound: { samples: Int16Array<ArrayBuffer>; source: AudioSampleSource } | undefined;
  if (plan.effects.soundDesign) {
    const audioOptions = { sampleRate: SOUND_RATE, numberOfChannels: 2, bitrate: 160_000 };
    const audioCodec = codec === 'avc' && await canEncodeAudio('aac', audioOptions) ? 'aac' : 'opus';
    const audioSource = new AudioSampleSource({ codec: audioCodec, bitrate: audioOptions.bitrate });
    output.addAudioTrack(audioSource);
    signal.throwIfAborted();
    sound = { samples: synthesizeSound(plan), source: audioSource };
  }
  const renderer = new FrameRenderer(host, plan, themeRuntime(plan.theme), { preview: true });
  document.body.append(host);
  try {
    await renderer.init();
    signal.throwIfAborted();
    await output.start();
    for (let frame = 0; frame < durationInFrames; frame++) {
      signal.throwIfAborted();
      await renderer.render(frame, ctx);
      signal.throwIfAborted();
      await source.add(frame / fps, 1 / fps);
      if (sound) {
        const start = Math.round(frame * SOUND_RATE / fps);
        const end = Math.round((frame + 1) * SOUND_RATE / fps);
        const sample = new AudioSample({ data: sound.samples.subarray(2 * start, 2 * end), format: 's16',
          numberOfChannels: 2, sampleRate: SOUND_RATE, timestamp: start / SOUND_RATE });
        try {
          await sound.source.add(sample);
        } finally {
          sample.close();
        }
      }
      progress(Math.floor(100 * (frame + 1) / durationInFrames));
    }
    await output.finalize();
    if (packets !== durationInFrames) throw new Error(`Preview encoder returned ${packets} of ${durationInFrames} frames`);
    return new Blob([output.target.buffer!], { type: format.mimeType });
  } finally {
    renderer.destroy();
    host.remove();
    if (output.state === 'started') await output.cancel();
  }
}
