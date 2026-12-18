/**
 * FICTIONAL demo data for Phase 6: equipment, crew schedule, time off, timesheets,
 * daily reports and safety records. Every id contains "_demo_" and the script
 * deletes and recreates them, so it can be run repeatedly.
 *
 *   npm run db:seed:fieldops:local
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addDays, localDate, weekStart, zonedToUtc } from '../src/lib/util';

const TZ = 'America/New_York';
const OUT = join(process.cwd(), '.wrangler', 'demo');
const sql: string[] = [];
const q = (v: unknown): string => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const insert = (table: string, row: Record<string, unknown>) => {
  const cols = Object.keys(row);
  sql.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => q(row[c])).join(', ')});`);
};

const today = localDate(TZ);
const now = new Date().toISOString();
const iso = (day: string, hhmm: string) => zonedToUtc(day, hhmm, TZ).toISOString();
const isWeekday = (d: string) => ![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());
/** The n most recent weekdays before today (oldest first). */
const pastWeekdays = (n: number) => {
  const out: string[] = [];
  for (let d = addDays(today, -1); out.length < n; d = addDays(d, -1)) if (isWeekday(d)) out.unshift(d);
  return out;
};
const MED = 'prj_demo_medical';
const WH = 'prj_demo_warehouse';
const SCH = 'prj_demo_school';

// ---------------------------------------------------------------- Clean up
for (const t of ['daily_report_photos', 'daily_report_labor', 'daily_report_equipment']) sql.push(`DELETE FROM ${t} WHERE report_id LIKE 'dly_demo_%';`);
sql.push(
  "DELETE FROM daily_reports WHERE id LIKE 'dly_demo_%';",
  "DELETE FROM equipment_events WHERE equipment_id LIKE 'eqp_demo_%';",
  "DELETE FROM equipment_maintenance WHERE equipment_id LIKE 'eqp_demo_%';",
  "DELETE FROM equipment_reservations WHERE equipment_id LIKE 'eqp_demo_%';",
  "DELETE FROM equipment WHERE id LIKE 'eqp_demo_%';",
  "DELETE FROM crew_assignments WHERE id LIKE 'crw_demo_%';",
  "DELETE FROM time_off_requests WHERE id LIKE 'tof_demo_%';",
  "DELETE FROM time_entries WHERE id LIKE 'tim_demo_%';",
  "DELETE FROM safety_actions WHERE id LIKE 'sac_demo_%';",
  "DELETE FROM safety_inspections WHERE id LIKE 'sin_demo_%';",
  "DELETE FROM safety_incidents WHERE id LIKE 'sic_demo_%';",
  "DELETE FROM toolbox_talks WHERE id LIKE 'tbt_demo_%';",
);

