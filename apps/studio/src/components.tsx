/** Small building blocks of the studio interface. */
import React, { useEffect, useId, useRef, useState } from 'react';
import { api, type CityHit } from './api.ts';
import { fmtNumber, type Dict, type UiLang } from './i18n.ts';

export function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="section">
      <header className="section-head">
        <h3>{title}</h3>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, label, shapes }: { shapes?: boolean; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className={shapes ? 'segmented shapes' : 'segmented'} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {shapes && <i style={{ aspectRatio: o.label.replace(':', '/') }} />}
          <bdi>{o.label}</bdi>
        </button>
      ))}
    </div>
  );
}

export function Slider({ label, value, display, min, max, step, onChange }: {
  label: string; value: number; display: string; min: number; max: number; step: number; onChange: (value: number) => void;
}) {
  function adjust(delta: number) {
    onChange(Math.min(max, Math.max(min, Number((value + delta).toFixed(2)))));
  }
  return <div className="slider-field">
    <div className="row">
      <span className="field-label">{label}</span>
      <button type="button" aria-label={label + ' −'} disabled={value <= min} onClick={() => adjust(-step)}>−</button>
      <output>{display}</output>
      <button type="button" aria-label={label + ' +'} disabled={value >= max} onClick={() => adjust(step)}>+</button>
    </div>
    <input aria-label={label} aria-valuetext={display} type="range" min={min} max={max} step={step} value={value}
      style={{ '--fill': (value - min) / (max - min) * 100 + '%' } as React.CSSProperties}
      onChange={e => onChange(e.target.valueAsNumber)} />
  </div>;
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** Builds a query that resolves to exactly the chosen city (country or region qualifier). */
function queryFor(hit: CityHit, all: CityHit[], lang: UiLang): string {
  const sameCountry = all.filter((h) => h.id !== hit.id && h.name === hit.name && h.country === hit.country).length > 0;
  if (lang === 'ar' && hit.nameAr && hit.countryAr && !sameCountry) return `${hit.nameAr}، ${hit.countryAr}`;
  if (sameCountry && hit.admin1) return `${hit.name}, ${hit.admin1}`;
  return `${hit.name}, ${hit.country}`;
}

export function CityInput({ value, onChange, placeholder, label, t, lang, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; label: string; t: Dict; lang: UiLang; autoFocus?: boolean }) {
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<CityHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const seq = useRef(0);
  const listId = useId();
  useEffect(() => {
    const q = value.trim();
    if (!open || q.length < 2) {
      setHits([]);
      return;
    }
    const my = ++seq.current;
    setBusy(true);
    const timer = setTimeout(() => {
      api
        .search(q)
        .then((r) => {
          if (my === seq.current) {
            setHits(r.results);
            setActive(0);
          }
        })
        .catch(() => my === seq.current && setHits([]))
        .finally(() => my === seq.current && setBusy(false));
    }, 140);
    return () => clearTimeout(timer);
  }, [value, open]);
  const pick = (h: CityHit) => {
    onChange(queryFor(h, hits, lang));
    setOpen(false);
  };
  return (
    <div className="city-input">
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        aria-label={label}
        autoFocus={autoFocus}
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls={listId}
        dir="auto"
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!open || !hits.length) return;
          if (e.key === 'ArrowDown') {
            setActive((a) => Math.min(hits.length - 1, a + 1));
            e.preventDefault();
          } else if (e.key === 'ArrowUp') {
            setActive((a) => Math.max(0, a - 1));
            e.preventDefault();
          } else if (e.key === 'Enter') {
            pick(hits[active]);
            e.preventDefault();
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && value.trim().length >= 2 && (
        <ul className="suggestions" id={listId} role="listbox">
          {busy && hits.length === 0 && <li className="muted">{t.searching}</li>}
          {!busy && hits.length === 0 && <li className="muted">{t.noMatch}</li>}
          {hits.map((h, i) => (
            <li key={h.id} role="option" aria-selected={i === active} className={i === active ? 'active' : ''} onMouseDown={() => pick(h)} onMouseEnter={() => setActive(i)}>
              <span className="s-name">{lang === 'ar' ? h.nameAr ?? h.name : h.name}</span>
              <span className="s-alt">{lang === 'ar' ? h.name : h.nameAr ?? ''}</span>
              <span className="s-meta">
                {[lang === 'ar' ? h.admin1Ar ?? h.admin1 : h.admin1, lang === 'ar' ? h.countryAr ?? h.country : h.country].filter(Boolean).join(lang === 'ar' ? '، ' : ', ')}
                {h.population > 0 && ` · ${t.pop} ${fmtNumber(h.population, lang)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ProgressBar({ value, tone }: { value: number; tone?: 'ok' | 'bad' | 'busy' }) {
  return (
    <div className={`progress ${tone ?? ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <div style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
    </div>
  );
}

export function Modal({ onClose, children, title, closeLabel }: { onClose: () => void; children: React.ReactNode; title: string; closeLabel: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} className="modal" onCancel={onClose}
      onClick={(event) => { if (event.target === ref.current) onClose(); }}>
      <div className="modal-inner">
        <header>
          <h3>{title}</h3>
          <button type="button" className="ghost small" onClick={onClose}>{closeLabel}</button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
