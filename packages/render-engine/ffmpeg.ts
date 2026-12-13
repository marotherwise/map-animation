/**
 * FFmpeg discovery and encoder settings.
 * Preference: MAP_ANIMATION_FFMPEG -> tools/ffmpeg -> PATH -> Remotion's bundled
 * FFmpeg. NVENC is used only after a real 1-frame test encode succeeds.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { TOOLS_DIR } from '../data-manager/paths.ts';
import type { OutputFormat } from '../animation-engine/types.ts';

export interface FfmpegInfo {
  ffmpeg: string;
  ffprobe: string | null;
  version: string;
  source: 'env' | 'tools' | 'path' | 'remotion';
  encoders: { libx264: boolean; h264_nvenc: boolean; hevc_nvenc: boolean; prores_ks: boolean; libvpx_vp9: boolean };
  nvencWorks: boolean;
}

let cached: FfmpegInfo | undefined;

function runs(cmd: string, args: string[]): string | null {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  if (r.error || r.status !== 0) return null;
  return `${r.stdout}${r.stderr}`;
}

function candidates(): { path: string; source: FfmpegInfo['source'] }[] {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const list: { path: string; source: FfmpegInfo['source'] }[] = [];
  if (process.env.MAP_ANIMATION_FFMPEG) list.push({ path: process.env.MAP_ANIMATION_FFMPEG, source: 'env' });
  list.push({ path: join(TOOLS_DIR, 'ffmpeg', 'bin', `ffmpeg${exe}`), source: 'tools' });
  list.push({ path: `ffmpeg${exe}`, source: 'path' });
  try {
    const req = createRequire(import.meta.url);
    const pkg = req.resolve(`@remotion/compositor-${process.platform}-${process.arch}${process.platform === 'win32' ? '-msvc' : ''}/package.json`);
    list.push({ path: join(dirname(pkg), `ffmpeg${exe}`), source: 'remotion' });
  } catch {
    /* not installed for this platform */
  }
  return list;
}