// ---------------------------------------------------------------- Equipment
type E = [string, string, string, string, string, string, number, string, string | null, string | null, number | null, number | null, number | null];
//          id     tag      name                         category    make           model        year  status            project  assigned           hours  odometer interval
const fleet: E[] = [
  ['ex1', 'EX-014', 'Excavator 20 t', 'heavy', 'Caterpillar', '320', 2021, 'in_use', MED, 'usr_demo_emp2', 4212, null, 500],
  ['ex2', 'EX-009', 'Mini excavator 5 t', 'heavy', 'Kubota', 'U55-5', 2019, 'available', SCH, null, 2870, null, 250],
  ['sk1', 'SK-03', 'Compact track loader', 'heavy', 'Bobcat', 'T770', 2022, 'available', MED, null, 1518, null, 250],
  ['dz1', 'DZ-02', 'Dozer', 'heavy', 'John Deere', '650K', 2018, 'in_use', WH, 'usr_demo_foreman', 6890, null, 500],
  ['ld1', 'LD-05', 'Wheel loader', 'heavy', 'Komatsu', 'WA270', 2016, 'maintenance', null, null, 9930, null, 500],
  ['th1', 'TH-11', 'Telehandler 10K', 'lift', 'JLG', '1055', 2020, 'out_of_service', MED, null, 3105, null, 250],
  ['sl1', 'SL-04', 'Scissor lift 26 ft', 'lift', 'Genie', 'GS-2669', 2021, 'available', SCH, null, 640, null, null],
  ['rl1', 'RL-01', 'Smooth drum roller', 'heavy', 'Bomag', 'BW 177', 2017, 'available', null, null, 5402, null, 500],
  ['pu1', 'PU-21', 'Pickup — superintendent', 'vehicle', 'Ford', 'F-250', 2023, 'in_use', MED, 'usr_demo_super', null, 28410, null],
  ['dt1', 'DT-07', 'Dump truck tri-axle', 'vehicle', 'Mack', 'Granite', 2015, 'available', null, null, null, 211_380, null],
  ['tr1', 'TR-04', 'Equipment trailer 20 t', 'trailer', 'Eager Beaver', '20XPT', 2014, 'available', null, null, null, null, null],
  ['gn1', 'GN-02', 'Generator 45 kVA', 'generator', 'Doosan', 'G50', 2020, 'in_use', SCH, 'usr_demo_emp', 3302, null, 250],
  ['ls1', 'LS-02', 'Rotating laser level', 'tool', 'Topcon', 'RL-H5A', 2022, 'available', MED, null, null, null, null],
];
const eqId = (k: string) => `eqp_demo_${k}`;
for (const [k, tag, name, cat, make, model, year, status, proj, who, hours, odo, interval] of fleet) {
  insert('equipment', {
    id: eqId(k), asset_tag: tag, name: `${name} (Demo)`, category: cat, make, model, year, serial_number: `DEMO-${tag.replace('-', '')}-${year}`,
    plate: cat === 'vehicle' ? `DEMO ${tag.slice(-2)}` : null, status, project_id: proj, assigned_to: who, hours, odometer: odo, service_interval_hours: interval,
    registration_expires_on: cat === 'vehicle' || cat === 'trailer' ? addDays(today, k === 'dt1' ? 21 : 200) : null,
    insurance_expires_on: cat === 'vehicle' ? addDays(today, 150) : null, is_demo: 1, created_by: 'usr_demo_admin', created_at: now, updated_at: now,
  });
}
const days = pastWeekdays(10);
const ev = (i: number, k: string, type: string, extra: Record<string, unknown>) =>
  insert('equipment_events', { id: `eqe_demo_${k}_${i}`, equipment_id: eqId(k), type, created_at: now, ...extra });
const ok = (labels: string[]) => JSON.stringify(labels.map((label) => ({ label, ok: true })));
const preUse = ['Fluid levels (engine oil, hydraulic, coolant, fuel)', 'No leaks under the machine', 'Tracks / tires and undercarriage', 'Lights, horn and backup alarm', 'Seat belt and ROPS / FOPS', 'Mirrors, glass and camera', 'Buckets, attachments and pins secured', 'Fire extinguisher present'];
days.slice(-5).forEach((d, i) => {
  ev(i, 'ex1', 'inspection', { project_id: MED, user_id: 'usr_demo_emp2', hours: 4212 - (5 - i) * 7, condition: 'ok', checklist: ok(preUse), created_at: iso(d, '06:50') });
});
ev(10, 'ex1', 'check_out', { project_id: MED, user_id: 'usr_demo_emp2', hours: 4170, created_at: iso(days[days.length - 5], '06:45') });
ev(11, 'th1', 'inspection', {
  project_id: MED, user_id: 'usr_demo_foreman', hours: 3105, condition: 'issue', created_at: iso(days[days.length - 2], '07:05'),
  checklist: JSON.stringify(preUse.map((label, j) => ({ label, ok: j !== 1 }))), notes: 'Hydraulic hose on boom weeping at the fitting. Puddle under the machine.',
});
ev(12, 'th1', 'status', { user_id: 'usr_demo_foreman', status: 'out_of_service', notes: 'Tagged out after failed pre-use inspection', created_at: iso(days[days.length - 2], '07:06') });
ev(13, 'ld1', 'status', { user_id: 'usr_demo_admin', status: 'maintenance', notes: 'At dealer for transmission service', created_at: iso(days[days.length - 4], '10:00') });
ev(14, 'dz1', 'check_out', { project_id: WH, user_id: 'usr_demo_foreman', hours: 6850, created_at: iso(days[0], '07:00') });
ev(15, 'pu1', 'check_out', { project_id: MED, user_id: 'usr_demo_super', odometer: 27950, created_at: iso(days[0], '06:30') });
ev(16, 'gn1', 'check_out', { project_id: SCH, user_id: 'usr_demo_emp', hours: 3290, created_at: iso(days[days.length - 3], '07:10') });

