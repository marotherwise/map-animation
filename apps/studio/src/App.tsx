/** Map Animation Studio: compose, preview and export map animations locally. */
import React, { useEffect, useState } from 'react';
import { Monitor } from './Monitor.tsx';
import { Select, Advanced } from './Select.tsx';
import { RouteColor } from './RouteColor.tsx';
import { McpGuide } from './McpGuide.tsx';
import { Icon } from './Icon.tsx';
import type { AnimationPlan, AnimationRequest, AspectRatio, Language, QualityPreset, Resolution, ThemeId } from '../../../packages/animation-engine/types.ts';
import { api, mediaUrl, relativeToOutput, subscribeJobs, StudioApiError, type ApiError, type DoctorReport, type Info, type Job, type PackInfo, type PlanSummary, type Preset, type RecentItem } from './api.ts';
import { CityInput, Field, Modal, ProgressBar, Section, Segmented, Slider, Toggle } from './components.tsx';
import { DICTS, fmtNumber, translateNote, type UiLang } from './i18n.ts';

type Form = Required<Pick<AnimationRequest, 'from' | 'to' | 'theme' | 'duration' | 'aspectRatio' | 'resolution' | 'fps' | 'language' | 'numerals' | 'routeType' | 'quality' | 'cameraStyle' | 'labels' | 'showDistance' | 'travelIcon' | 'motionBlur' | 'soundDesign' | 'safeZone' | 'background' | 'format' | 'encoder'>> & {
  via: string[];
  routeColor: string;
  branding: string;
};

const DEFAULT_FORM: Form = {
  from: 'Jeddah, Saudi Arabia',
  to: 'Rotterdam, The Netherlands',
  via: [],
  theme: 'realistic',
  duration: 6,
  aspectRatio: '9:16',
  resolution: '1080p',
  fps: 60,
  language: 'en',
  numerals: 'latn',
  routeType: 'flight',
  quality: 'high',
  cameraStyle: 'auto',
  labels: 'all',
  showDistance: true,
  travelIcon: 'auto',
  motionBlur: 1,
  soundDesign: false,
  safeZone: 'social',
  background: 'map',
  format: 'mp4',
  encoder: 'auto',
  routeColor: '',
  branding: '',
};

const FORM_KEY = 'map-animation.form.v1';
const MOTION_KEY = 'map-animation.ui-motion';
type Motion = 'system' | 'on' | 'off';

function toRequest(f: Form): AnimationRequest {
  const { routeColor, branding, via, ...rest } = f;
  const req: AnimationRequest = { ...rest, via: via.map((v) => v.trim()).filter(Boolean) };
  if (!req.via?.length) delete req.via;
  if (routeColor) req.routeColor = routeColor;
  if (branding.trim()) req.branding = { text: branding.trim() };
  return req;
}

function fromRequest(r: Partial<AnimationRequest>, base: Form): Form {
  const next: Form = { ...base };
  for (const [k, v] of Object.entries(r)) {
    if (v === undefined || k === 'output' || k === 'stillFrame' || k === 'concurrency' || k === 'terrain' || k === 'clouds' || k === 'attribution') continue;
    if (k === 'branding') next.branding = typeof v === 'object' ? (v as { text?: string }).text ?? '' : String(v);
    else if (k === 'via') next.via = v as string[];
    else (next as unknown as Record<string, unknown>)[k] = v;
  }
  return next;
}

