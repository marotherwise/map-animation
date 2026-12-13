const paths = {
  plug: 'M8 3v5m8-5v5M5 8h14v3a7 7 0 0 1-14 0zM12 18v4',
  down: 'm6 9 6 6 6-6',
  film: 'M3 4h18v16H3zM3 9h18M8 4l-3 5m9-5-3 5m9-5-3 5',
  swap: 'M7 20V4L3 8m14-4v16l4-4',
  add: 'M5 12h14M12 5v14',
  save: 'M6 3h12v18l-6-4-6 4z',
  export: 'M12 15V3m-5 5 5-5 5 5M4 14v6h16v-6',
  folder: 'M2 5h8l2 3h10v12H2z',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2c-6 6-6 14 0 20 6-6 6-14 0-20Z',
  check: 'm5 12 5 5L20 6',
  expand: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  previous: 'M5 5v14m14-14L9 12l10 7z',
  next: 'M19 5v14M5 5l10 7-10 7z',
  play: 'M6 4v16l13-8z',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v6m0-10v.4',
};
export type SymbolName = keyof typeof paths;

export function Icon({ name, size = 17 }: { name: SymbolName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill={name === 'play' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
