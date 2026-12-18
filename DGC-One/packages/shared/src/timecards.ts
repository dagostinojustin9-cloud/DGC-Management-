/** Overtime rules and calculation shared by the API (payroll export, approvals) and the web app. */
export interface OvertimeRules {
  /** Hours per day after which time is overtime; 0 = no daily overtime. */
  dailyOtHours: number;
  /** Hours per week (Mon–Sun) after which time is overtime; 0 = no weekly overtime. */
  weeklyOtHours: number;
}

export interface OtEntry {
  id: string;
  work_date: string;
  clock_in: string;
  hours: number | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Split one person's entries for one week into regular and overtime hours.
 * Daily overtime is applied first; weekly overtime counts only hours that were still regular.
 * Entries are processed in clock-in order, so overtime lands on the latest work.
 */
export function splitOvertime(entries: OtEntry[], rules: OvertimeRules): Map<string, { regular: number; overtime: number }> {
  const out = new Map<string, { regular: number; overtime: number }>();
  const dayUsed = new Map<string, number>();
  let weekRegular = 0;
  for (const e of [...entries].sort((a, b) => a.clock_in.localeCompare(b.clock_in))) {
    const h = Math.max(0, e.hours ?? 0);
    const used = dayUsed.get(e.work_date) ?? 0;
    const dailyLeft = rules.dailyOtHours > 0 ? Math.max(0, rules.dailyOtHours - used) : Infinity;
    let regular = Math.min(h, dailyLeft);
    let overtime = h - regular;
    dayUsed.set(e.work_date, used + h);
    const weeklyLeft = rules.weeklyOtHours > 0 ? Math.max(0, rules.weeklyOtHours - weekRegular) : Infinity;
    const keep = Math.min(regular, weeklyLeft);
    overtime += regular - keep;
    regular = keep;
    weekRegular += regular;
    out.set(e.id, { regular: r2(regular), overtime: r2(overtime) });
  }
  return out;
}

/** Great-circle distance in metres. */
export function distanceMetres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