const maint = (id: string, k: string, kind: string, title: string, extra: Record<string, unknown>) =>
  insert('equipment_maintenance', { id: `emt_demo_${id}`, equipment_id: eqId(k), kind, title, created_by: 'usr_demo_admin', created_at: now, updated_at: now, status: 'scheduled', ...extra });
maint('1', 'ex1', 'service', '500-hour service', { due_hours: 4200 }); // overdue by the hour meter
maint('2', 'ex1', 'service', '500-hour service', { status: 'done', completed_on: addDays(today, -95), completed_by: 'usr_demo_admin', hours_at: 3700, cost_cents: 118_500, vendor: 'Demo Equipment Dealer' });
maint('3', 'sk1', 'service', '250-hour service', { due_hours: 1750 });
maint('4', 'th1', 'repair', 'Replace boom hydraulic hose', { due_on: addDays(today, 2), notes: 'Parts ordered.' });
maint('5', 'ld1', 'repair', 'Transmission service', { due_on: addDays(today, 5), vendor: 'Demo Equipment Dealer' });
maint('6', 'dt1', 'inspection', 'Annual DOT inspection', { due_on: addDays(today, -3) }); // overdue by date
maint('7', 'th1', 'inspection', 'Annual lift inspection', { status: 'done', completed_on: addDays(today, -120), completed_by: 'usr_demo_admin', vendor: 'Demo Lift Inspections' });

insert('equipment_reservations', { id: 'ers_demo_1', equipment_id: eqId('rl1'), project_id: WH, requested_by: 'usr_demo_pm2', start_date: addDays(today, 7), end_date: addDays(today, 11), status: 'approved', decided_by: 'usr_demo_admin', decided_at: now, notes: 'Parking lot subgrade', created_at: now });
insert('equipment_reservations', { id: 'ers_demo_2', equipment_id: eqId('sl1'), project_id: MED, requested_by: 'usr_demo_foreman', start_date: addDays(today, 3), end_date: addDays(today, 17), status: 'requested', notes: 'Second floor framing and MEP rough-in', created_at: now });

