import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';

export interface ProjectOption {
  id: string;
  name: string;
  number: string | null;
  status: string;
}

/** Active and planned projects the user can see, for pickers. */
export function useProjectOptions(): ProjectOption[] {
  const q = useQuery({
    queryKey: ['project-options'],
    queryFn: () => get<{ items: ProjectOption[] }>('/api/projects'),
    staleTime: 60_000,
  });
  return (q.data?.items ?? []).filter((p) => p.status === 'active' || p.status === 'planning' || p.status === 'on_hold');
}

export interface PersonOption {
  id: string;
  name: string;
  title: string | null;
}

export function usePeople(enabled = true): PersonOption[] {
  const q = useQuery({
    queryKey: ['people'],
    queryFn: () => get<{ items: PersonOption[] }>('/api/employees?pageSize=500'),
    staleTime: 60_000,
    enabled,
  });
  return q.data?.items ?? [];
}

/** Monday of the week for a YYYY-MM-DD date. */
export function mondayOf(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function plusDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
export const fmtDay = (day: string) => dayFmt.format(new Date(`${day}T12:00:00Z`));
const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
export const fmtTime = (iso: string | null) => (iso ? timeFmt.format(new Date(iso)) : '—');
export const fmtHours = (h: number | null | undefined) => (h == null ? '—' : `${(Math.round(h * 100) / 100).toFixed(2)} h`);
