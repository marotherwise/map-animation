import { useEffect, useMemo, useState } from 'react';
import { Player } from '@remotion/player';
import { Html5Audio } from 'remotion';
import { soundWav, synthesizeSound } from '../../../packages/effects/sound-design.ts';
import type { AnimationPlan } from '../../../packages/animation-engine/types.ts';
import { MapAnimation } from '../../../remotion/MapAnimation.tsx';
import { DICTS, fmtNumber, type UiLang } from './i18n.ts';

function LivePreview({ plan }: { plan: AnimationPlan }) {
  const [audio, setAudio] = useState('');
  useEffect(() => {
    if (!plan.effects.soundDesign) return;
    const url = URL.createObjectURL(new Blob([soundWav(synthesizeSound(plan))], { type: 'audio/wav' }));
    setAudio(url);
    return () => URL.revokeObjectURL(url);
  }, [plan]);
  return <><MapAnimation plan={plan} preview />{audio && <Html5Audio src={audio} />}</>;
}

export function StudioPreview({ plan, lang }: { plan: AnimationPlan; lang: UiLang }) {
  const [live, setLive] = useState(false);
  const [url, setUrl] = useState('');
  const [percent, setPercent] = useState(0);
  const inputProps = useMemo(() => ({ plan }), [plan]);

  useEffect(() => {
    if (live) return;
    const controller = new AbortController();
    let blobUrl = '';
    async function prepare() {
      const { preparePreview } = await import('./prepare-preview.ts');
      const blob = await preparePreview(plan, controller.signal, setPercent);
      if (controller.signal.aborted) return;
      blobUrl = URL.createObjectURL(blob);
      setUrl(blobUrl);
    }
    void prepare().catch((error) => {
      if (controller.signal.aborted) return;
      console.warn('Using live preview:', error);
      setLive(true);
    });
    return () => {
      controller.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [plan, live]);

  if (live) return <Player component={LivePreview} inputProps={inputProps}
    durationInFrames={plan.durationInFrames} fps={plan.fps} compositionWidth={plan.width} compositionHeight={plan.height}
    controls loop clickToPlay showVolumeControls={!!plan.effects.soundDesign} numberOfSharedAudioTags={0} allowFullscreen
    acknowledgeRemotionLicense style={{ width: '100%', height: '100%' }} />;

  const t = DICTS[lang];
  if (url) return <video className="prepared-preview" aria-label={t.preview} src={url}
    autoPlay controls loop muted={!plan.effects.soundDesign} playsInline preload="auto" onError={() => setLive(true)} />;

  return <div className="empty-state">
    <label>{t.preparingPreview} {fmtNumber(percent, lang)}% <progress max={100} value={percent} /></label>
    <button type="button" onClick={() => setLive(true)}>{t.useLivePreview}</button>
  </div>;
}