// ---------------------------------------------------------------- Crew schedule, time off, timesheets
const crew: [string, string, string, string, string][] = [
  ['usr_demo_super', MED, '06:30', '15:30', 'Superintendent'],
  ['usr_demo_foreman', MED, '07:00', '15:30', 'Carpentry foreman'],
  ['usr_demo_emp', MED, '07:00', '15:30', 'Laborer'],
  ['usr_demo_emp2', MED, '07:00', '15:30', 'Operator'],
];
const thisWeek = weekStart(today);
const schedDays: string[] = [];
for (let i = -7; i < 12; i++) {
  const d = addDays(thisWeek, i);
  if (isWeekday(d)) schedDays.push(d);
}
// Drew Sullivan (employee) has approved vacation next Thursday and Friday.
const vacStart = addDays(thisWeek, 10);
const vacEnd = addDays(thisWeek, 11);
let n = 0;
for (const d of schedDays) {
  for (const [u, p, s, e, role] of crew) {
    if (u === 'usr_demo_emp' && d >= vacStart && d <= vacEnd) continue;
    // Thursdays the operator moves to the school project for site prep.
    const thursday = new Date(`${d}T12:00:00Z`).getUTCDay() === 4;
    insert('crew_assignments', { id: `crw_demo_${n++}`, user_id: u, project_id: u === 'usr_demo_emp2' && thursday ? SCH : p, work_date: d, start_time: s, end_time: e, role, created_by: 'usr_demo_super', created_at: now, updated_at: now });
  }
}
insert('time_off_requests', { id: 'tof_demo_1', user_id: 'usr_demo_emp', type: 'vacation', start_date: vacStart, end_date: vacEnd, hours: 16, reason: 'Family trip', status: 'approved', decided_by: 'usr_demo_super', decided_at: now, created_at: now });
insert('time_off_requests', { id: 'tof_demo_2', user_id: 'usr_demo_emp2', type: 'personal', start_date: addDays(thisWeek, 18), end_date: addDays(thisWeek, 18), hours: 8, reason: 'Appointment', status: 'pending', created_at: now });
insert('time_off_requests', { id: 'tof_demo_3', user_id: 'usr_demo_foreman', type: 'vacation', start_date: addDays(thisWeek, 28), end_date: addDays(thisWeek, 32), hours: 40, status: 'pending', created_at: now });

// Last week's time is submitted (waiting for approval); this week's is in progress.
let t = 0;
const lastWeek = addDays(thisWeek, -7);
for (const [u, p, , , ] of crew) {
  if (u === 'usr_demo_super') continue;
  for (let i = 0; i < 5; i++) {
    const d = addDays(lastWeek, i);
    const pid = u === 'usr_demo_emp2' && i === 3 ? SCH : p;
    const end = i === 4 ? '14:00' : '15:30';
    const hours = Math.round(((zonedToUtc(d, end, TZ).getTime() - zonedToUtc(d, '07:00', TZ).getTime()) / 3600_000 - 0.5) * 100) / 100;
    insert('time_entries', {
      id: `tim_demo_${t++}`, user_id: u, project_id: pid, work_date: d, clock_in: iso(d, '07:00'), clock_out: iso(d, end), break_minutes: 30, hours,
      cost_code: u === 'usr_demo_emp2' ? '31-2316 Excavation' : '03-1100 Formwork', source: 'clock', status: 'submitted', submitted_at: iso(addDays(lastWeek, 4), '15:00'), created_at: now, updated_at: now,
    });
  }
  for (let d = thisWeek; d < today; d = addDays(d, 1)) {
    if (!isWeekday(d)) continue;
    insert('time_entries', {
      id: `tim_demo_${t++}`, user_id: u, project_id: p, work_date: d, clock_in: iso(d, '07:00'), clock_out: iso(d, '15:30'), break_minutes: 30, hours: 8,
      cost_code: u === 'usr_demo_emp2' ? '31-2316 Excavation' : '03-1100 Formwork', source: 'clock', status: 'draft', created_at: now, updated_at: now,
    });
  }
}