function fmtTime(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '';
  const s = Math.max(0, Math.round(sec));
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`;
}

export function App() {
  const backdrop = React.useRef<HTMLCanvasElement>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [lang, setLang] = useState<UiLang>('en');
  const t = DICTS[lang];
  const [motion, setMotion] = useState<Motion>(() => {
    const saved = localStorage.getItem(MOTION_KEY);
    return saved === 'on' || saved === 'off' ? saved : 'system';
  });
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const animated = motion === 'system' ? !reduced : motion === 'on';
  const [form, setForm] = useState<Form>(() => {
    try {
      const saved = localStorage.getItem(FORM_KEY);
      return saved ? { ...DEFAULT_FORM, ...JSON.parse(saved) } : DEFAULT_FORM;
    } catch {
      return DEFAULT_FORM;
    }
  });
  const [plan, setPlan] = useState<AnimationPlan | null>(null);
  const [panel, setPanel] = useState<'map' | 'motion' | 'output'>('map');
  const [position, setPosition] = useState(0.58);
  const [summary, setSummary] = useState<PlanSummary | null>(null);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tab, setTab] = useState<'jobs' | 'recent' | 'presets' | 'data'>('jobs');
  const [presets, setPresets] = useState<Preset[]>([]);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [packs, setPacks] = useState<PackInfo[] | null>(null);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [playing, setPlaying] = useState<{ url: string; title: string; output: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [library, setLibrary] = useState(false);
  const [details, setDetails] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [presetName, setPresetName] = useState<string | null>(null);
  const [presetError, setPresetError] = useState('');
  const [exporting, setExporting] = useState(false);
  const openLibrary = (page: typeof tab) => {
    setTab(page);
    setLibrary(true);
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setForm(f => f[k] === v ? f : ({
      ...f, [k]: v,
      ...(k === 'format' && v === 'mp4' ? { background: 'map' as const } : {}),
    }));
  };

  useEffect(() => {
    localStorage.setItem(FORM_KEY, JSON.stringify(form));
  }, [form]);

  useEffect(() => {
    api.info().then((i) => {
      setInfo(i);
      if (i.settings.uiLanguage) setLang(i.settings.uiLanguage);
    }).catch((e) => setError({ code: 'STUDIO', message: (e as Error).message }));
    api.jobs().then(setJobs).catch(() => undefined);
    api.presets().then(setPresets).catch(() => undefined);
    api.recent().then(setRecent).catch(() => undefined);
    api.status().then(setDoctor).catch(() => undefined);
    return subscribeJobs((j) => {
      setJobs((list) => {
        const i = list.findIndex((x) => x.id === j.id);
        if (i < 0) return [j, ...list];
        const copy = list.slice();
        copy[i] = j;
        return copy;
      });
      if (j.status === 'done' && j.kind === 'render') api.recent().then(setRecent).catch(() => undefined);
      if (j.kind === 'install' && (j.status === 'done' || j.status === 'failed')) api.packs().then(setPacks).catch(() => undefined);
    });
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    if (tab === 'data' && !packs) api.packs().then(setPacks).catch(() => undefined);
  }, [tab, packs]);

  // Debounce edits and ignore replies for superseded routes.
  useEffect(() => {
    setError(null);
    if (!form.from.trim() || !form.to.trim()) {
      setPlan(null);
      setSummary(null);
      setPlanning(false);
      return;
    }
    let active = true;
    setPlanning(true);
    const timer = setTimeout(() => {
      api.plan(toRequest(form)).then(r => {
        if (!active) return;
        setPlan(r.plan);
        setSummary(r.summary);
      }).catch(e => {
        if (!active) return;
        setPlan(null);
        setSummary(null);
        setError(e instanceof StudioApiError ? e.info : { code: 'ERROR', message: e.message });
      }).finally(() => { if (active) setPlanning(false); });
    }, 350);
    return () => { active = false; clearTimeout(timer); };
  }, [form]);

  const doExport = async () => {
    setError(null);
    setExporting(true);
    try {
      await api.render(toRequest(form));
      openLibrary('jobs');
    } catch (e) {
      setError(e instanceof StudioApiError ? e.info : { code: 'ERROR', message: (e as Error).message });
    } finally {
      setExporting(false);
    }
  };

  const savePreset = async () => {
    if (!presetName?.trim()) return;
    const { from: _f, to: _t, via: _v, ...rest } = toRequest(form);
    try {
      await api.savePreset(presetName.trim(), rest);
      setPresets(await api.presets());
      setPresetName(null);
      openLibrary('presets');
    } catch (e) {
      setPresetError((e as Error).message);
    }
  };

  const switchLang = (l: UiLang) => {
    setLang(l);
    api.settings({ uiLanguage: l }).catch(() => undefined);
  };

  const transparentOk = form.format === 'prores' || form.format === 'webm' || form.format === 'png-sequence' || form.format === 'still';
  const themes = info?.themes ?? [];
  const busyJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'planning' || j.status === 'rendering' || j.status === 'encoding').length;


  return (
    <div className="app" data-motion={animated ? 'on' : 'off'}>
      <canvas className="backdrop" data-theme={plan?.theme} ref={backdrop} width={48} height={32} aria-hidden="true" />
      <header className="topbar">
        <div className="brand">
          <img src="/assets/mark.svg" alt="" width="43" height="28" />
          <h1>{t.appName}</h1>
        </div>
        <div className="topbar-right">
          <button className="plain" onClick={() => switchLang(lang === 'ar' ? 'en' : 'ar')}><Icon name="globe" />{lang === 'ar' ? 'English' : 'العربية'}</button>
          <button className="plain" onClick={() => openLibrary('recent')}><Icon name="folder" />{t.library}</button>
          <button className="ghost save" onClick={() => { setPresetName(''); setPresetError(''); }} aria-label={t.savePreset} title={t.savePreset}><Icon name="save" /></button>
          <button className="accent" onClick={doExport} disabled={planning || exporting || !plan}>
            <Icon name="export" />{t.export}
          </button>
        </div>
      </header>

      <main className="layout">
        <aside className="panel controls" aria-label={lang === 'ar' ? 'إعدادات الخريطة' : 'Map settings'} tabIndex={0}>
          <nav className="inspector-tabs">
            {(['map', 'motion', 'output'] as const).map(key =>
              <button key={key} aria-pressed={panel === key} onClick={() => setPanel(key)}>{t.panels[key]}</button>
            )}
          </nav>
          <div className="inspector-body" key={panel}>
          {panel === 'map' && <>
            <Section title={t.route} aside={<button className="plain link" onClick={() => setForm(f => ({ ...f, from: f.to, to: f.from, via: [...f.via].reverse() }))}>
              <Icon name="swap" size={15} />{t.swap}</button>}>
              <div className="stops">
                <Field label={t.from}>
                  <CityInput value={form.from} onChange={(v) => set('from', v)} placeholder={t.fromPh} label={t.from} t={t} lang={lang} />
                </Field>
                {form.via.map((v, i) => (
                  <div className="stop-row" key={i}>
                    <CityInput value={v} onChange={(nv) => set('via', form.via.map((x, j) => (j === i ? nv : x)))} placeholder={t.stopPh} label={t.stopPh} t={t} lang={lang} />
                    <button type="button" className="ghost small" onClick={() => set('via', form.via.filter((_, j) => j !== i))} aria-label={t.remove}>
                      ✕
                    </button>
                  </div>
                ))}
                <Field label={t.to}>
                  <CityInput value={form.to} onChange={(v) => set('to', v)} placeholder={t.toPh} label={t.to} t={t} lang={lang} />
                </Field>
              </div>
              <div className="row gap">
                {form.via.length < 8 && (
                  <button type="button" className="plain link" onClick={() => set('via', [...form.via, ''])}>
                    <Icon name="add" size={15} />{t.addStop}
                  </button>
                )}
              </div>
            </Section>

            <Section title={t.theme}>
              <div className="themes">
                {themes.map((th) => (
                  <button key={th.id} aria-pressed={form.theme === th.id} type="button" className={`theme-card ${form.theme === th.id ? 'on' : ''}`} onClick={() => set('theme', th.id as ThemeId)} title={lang === 'ar' ? th.descriptionAr : th.description}>
                    <img src={`/assets/thumbnails/${th.id}.jpg`} alt="" loading="lazy" onError={(e) => ((e.target as HTMLImageElement).style.visibility = 'hidden')} />
                    {form.theme === th.id && <i><Icon name="check" size={13} /></i>}
                    <strong>{t.looks[th.id as ThemeId]}</strong>
                  </button>
                ))}
              </div>
              <RouteColor value={form.routeColor} theme={themes.find(x => x.id === form.theme)?.palette.route ?? '#FFFFFF'}
                t={t} onChange={v => set('routeColor', v)} />
            </Section>
            <Section title={t.text}>
              <Field label={t.language}>
                <Segmented label={t.language} value={form.language} onChange={(v) => set('language', v as Language)} options={(['ar', 'en', 'bilingual'] as const).map((v) => ({ value: v, label: t.langs[v] }))} />
              </Field>
              <Select label={t.labels} value={form.labels} onChange={(v) => set('labels', v)} options={(['all', 'endpoints', 'none'] as const).map((v) => ({ value: v, label: t.labelOpts[v] }))} />
              <Toggle checked={form.showDistance} onChange={(v) => set('showDistance', v)} label={t.showDistance} />
              <Advanced title={t.extraText}>
                <Select label={t.numerals} value={form.numerals} onChange={(v) => set('numerals', v)} options={(['arab', 'latn'] as const).map((v) => ({ value: v, label: t.numeralsOpts[v] }))} />
                <Field label={t.branding}>
                  <input type="text" dir="auto" maxLength={60} value={form.branding} placeholder={t.brandingPh} onChange={(e) => set('branding', e.target.value)} />
                </Field>
              </Advanced>
            </Section>
          </>}
          {panel === 'motion' && <>
            <Section title={t.timing}>
              <Slider label={t.duration} value={form.duration} min={2} max={60} step={0.5}
                display={fmtNumber(form.duration, lang, 1) + ' ' + t.sec} onChange={v => set('duration', v)} />
              <Select label={t.camera} value={form.cameraStyle} onChange={(v) => set('cameraStyle', v)} options={(['auto', 'calm', 'dynamic', 'dramatic'] as const).map((v) => ({ value: v, label: t.cameras[v] }))} />
            </Section>
            <Section title={t.path}>
              <Field label={t.routeType}>
                <Segmented label={t.routeType} value={form.routeType} onChange={v => set('routeType', v)}
                  options={(['flight', 'straight'] as const).map(v => ({ value: v, label: t.routeTypes[v] }))} />
              </Field>
              <Select label={t.icon} value={form.travelIcon} onChange={(v) => set('travelIcon', v)} options={(['auto', 'plane', 'car', 'walker', 'none'] as const).map((v) => ({ value: v, label: t.icons[v] }))} />
              {form.format !== 'png-sequence' && form.format !== 'still' && (
                <Toggle checked={form.soundDesign} onChange={(v) => set('soundDesign', v)} label={t.soundDesign} />
              )}
              <Advanced title={t.advanced}>
                <Slider label={t.motionBlur} value={form.motionBlur} min={0} max={1} step={0.05}
                  display={fmtNumber(Math.round(form.motionBlur * 100), lang) + (lang === 'ar' ? '٪' : '%')}
                  onChange={v => set('motionBlur', v)} />
              </Advanced>
            </Section>
          </>}
          {panel === 'output' && <>
            <Section title={t.video}>
              <Field label={t.aspect} hint={t.aspectHints[form.aspectRatio]}>
                <Segmented shapes label={t.aspect} value={form.aspectRatio} onChange={(v) => set('aspectRatio', v as AspectRatio)} options={['9:16', '16:9', '1:1', '4:5'].map((v) => ({ value: v as AspectRatio, label: v }))} />
              </Field>
              <Select label={t.format} value={form.format} onChange={(v) => set('format', v)} options={(['mp4', 'prores', 'webm', 'png-sequence'] as const).map((v) => ({ value: v, label: t.formats[v] }))} />
              <div className="grid2">
                <Select label={t.resolution} value={form.resolution} onChange={(v) => set('resolution', v as Resolution)} options={['720p', '1080p', '1440p', '4k'].map((v) => ({ value: v as Resolution, label: v }))} />
                <Select label={t.quality} value={form.quality} onChange={(v) => set('quality', v as QualityPreset)} options={(['draft', 'standard', 'high', 'cinematic'] as const).map((v) => ({ value: v, label: t.qualities[v] }))} />
              </div>
              {transparentOk && (
                <Select label={t.background} value={form.background} onChange={(v) => set('background', v)} options={(['map', 'transparent'] as const).map((v) => ({ value: v, label: t.backgrounds[v] }))} />
              )}
              <Advanced title={t.advanced}>
                <Select label={t.fps} value={form.fps} onChange={(v) => set('fps', v)} options={([24, 30, 60] as const).map((v) => ({ value: v, label: v + ' fps' }))} />
                <Select label={t.safeZone} value={form.safeZone} onChange={(v) => set('safeZone', v)} options={(['social', 'tiktok', 'reels', 'shorts', 'youtube', 'none'] as const).map((v) => ({ value: v, label: t.safeZones[v] }))} />
                {form.format === 'mp4' && (
                  <Select label={t.encoder} value={form.encoder} onChange={(v) => set('encoder', v)} options={(['auto', 'nvenc', 'x264'] as const).map((v) => ({ value: v, label: t.encoders[v] }))} />
                )}
              </Advanced>
            </Section>
          </>}
          </div>
        </aside>

        <section className="stage" aria-label={t.preview} tabIndex={0}>
          <div className="stage-actions">
            <strong>{summary && <><bdi>{lang === 'ar' ? summary.from.nameAr || summary.from.name : summary.from.name}</bdi> → <bdi>{lang === 'ar' ? summary.to.nameAr || summary.to.name : summary.to.name}</bdi></>}</strong>
            {summary && <button className={summary.warnings.length ? "plain distance warning" : "plain distance"} onClick={() => setDetails(true)} title={t.details}>
              {fmtNumber(summary.distanceKm, lang, 1)} {t.km} <Icon name="info" size={15} />
            </button>}
            <button className="plain specs" dir="ltr" onClick={() => {
              setPanel('output');
              document.querySelector('.controls')?.scrollIntoView({ block: 'nearest' });
            }} title={t.video}>
              {form.aspectRatio} · {form.resolution} · {form.fps} fps
            </button>
            <button className="plain expand" aria-label={t.expand} title={t.expand} onClick={e => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void e.currentTarget.closest('.stage')?.requestFullscreen();
            }}><Icon name="expand" /></button>
          </div>
          {error && (
            <div className="alert" role="alert">
              <strong>{error.message}</strong>
              {error.candidates?.length ? (
                <ul>
                  {error.candidates.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              ) : null}
              {error.hint && <p>{error.hint}</p>}
            </div>
          )}
          {plan ? <Monitor plan={plan} lang={lang} position={position} onSeek={setPosition} backdrop={backdrop} /> :
            <div className="empty-state">{planning ? t.previewing : !error && t.emptyBody}</div>}
          {planning && plan && <div role="status" className="updating">{t.previewing}</div>}
          {summary && details && <Modal title={t.details} closeLabel={t.close} onClose={() => setDetails(false)}>
            <div className="summary">
              <div className="stat">
                <span>{t.distance}</span>
                <strong>
                  {fmtNumber(summary.distanceKm, lang)} {t.km}
                </strong>
              </div>
              <div className="stat">
                <span>{t.arrivalZoom}</span>
                <strong>{fmtNumber(summary.arrivalZoom, lang, 1)}</strong>
              </div>
              <div className="stat wide">
                <span>{t.countries}</span>
                <div className="chips">
                  {summary.countries.map((c) => (
                    <i key={c}>{c}</i>
                  ))}
                </div>
              </div>
              <p className="note">{t.previewNote}</p>
              {summary.warnings.length > 0 && (
                <ul className="warnings">
                  {summary.warnings.map((w) => (
                    <li key={w}>{translateNote(w, lang)}</li>
                  ))}
                </ul>
              )}
              <p className="note">{translateNote(summary.routeNote, lang)}</p>
            </div>
          </Modal>}
        </section>
      </main>
      <footer className="footer">
        <button className="plain" onClick={() => openLibrary('data')} title={info?.offline ? t.offlineOn : t.offlineOff}>
          <span className={doctor && !doctor.ok ? 'dot bad' : 'dot'} />{doctor ? doctor.ok ? t.ready : t.problems : t.tabs.data}
        </button>
        <span>{t.attribution}</span>
        <div className="row">
          <button className="plain" onClick={() => setMcpOpen(true)} disabled={!info?.mcpEntry}>
            <Icon name="plug" size={15} />{t.localMcp}
          </button>
          <button className="plain" onClick={() => openLibrary('jobs')}><Icon name="film" size={15} />{t.tabs.jobs} ({fmtNumber(busyJobs, lang)})</button>
        </div>
      </footer>
      {mcpOpen && info && <McpGuide entry={info.mcpEntry} t={t} onClose={() => setMcpOpen(false)} />}
      {presetName !== null && <Modal title={t.savePreset} closeLabel={t.close} onClose={() => setPresetName(null)}>
        <form className="preset-form" onSubmit={e => { e.preventDefault(); void savePreset(); }}>
          <Field label={t.presetName}>
            <input autoFocus type="text" dir="auto" value={presetName} onChange={e => setPresetName(e.target.value)} />
          </Field>
          {presetError && <div role="alert" className="alert">{presetError}</div>}
          <button className="accent" disabled={!presetName.trim()}>{t.savePreset}</button>
        </form>
      </Modal>}
      {library && <Modal title={t.library} closeLabel={t.close} onClose={() => setLibrary(false)}>
        <div className="library">
          <nav className="tabs" role="tablist">
            {(['jobs', 'recent', 'presets', 'data'] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                {t.tabs[k]}
              </button>
            ))}
          </nav>

          {tab === 'jobs' && (
            <div className="list">
              {jobs.length === 0 && <p className="muted pad">{t.noJobs}</p>}
              {jobs.map((j) => {
                const active = j.status === 'queued' || j.status === 'planning' || j.status === 'rendering' || j.status === 'encoding';
                return (
                  <article key={j.id} className={`job ${j.status}`}>
                    <header>
                      <strong dir="auto">{j.title}</strong>
                      <span className="status">{t.status[j.status]}</span>
                    </header>
                    {j.request && <p className="muted small">{[j.request.theme ?? 'realistic', j.request.aspectRatio ?? '9:16', j.request.resolution ?? '1080p', `${j.request.fps ?? 60}fps`, `${j.request.duration ?? 6}${t.sec}`].join(' · ')}</p>}
                    {active && <ProgressBar value={j.progress} tone="busy" />}
                    {active && (
                      <p className="muted small">
                        {Math.round(j.progress * 100)}%{j.fps ? ` · ${j.fps.toFixed(1)} fps` : ''}
                        {j.etaSec != null ? ` · ${fmtTime(j.etaSec)} ${t.left}` : ''}
                      </p>
                    )}
                    {j.status === 'failed' && <p className="error small">{j.error?.message ?? j.message}</p>}
                    {j.status === 'done' && j.thumbnail && info && <img className="thumb" src={mediaUrl(j.thumbnail, info.outputDir)} alt="" />}
                    {j.status === 'done' && j.output && <p className="muted small mono" dir="ltr">{info ? relativeToOutput(j.output, info.outputDir) : j.output}{j.renderSec ? ` · ${j.renderSec.toFixed(1)} s` : ''}</p>}
                    <div className="row gap">
                      {active && (
                        <button type="button" className="ghost small" onClick={() => api.cancel(j.id)}>
                          {t.cancel}
                        </button>
                      )}
                      {j.status === 'done' && j.output && info && /\.(mp4|webm|png)$/i.test(j.output) && (
                        <button type="button" className="ghost small" onClick={() => setPlaying({ url: mediaUrl(j.output!, info.outputDir), title: j.title, output: j.output! })}>
                          ▶ {t.open}
                        </button>
                      )}
                      {j.status === 'done' && j.output && info && (
                        <button type="button" className="ghost small" onClick={() => api.reveal(relativeToOutput(j.output!, info.outputDir))}>
                          {t.reveal}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {tab === 'recent' && (
            <div className="list">
              {recent.length === 0 && <p className="muted pad">{t.noRecent}</p>}
              {recent.map((r) => (
                <article key={r.id} className="recent">
                  {r.thumbnail && info && <img className="thumb small" src={mediaUrl(r.thumbnail, info.outputDir)} alt="" />}
                  <div>
                    <strong dir="auto">{r.title}</strong>
                    <p className="muted small">
                      {r.request.theme ?? 'realistic'} · {r.distanceKm ? `${fmtNumber(r.distanceKm, lang)} ${t.km}` : ''} · {new Date(r.createdAt).toLocaleString(lang === 'ar' ? 'ar-SA-u-nu-arab' : 'en-GB')}
                    </p>
                    <div className="row gap">
                      <button type="button" className="ghost small" onClick={() => { setForm(fromRequest(r.request, { ...form, soundDesign: false })); setLibrary(false); }}>
                        {t.load}
                      </button>
                      {r.exists && info && (
                        <button type="button" className="ghost small" onClick={() => setPlaying({ url: mediaUrl(r.output, info.outputDir), title: r.title, output: r.output })}>
                          ▶ {t.open}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}

          {tab === 'presets' && (
            <div className="list">
              {presets.map((p) => (
                <article key={p.name} className="preset">
                  <div>
                    <strong>{lang === 'ar' ? p.nameAr ?? p.name : p.name}</strong>
                    {p.builtIn && <span className="tag">{t.builtIn}</span>}
                  </div>
                  <div className="row gap">
                    <button
                      type="button"
                      className="ghost small"
                      onClick={() => {
                        setForm(fromRequest(p.request, form));
                        setLibrary(false);
                        setNotice(lang === 'ar' ? `طُبّق: ${p.nameAr ?? p.name}` : `Applied: ${p.name}`);
                        setTimeout(() => setNotice(null), 2500);
                      }}
                    >
                      {t.apply}
                    </button>
                    {!p.builtIn && (
                      <button type="button" className="ghost small" onClick={() => api.deletePreset(p.name).then(() => api.presets()).then(setPresets)}>
                        {t.del}
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}

          {tab === 'data' && (
            <div className="list">
              <h4 className="pad">{t.packs}</h4>
              {(packs ?? []).map((p) => (
                <article key={p.id} className={`pack ${p.installed ? 'ok' : p.required ? 'bad' : ''}`}>
                  <header>
                    <strong>{p.title}</strong>
                    <span className="status">{p.installed ? t.installed : t.missing}</span>
                  </header>
                  <p className="muted small">
                    {p.required ? t.required : t.optional}
                    {p.bytes ? ` · ${(p.bytes / 1e6).toFixed(0)} MB` : ''}
                  </p>
                  {p.problems.map((x) => (
                    <p key={x} className="error small">
                      {x}
                    </p>
                  ))}
                </article>
              ))}
              <div className="row gap pad">
                <button
                  type="button"
                  className="ghost small"
                  disabled={verifying}
                  onClick={async () => {
                    setVerifying(true);
                    try {
                      setPacks(await api.packs(true));
                    } finally {
                      setVerifying(false);
                    }
                  }}
                >
                  {verifying ? '…' : t.verify}
                </button>
                <button type="button" className="ghost small" disabled={!!info?.offline || !packs?.some((p) => !p.installed)} onClick={() => api.installPacks(packs!.filter((p) => !p.installed).map((p) => p.id)).then(() => openLibrary('jobs'))}>
                  {t.install}
                </button>
              </div>
              <Toggle
                checked={!!info?.offline}
                label={t.offlineMode}
                onChange={async (v) => {
                  const r = await api.settings({ offline: v });
                  setInfo((i) => (i ? { ...i, offline: r.offline, settings: { ...i.settings, offline: v } } : i));
                  if (!v && r.offline) setNotice(t.restartNote);
                }}
              />
              <p className="muted small pad">{t.offlineHelp}</p>
              {doctor && (
                <>
                  <h4 className="pad">{t.health}</h4>
                  <ul className="checks">
                    {doctor.checks.filter((c) => !c.id.startsWith('pack:')).map((c) => (
                      <li key={c.id} className={c.level}>
                        <span className="dot" />
                        <div>
                          <strong>{c.title}</strong>
                          <span className="muted small" dir="ltr">
                            {c.detail}
                          </span>
                          {c.level !== 'ok' && c.fix && <span className="small">{c.fix}</span>}
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {info && (
                <p className="muted small pad" dir="ltr">
                  {t.outputFolder}: {info.outputDir} · v{info.version}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="motion-setting">
          <span>{t.uiMotion}</span>
          <Segmented<Motion> label={t.uiMotion} value={motion} onChange={value => {
            setMotion(value);
            localStorage.setItem(MOTION_KEY, value);
          }} options={[
            { value: 'system', label: reduced ? t.systemOff : t.systemOn },
            { value: 'on', label: t.on },
            { value: 'off', label: t.off },
          ]} />
        </div>
      </Modal>}
      {notice && <div className="toast">{notice}</div>}
      {playing && (
        <Modal title={playing.title} onClose={() => setPlaying(null)} closeLabel={t.close}>
          {/\.png$/i.test(playing.output) ? <img className="media" src={playing.url} alt="" /> : <video className="media" src={playing.url} controls autoPlay loop playsInline />}
        </Modal>
      )}
    </div>
  );
}
