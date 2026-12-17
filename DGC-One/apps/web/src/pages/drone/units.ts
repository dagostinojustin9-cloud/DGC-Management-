import { useEffect, useState } from 'react';

export type Units = 'm' | 'ft';
const FT = 0.3048;
const KEY = 'dgc.droneUnits';

/** Display units for drone measurements (stored values are always metres). */
export function useUnits(): [Units, (u: Units) => void] {
  const [u, setU] = useState<Units>(() => (localStorage.getItem(KEY) === 'ft' ? 'ft' : 'm'));
  useEffect(() => localStorage.setItem(KEY, u), [u]);
  return [u, setU];
}

const n = (v: number, d = 2) => v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });

export const fmtLen = (m: number, u: Units) => (u === 'ft' ? `${n(m / FT)} ft` : `${n(m)} m`);
export const fmtElev = fmtLen;
export const fmtArea = (m2: number, u: Units) => (u === 'ft' ? `${n(m2 / (FT * FT), 0)} ft²` : `${n(m2, 1)} m²`);
/** Volumes: cubic metres, or cubic yards (the US earthwork unit). */
export const fmtVol = (m3: number, u: Units) => (u === 'ft' ? `${n(m3 / 0.764554857984, 1)} yd³` : `${n(m3, 1)} m³`);

/** Short label shown next to a measurement on the model. */
export function measureLabel(type: string, r: Record<string, number | string | null> | null, u: Units): string {
  if (!r) return '';
  const num = (k: string) => (typeof r[k] === 'number' ? (r[k] as number) : 0);
  switch (type) {
    case 'distance':
      return fmtLen(num('length'), u);
    case 'polyline':
      return fmtLen(num('length'), u);
    case 'area':
      return fmtArea(num('area'), u);
    case 'elevation':
      return `El. ${fmtElev(num('elevation'), u)}`;
    case 'volume':
      return r.baseMode === 'survey' ? `Cut ${fmtVol(num('cut'), u)} / Fill ${fmtVol(num('fill'), u)}` : `${fmtVol(num('fill'), u)} above base`;
    default:
      return '';
  }
}