// ---------------------------------------------------------------- Daily reports (Riverside Medical, last 6 workdays)
const reportDays = pastWeekdays(6);
const summaries = [
  'Formed and poured column footings F-7 through F-10 (32 CY). Stripped forms on F-1 to F-6. Backfilled and compacted east foundation wall.',
  'Set anchor bolts for grid lines C and D. Survey crew verified bolt layout. Started underslab plumbing rough-in (by others).',
  'Vapor barrier and WWF placed in slab area 1. Pre-pour inspection by third-party inspector passed.',
  'Poured slab-on-grade area 1 (78 CY), troweled and cured. Excavated for elevator pit.',
  'Steel erector mobilized. Set columns A-1 through A-4 and B-1 through B-4. Bolted up first-tier beams on line A.',
  'Continued steel erection lines C and D. Pumped standing water from NE corner of the pad after overnight rain.',
];
reportDays.forEach((d, i) => {
  const id = `dly_demo_${i}`;
  const latest = i === reportDays.length - 1;
  const status = latest ? 'submitted' : 'approved';
  insert('daily_reports', {
    id, project_id: MED, report_date: d, status, is_demo: 1,
    weather: JSON.stringify({ conditions: i === 5 ? 'Rain overnight, clearing' : i % 2 ? 'Partly cloudy' : 'Sunny', high: 52 + i * 2, low: 34 + i, precipitation: i === 5 ? '0.4 in overnight' : 'None', wind: '5–10 mph NW', impact: i === 5 ? 'partial' : 'none' }),
    work_summary: summaries[i],
    delays: i === 5 ? 'Two-hour late start in NE corner while water was pumped out.' : null,
    visitors: i === 2 ? 'Third-party special inspector (fictional): slab pre-pour inspection.' : i === 4 ? 'Owner representative site walk, 10:00.' : null,
    safety_notes: i === 4 ? 'Toolbox talk: steel erection and controlled decking zones. Swing radius barricaded.' : 'No incidents.',
    deliveries: i === 4 ? 'Structural steel, 3 loads (Ironbridge Steel, Demo).' : i === 3 ? 'Ready-mix concrete, 78 CY in 9 trucks.' : null,
    created_by: 'usr_demo_foreman', submitted_by: 'usr_demo_foreman', submitted_at: iso(d, '16:00'),
    approved_by: status === 'approved' ? 'usr_demo_super' : null, approved_at: status === 'approved' ? iso(d, '17:30') : null,
    version: 3, created_at: iso(d, '15:45'), updated_at: iso(d, '17:30'),
  });
  const labor: [string | null, string | null, string, string, number, number][] = [
    ['usr_demo_super', null, 'Sam Kowalski', 'Superintendent', 1, 9],
    ['usr_demo_foreman', null, 'Chris Navarro', 'Carpentry foreman', 1, 8],
    ['usr_demo_emp', null, 'Drew Sullivan', 'Laborer', 1, 8],
    ['usr_demo_emp2', null, 'Avery Thompson', 'Operator', 1, 8],
    [null, 'sub_demo_concrete', 'Keystone Concrete Works (Demo)', 'Concrete', i < 4 ? 6 : 2, 8],
  ];
  if (i >= 4) labor.push([null, 'sub_demo_steel', 'Ironbridge Steel Erectors (Demo)', 'Structural steel', 5, 8]);
  labor.forEach(([u, s, name, trade, w, h], j) =>
    insert('daily_report_labor', { id: `drl_demo_${i}_${j}`, report_id: id, user_id: u, subcontractor_id: s, name, trade, workers: w, hours: h, sort_order: j }),
  );
  insert('daily_report_equipment', { id: `dre_demo_${i}_0`, report_id: id, equipment_id: eqId('ex1'), name: 'EX-014 Excavator 20 t (Demo)', hours: 6.5, sort_order: 0 });
  insert('daily_report_equipment', { id: `dre_demo_${i}_1`, report_id: id, equipment_id: eqId('sk1'), name: 'SK-03 Compact track loader (Demo)', hours: 4, sort_order: 1 });
  if (i >= 4) insert('daily_report_equipment', { id: `dre_demo_${i}_2`, report_id: id, equipment_id: null, name: '90-ton crane (Ironbridge Steel, Demo)', hours: 8, sort_order: 2 });
});

