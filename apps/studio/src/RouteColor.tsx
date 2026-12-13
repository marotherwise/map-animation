import React, { useEffect, useId, useRef, useState } from 'react';
import { Icon } from './Icon.tsx';
import type { Dict } from './i18n.ts';
import { fromHex, normalizeHex, toHex, type HSV } from './color.ts';

const swatches = ['#FFFFFF', '#FFD166', '#FF794D', '#FF526D', '#BB96FF', '#4AA9FF', '#42DBBA', '#172A46'];
const clamp = (n: number) => Math.min(1, Math.max(0, n));

export function RouteColor({ value, theme, onChange, t }: {
  value: string; theme: string; onChange: (hex: string) => void; t: Dict;
}) {
  const id = useId();
  const hex = normalizeHex(value || theme) ?? '#FFFFFF';
  const [color, setColor] = useState(() => fromHex(hex));
  const [draft, setDraft] = useState(hex);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // Preserve the hue while dragging through grey or black.
    setColor(old => toHex(old) === hex ? old : fromHex(hex));
    setDraft(hex);
  }, [hex]);

  // A top-layer popover never participates in the inspector's scroll layout.
  function place(picker: HTMLDivElement) {
    const rect = trigger.current!.getBoundingClientRect();
    const width = Math.min(innerWidth - 24, Math.max(280, rect.width));
    const below = innerHeight - rect.bottom - 18;
    const above = rect.top - 18;
    const up = below < 300 && above > below;
    Object.assign(picker.style, {
      width: width + 'px',
      left: Math.max(12, Math.min(rect.left, innerWidth - width - 12)) + 'px',
      maxHeight: (up ? above : below) + 'px',
      top: up ? 'auto' : rect.bottom + 6 + 'px',
      bottom: up ? innerHeight - rect.top + 6 + 'px' : 'auto',
    });
  }

  useEffect(() => {
    if (!open) return;
    const picker = document.getElementById(id)!;
    const dismiss = (event: Event) => {
      if (!picker.contains(event.target as Node)) picker.hidePopover();
    };
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [id, open]);

  function update(next: HSV) {
    setColor(next);
    setDraft(toHex(next));
    onChange(toHex(next));
  }
  function sample(e: React.PointerEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    update({ h: color.h, s: clamp((e.clientX - r.left) / r.width), v: clamp(1 - (e.clientY - r.top) / r.height) });
  }
  function commit() {
    const next = normalizeHex(draft);
    setDraft(next ?? hex);
    if (next && next !== hex) onChange(next);
  }

  return <div className="route-color">
    <button ref={trigger} type="button" className="color-trigger" aria-expanded={open} aria-controls={id}
      aria-haspopup="dialog" popoverTarget={id}>
      <span>{t.routeColor}</span>
      <i style={{ backgroundColor: hex }} />
      <code>{value ? hex : t.themeColor}</code>
      <Icon name="down" size={15} />
    </button>
    <div popover="auto" className="palette-popup" id={id} role="dialog" aria-label={t.routeColor}
      onBeforeToggle={e => {
        if (e.newState === 'open') place(e.currentTarget);
        setOpen(e.newState === 'open');
      }}>
      <div className="color-tools">
        <div className="swatches">
          {swatches.map(choice => <button key={choice} title={choice} type="button" aria-label={choice}
            aria-pressed={hex === choice} style={{ backgroundColor: choice }}
            onClick={() => update(fromHex(choice))} />)}
        </div>
        <div className="shade" style={{ backgroundColor: 'hsl(' + color.h + ' 100% 50%)' }}
          onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); sample(e); }}
          onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) sample(e); }}>
          <i style={{ left: color.s * 100 + '%', top: (1 - color.v) * 100 + '%' }} />
          {(['s', 'v'] as const).map(axis => <input key={axis} type="range" min={0} max={100}
            aria-label={axis === 's' ? t.saturation : t.brightness} value={Math.round(color[axis] * 100)}
            onChange={e => update({ ...color, [axis]: e.target.valueAsNumber / 100 })} />)}
        </div>
        <input className="hue" type="range" min={0} max={360} aria-label={t.hue} value={color.h}
          onChange={e => update({ ...color, h: e.target.valueAsNumber })} />
        <div className="row">
          <input aria-label={t.hex} type="text" dir="ltr" spellCheck={false} maxLength={7}
            value={draft} onChange={e => setDraft(e.target.value)} onBlur={commit}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape' && draft !== hex) { e.preventDefault(); setDraft(hex); }
            }} />
          <button type="button" className="plain link" disabled={!value} onClick={() => onChange('')}>{t.resetColor}</button>
        </div>
      </div>
    </div>
  </div>;
}