export function findFfmpeg(refresh = false): FfmpegInfo {
  if (cached && !refresh) return cached;
  for (const c of candidates()) {
    if (c.source !== 'path' && !existsSync(c.path)) continue;
    const v = runs(c.path, ['-hide_banner', '-version']);
    if (!v) continue;
    const enc = runs(c.path, ['-hide_banner', '-encoders']) ?? '';
    const has = (n: string) => new RegExp(`\\s${n}\\s`).test(enc);
    const probe = c.path.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe'));
    const info: FfmpegInfo = {
      ffmpeg: c.path,
      ffprobe: runs(probe, ['-hide_banner', '-version']) ? probe : null,
      version: (v.match(/ffmpeg version (\S+)/) ?? [])[1] ?? 'unknown',
      source: c.source,
      encoders: { libx264: has('libx264'), h264_nvenc: has('h264_nvenc'), hevc_nvenc: has('hevc_nvenc'), prores_ks: has('prores_ks'), libvpx_vp9: has('libvpx-vp9') },
      nvencWorks: false,
    };
    if (info.encoders.h264_nvenc) {
      // listed is not enough: the driver/GPU must accept a session
      info.nvencWorks = runs(c.path, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.1', '-frames:v', '1', '-c:v', 'h264_nvenc', '-f', 'null', '-']) !== null;
    }
    cached = info;
    return info;
  }
  throw new Error('FFmpeg not found. Run setup.bat, install FFmpeg (winget install Gyan.FFmpeg) or set MAP_ANIMATION_FFMPEG.');
}

export interface EncodePlan {
  args: string[];
  encoder: string;
  inputCodec: 'mjpeg' | 'png';
  extension: string;
}

/** FFmpeg arguments for an image2pipe input of rendered frames. */
export function encodeArgs(opts: { format: OutputFormat; fps: number; width: number; height: number; encoder: 'auto' | 'x264' | 'nvenc'; transparent: boolean; quality: 'draft' | 'standard' | 'high' | 'cinematic'; output: string; audioFile?: string; ff: FfmpegInfo }): EncodePlan {
  const { format, fps, ff } = opts;
  const inputCodec = format === 'mp4' && !opts.transparent ? 'mjpeg' : 'png';
  const input = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', inputCodec, '-i', '-'];
  if (opts.audioFile) input.push('-i', opts.audioFile, '-map', '0:v:0', '-map', '1:a:0');
  // Short transient-heavy effects: give AAC more bits, since upload platforms re-encode anyway.
  const audioCodec = format === 'prores' ? ['-c:a', 'pcm_s16le']
    : format === 'webm' ? ['-c:a', 'libopus', '-b:a', '160k'] : ['-c:a', 'aac', '-b:a', '256k'];
  const audio = opts.audioFile ? audioCodec : ['-an'];
  const bt709 = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'];
  const toYuv = (pix: string) => ['-vf', `scale=in_range=full:out_range=tv:out_color_matrix=bt709:flags=lanczos+accurate_rnd+full_chroma_int,format=${pix}`];
  const meta = ['-metadata', 'comment=Made with Map Animation (local, offline). Data: see sidecar .json'];
  if (format === 'mp4') {
    const wantNv = opts.encoder === 'nvenc' || (opts.encoder === 'auto' && ff.nvencWorks);
    if (opts.encoder === 'nvenc' && !ff.nvencWorks) throw new Error('NVENC was requested but the GPU encoder is not available. Use --encoder x264.');
    const cq = { draft: 26, standard: 21, high: 18, cinematic: 16 }[opts.quality];
    const crf = { draft: 24, standard: 20, high: 17, cinematic: 15 }[opts.quality];
    const video = wantNv
      ? ['-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', String(cq), '-b:v', '0', '-maxrate', '60M', '-bufsize', '120M', '-spatial-aq', '1', '-temporal-aq', '1', '-aq-strength', '8', '-rc-lookahead', '32', '-bf', '3', '-b_ref_mode', 'middle', '-profile:v', 'high']
      : ['-c:v', 'libx264', '-preset', opts.quality === 'draft' ? 'veryfast' : 'slow', '-crf', String(crf), '-profile:v', 'high', '-tune', 'film', '-x264-params', 'aq-mode=3'];
    if (!wantNv && !ff.encoders.libx264) throw new Error('This FFmpeg build has no libx264 encoder.');
    return { args: [...input, ...toYuv('yuv420p'), ...video, ...bt709, '-r', String(fps), ...audio, '-movflags', '+faststart', ...meta, opts.output], encoder: wantNv ? 'h264_nvenc' : 'libx264', inputCodec, extension: '.mp4' };
  }
  if (format === 'prores') {
    if (!ff.encoders.prores_ks) throw new Error('This FFmpeg build has no ProRes encoder.');
    const video = opts.transparent
      ? ['-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-alpha_bits', '16', '-vendor', 'apl0']
      : ['-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-vendor', 'apl0'];
    return { args: [...input, ...video, ...bt709, '-r', String(fps), ...audio, ...meta, opts.output], encoder: 'prores_ks', inputCodec, extension: '.mov' };
  }
  if (format === 'webm') {
    if (!ff.encoders.libvpx_vp9) throw new Error('This FFmpeg build has no VP9 encoder.');
    const pix = opts.transparent ? 'yuva420p' : 'yuv420p';
    return {
      args: [...input, '-c:v', 'libvpx-vp9', '-pix_fmt', pix, '-b:v', '0', '-crf', opts.quality === 'draft' ? '34' : '22', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', ...(opts.transparent ? ['-auto-alt-ref', '0'] : []), '-r', String(fps), ...audio, ...meta, opts.output],
      encoder: 'libvpx-vp9',
      inputCodec,
      extension: '.webm',
    };
  }
  throw new Error(`encodeArgs: ${format} is not a video format`);
}

export interface ProbeResult {
  codec: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationSec: number;
  pixFmt: string;
  hasAudio: boolean;
  sizeBytes: number;
}

export function probe(path: string): ProbeResult | null {
  const ff = findFfmpeg();
  if (!ff.ffprobe) return null;
  const out = runs(ff.ffprobe, ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,codec_type,width,height,r_frame_rate,nb_read_frames,pix_fmt:format=duration,size', '-of', 'json', path]);
  if (!out) return null;
  const j = JSON.parse(out) as { streams: Record<string, string | number>[]; format: { duration: string; size: string } };
  const v = j.streams.find((s) => s.codec_type === 'video');
  if (!v) return null;
  const [n, d] = String(v.r_frame_rate).split('/').map(Number);
  return {
    codec: String(v.codec_name),
    width: Number(v.width),
    height: Number(v.height),
    fps: d ? n / d : n,
    frames: Number(v.nb_read_frames),
    durationSec: Number(j.format.duration),
    pixFmt: String(v.pix_fmt),
    hasAudio: j.streams.some((s) => s.codec_type === 'audio'),
    sizeBytes: Number(j.format.size),
  };
}