// ---------------------------------------------------------------- Safety
const walk = [
  ['Site access, gates and signage in place', 'pass'],
  ['Housekeeping: walkways clear, debris removed', 'fail', 'Form lumber and nails piled along the north walkway.'],
  ['PPE worn (hard hat, vest, eye protection, boots)', 'pass'],
  ['Fall protection at open edges and floor openings', 'pass'],
  ['Ladders in good condition and secured', 'fail', 'Step ladder with cracked side rail near elevator pit.'],
  ['Extension cords and GFCI protection', 'pass'],
  ['Fire extinguishers accessible and charged', 'pass'],
  ['First aid kit stocked', 'pass'],
  ['Excavations protected and barricaded', 'pass'],
  ['Material storage stable and secured', 'na'],
].map(([label, result, note]) => ({ label, result, note: note ?? null }));
insert('safety_inspections', { id: 'sin_demo_1', project_id: MED, template: 'site_walk', title: 'Daily site safety walk', inspected_on: reportDays[4], inspector_id: 'usr_demo_super', items: JSON.stringify(walk), passed: 7, failed: 2, created_at: iso(reportDays[4], '07:30') });
const excav = ['Competent person on site', 'Utilities located and marked', 'Protective system (slope, bench, shore or shield) adequate', 'Spoil kept at least 2 ft from edge', 'Means of egress within 25 ft of workers', 'No water accumulation', 'Atmosphere tested where required', 'Barricades around excavation'].map((label, j) => ({
  label, result: j === 6 ? 'na' : 'pass', note: null,
}));
insert('safety_inspections', { id: 'sin_demo_2', project_id: MED, template: 'excavation', title: 'Excavation and trenching — elevator pit', inspected_on: reportDays[3], inspector_id: 'usr_demo_foreman', items: JSON.stringify(excav), passed: 7, failed: 0, created_at: iso(reportDays[3], '08:00') });
insert('safety_inspections', { id: 'sin_demo_3', project_id: WH, template: 'site_walk', title: 'Daily site safety walk', inspected_on: reportDays[5], inspector_id: 'usr_demo_super', items: JSON.stringify(walk.map((w) => ({ ...w, result: w.result === 'fail' ? 'pass' : w.result, note: null }))), passed: 9, failed: 0, created_at: iso(reportDays[5], '07:15') });

insert('safety_actions', { id: 'sac_demo_1', project_id: MED, source_type: 'inspection', source_id: 'sin_demo_1', title: 'Clear form lumber from north walkway', details: walk[1].note, assignee_id: 'usr_demo_foreman', due_date: reportDays[4], status: 'verified', completed_by: 'usr_demo_foreman', completed_at: iso(reportDays[4], '11:00'), completion_note: 'Lumber stacked in laydown area, nails picked up.', verified_by: 'usr_demo_super', verified_at: iso(reportDays[4], '14:00'), created_by: 'usr_demo_super', created_at: iso(reportDays[4], '07:35'), updated_at: now });
insert('safety_actions', { id: 'sac_demo_2', project_id: MED, source_type: 'inspection', source_id: 'sin_demo_1', title: 'Remove damaged step ladder from service', details: walk[4].note, assignee_id: 'usr_demo_emp', due_date: reportDays[4], status: 'done', completed_by: 'usr_demo_emp', completed_at: iso(reportDays[4], '09:00'), completion_note: 'Ladder tagged and returned to the shop for disposal.', created_by: 'usr_demo_super', created_at: iso(reportDays[4], '07:35'), updated_at: now });

