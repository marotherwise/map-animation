import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon.tsx';

type Choice<T> = { value: T; label: string };

export function Select<T extends string | number>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Choice<T>[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const selected = options.findIndex(item => item.value === value);
  const [active, setActive] = useState(0);
  const search = useRef({ prefix: '', time: 0 });

  // Keep the menu clear of the inspector's scroll clipping, including on short screens.
  useLayoutEffect(() => {
    const anchor = trigger.current, list = menu.current;
    if (!open || !anchor || !list) return;
    const rect = anchor.getBoundingClientRect();
    const below = innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    const up = below < list.scrollHeight && above > below;
    const width = Math.min(innerWidth - 16, Math.max(208, rect.width));
    Object.assign(list.style, {
      width: width + 'px',
      left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + 'px',
      maxHeight: Math.min(320, up ? above : below) + 'px',
      top: up ? 'auto' : rect.bottom + 6 + 'px',
      bottom: up ? innerHeight - rect.top + 6 + 'px' : 'auto',
    });
    const dismiss = (e: Event) => {
      if (!list.contains(e.target as Node) && !anchor.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  useEffect(() => {
    if (open) menu.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  function choose(index: number) {
    if (!options[index]) return;
    if (index !== selected) onChange(options[index].value);
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function keyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let index = open ? active : Math.max(0, selected);
    switch (e.key) {
      case 'Tab': setOpen(false); return;
      case 'Escape': setOpen(false); return;
      case 'Enter':
      case ' ':
        if (open) { e.preventDefault(); choose(active); return; }
        break;
      case 'ArrowDown': index = Math.min(options.length - 1, index + 1); break;
      case 'ArrowUp': index = Math.max(0, index - 1); break;
      case 'Home': index = 0; break;
      case 'End': index = options.length - 1; break;
      default: {
        if (e.key.length !== 1) return;
        const prefix = (e.timeStamp - search.current.time < 650 ? search.current.prefix : '') + e.key.toLowerCase();
        search.current = { prefix, time: e.timeStamp };
        const match = options.findIndex(o => o.label.toLowerCase().startsWith(prefix));
        if (match < 0) return;
        index = match;
      }
    }
    e.preventDefault();
    setActive(index);
    setOpen(true);
  }

  return <div className="field">
    <span id={id + '-label'} className="field-label">{label}</span>
    <button ref={trigger} type="button" role="combobox" className="choice"
      aria-haspopup="listbox" aria-labelledby={id + '-label'} aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open ? id + active : undefined} onKeyDown={keyDown}
      onClick={() => { setActive(Math.max(selected, 0)); setOpen(!open); }}>
      <bdi>{options[selected]?.label ?? value}</bdi><Icon name="down" size={15} />
    </button>
    {open && createPortal(
      <div ref={menu} id={id} className="choice-menu" role="listbox" aria-label={label}>
        {options.map((item, index) =>
          <div role="option" key={item.value} id={id + index} aria-selected={selected === index}
            className={index === active ? 'highlight' : ''}
            onPointerMove={() => setActive(index)} onMouseDown={e => e.preventDefault()} onClick={() => choose(index)}>
            <bdi>{item.label}</bdi>{index === selected && <Icon name="check" size={16} />}
          </div>)}
      </div>, document.querySelector('.app')!
    )}
  </div>;
}

export function Advanced({ title, children }: { title: string; children: React.ReactNode }) {
  return <details className="advanced">
    <summary>{title}<Icon name="down" size={16} /></summary>
    <div>{children}</div>
  </details>;
}