insert('safety_incidents', {
  id: 'sic_demo_1', number: 1, project_id: MED, kind: 'near_miss', severity: 'high', occurred_at: iso(reportDays[4], '13:20'), location: 'Grid A-2, steel erection zone',
  description: 'A bundle of bolts slid off a beam during erection and landed about 10 ft from a laborer who had walked into the controlled zone.',
  immediate_action: 'Work stopped. Zone re-barricaded and a spotter assigned at the entrance.', anonymous: 1, reported_by: 'usr_demo_emp', status: 'investigating',
  created_at: iso(reportDays[4], '13:45'), updated_at: now,
});
insert('safety_incidents', {
  id: 'sic_demo_2', number: 2, project_id: MED, kind: 'incident', severity: 'low', occurred_at: iso(reportDays[2], '10:05'), location: 'Slab area 1',
  description: 'Laborer cut the back of a hand on the edge of welded wire fabric while placing chairs.', immediate_action: 'First aid given on site. Cut-resistant gloves issued to the crew.',
  injured_name: 'Drew Sullivan (Demo)', injury_details: 'Small laceration, back of left hand.', treatment: 'first_aid', witnesses: 'Chris Navarro (Demo)', recordable: 0,
  reported_by: 'usr_demo_foreman', status: 'closed', root_cause: 'Gloves not worn while handling WWF; task not covered in the morning huddle.', closed_by: 'usr_demo_super', closed_at: iso(reportDays[3], '16:00'),
  created_at: iso(reportDays[2], '10:30'), updated_at: now,
});
insert('safety_incidents', {
  id: 'sic_demo_3', number: 3, project_id: WH, kind: 'hazard', severity: 'medium', occurred_at: iso(reportDays[5], '08:40'), location: 'Dock door 6',
  description: 'Dock leveler pit left uncovered without barricade after the installer left for the day.', immediate_action: 'Pit covered with plywood and coned off.',
  reported_by: 'usr_demo_super', status: 'open', created_at: iso(reportDays[5], '08:50'), updated_at: now,
});
insert('safety_actions', { id: 'sac_demo_3', project_id: MED, source_type: 'incident', source_id: 'sic_demo_1', title: 'Retrain crews on controlled decking zone access', assignee_id: 'usr_demo_foreman', due_date: addDays(today, -1), status: 'open', created_by: 'usr_demo_super', created_at: iso(reportDays[4], '15:00'), updated_at: now });
insert('safety_actions', { id: 'sac_demo_4', project_id: MED, source_type: 'incident', source_id: 'sic_demo_1', title: 'Steel erector to submit revised bolt-handling plan', assignee_id: 'usr_demo_super', due_date: addDays(today, 3), status: 'open', created_by: 'usr_demo_pm', created_at: iso(reportDays[4], '15:10'), updated_at: now });
insert('safety_actions', { id: 'sac_demo_5', project_id: WH, source_type: 'incident', source_id: 'sic_demo_3', title: 'Require installer to barricade open pits at end of day', assignee_id: 'usr_demo_super', due_date: addDays(today, 2), status: 'open', created_by: 'usr_demo_super', created_at: iso(reportDays[5], '09:00'), updated_at: now });

const attendees = JSON.stringify([
  { userId: 'usr_demo_foreman', name: 'Chris Navarro' },
  { userId: 'usr_demo_emp', name: 'Drew Sullivan' },
  { userId: 'usr_demo_emp2', name: 'Avery Thompson' },
  { name: 'Ironbridge Steel crew (5) (Demo)' },
]);
insert('toolbox_talks', { id: 'tbt_demo_1', project_id: MED, held_on: reportDays[4], topic: 'Steel erection: controlled decking zones and falling objects', presenter_id: 'usr_demo_super', attendees, notes: 'Reviewed CDZ boundaries, spotter duties and tool tethering.', created_by: 'usr_demo_super', created_at: iso(reportDays[4], '06:55') });
insert('toolbox_talks', { id: 'tbt_demo_2', project_id: MED, held_on: reportDays[1], topic: 'Hand protection when handling rebar and wire mesh', presenter_id: 'usr_demo_foreman', attendees: JSON.stringify(JSON.parse(attendees).slice(0, 3)), created_by: 'usr_demo_foreman', created_at: iso(reportDays[1], '06:55') });

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'fieldops.sql'), sql.join('\n') + '\n');
execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--file', join(OUT, 'fieldops.sql')], { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
console.log(`Field operations demo data loaded (${sql.length} statements).`);
