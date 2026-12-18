/**
 * Generates SQL that seeds roles and FICTIONAL DEMONSTRATION DATA.
 *
 *   npx tsx scripts/seed.ts > .wrangler/seed.sql
 *   npx wrangler d1 execute DB --local --file .wrangler/seed.sql
 *
 * Every demo record has is_demo = 1 and the UI labels it "Demo". None of these
 * people, projects or companies are real. Run `scripts/seed.ts --roles-only`
 * against production to create just the role catalogue.
 *
 * Demo accounts all use the password printed at the end of the output (as a SQL comment).
 */
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { DEFAULT_ROLES } from '../../../packages/shared/src/permissions';

const rolesOnly = process.argv.includes('--roles-only');
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'DemoPass!2026';

const out: string[] = [];
const q = (v: unknown): string => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  return `'${String(v).replace(/'/g, "''")}'`;
};
const insert = (table: string, row: Record<string, unknown>) => {
  const cols = Object.keys(row);
  out.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => q(row[c])).join(', ')});`);
};

function hash(pw: string) {
  const salt = randomBytes(16);
  const h = pbkdf2Sync(pw, salt, 100_000, 32, 'sha256');
  return `pbkdf2$100000$${salt.toString('base64')}$${h.toString('base64')}`;
}

// ---------------------------------------------------------------- Roles
const roleId = (key: string) => `role_${key}`;
for (const r of DEFAULT_ROLES) {
  out.push(
    `INSERT INTO roles (id, key, name, description, is_system) VALUES (${q(roleId(r.key))}, ${q(r.key)}, ${q(r.name)}, ${q(r.description)}, 1) ON CONFLICT(key) DO NOTHING;`,
  );
  for (const p of r.permissions) {
    out.push(`INSERT OR IGNORE INTO role_permissions (role_id, permission) VALUES (${q(roleId(r.key))}, ${q(p)});`);
  }
}

if (!rolesOnly) {
  const pwHash = hash(DEMO_PASSWORD);
  const today = new Date();
  const d = (offsetDays: number) => new Date(today.getTime() + offsetDays * 86400_000).toISOString().slice(0, 10);

  // ---------------------------------------------------------------- Subcontractors (fictional)
  const subs = [
    { id: 'sub_demo_concrete', company_name: 'Keystone Concrete Works (Demo)', trade: 'Concrete', contact_name: 'Dana Whitfield', phone: '555-0141', email: 'office@keystone-concrete.example' },
    { id: 'sub_demo_electric', company_name: 'Bright Line Electric (Demo)', trade: 'Electrical', contact_name: 'Marcus Lee', phone: '555-0177', email: 'dispatch@brightline.example' },
    { id: 'sub_demo_steel', company_name: 'Ironbridge Steel Erectors (Demo)', trade: 'Structural Steel', contact_name: 'Priya Natarajan', phone: '555-0109', email: 'pm@ironbridge.example' },
    { id: 'sub_demo_site', company_name: 'Granite State Sitework (Demo)', trade: 'Excavation & Utilities', contact_name: 'Tom Alvarez', phone: '555-0123', email: 'bids@gssitework.example' },
  ];
  for (const s of subs) insert('subcontractors', { ...s, is_demo: 1 });

  // ---------------------------------------------------------------- Users (fictional)
  const users: { id: string; name: string; email: string; role: string; title: string; department: string; sub?: string }[] = [
    { id: 'usr_demo_owner', name: 'Alex Morgan', email: 'owner@demo.dgc.local', role: 'owner', title: 'President', department: 'Executive' },
    { id: 'usr_demo_exec', name: 'Jordan Ellis', email: 'exec@demo.dgc.local', role: 'executive', title: 'Vice President of Operations', department: 'Executive' },
    { id: 'usr_demo_admin', name: 'Casey Romano', email: 'admin@demo.dgc.local', role: 'administrator', title: 'Office Administrator', department: 'Administration' },
    { id: 'usr_demo_pm', name: 'Riley Bennett', email: 'pm@demo.dgc.local', role: 'project_manager', title: 'Senior Project Manager', department: 'Operations' },
    { id: 'usr_demo_pm2', name: 'Morgan Diaz', email: 'pm2@demo.dgc.local', role: 'project_manager', title: 'Project Manager', department: 'Operations' },
    { id: 'usr_demo_super', name: 'Sam Kowalski', email: 'super@demo.dgc.local', role: 'superintendent', title: 'Superintendent', department: 'Field Operations' },
    { id: 'usr_demo_foreman', name: 'Chris Navarro', email: 'foreman@demo.dgc.local', role: 'foreman', title: 'Carpentry Foreman', department: 'Field Operations' },
    { id: 'usr_demo_est', name: 'Taylor Brooks', email: 'estimator@demo.dgc.local', role: 'estimator', title: 'Chief Estimator', department: 'Preconstruction' },
    { id: 'usr_demo_acct', name: 'Jamie Patel', email: 'accounting@demo.dgc.local', role: 'accounting', title: 'Controller', department: 'Accounting' },
    { id: 'usr_demo_emp', name: 'Drew Sullivan', email: 'employee@demo.dgc.local', role: 'employee', title: 'Laborer', department: 'Field Operations' },
    { id: 'usr_demo_emp2', name: 'Avery Thompson', email: 'employee2@demo.dgc.local', role: 'employee', title: 'Equipment Operator', department: 'Field Operations' },
    { id: 'usr_demo_drone', name: 'Quinn Harper', email: 'drone@demo.dgc.local', role: 'drone_operator', title: 'Drone Operator / Surveyor', department: 'Field Operations' },
    { id: 'usr_demo_it', name: 'Reese Walker', email: 'it@demo.dgc.local', role: 'it_admin', title: 'IT Administrator', department: 'IT' },
    { id: 'usr_demo_sub', name: 'Dana Whitfield', email: 'sub@demo.dgc.local', role: 'subcontractor', title: 'Project Manager, Keystone Concrete (Demo)', department: 'Subcontractor', sub: 'sub_demo_concrete' },
  ];
  users.forEach((u, i) =>
    insert('users', {
      id: u.id,
      email: u.email,
      name: u.name,
      title: u.title,
      department: u.department,
      phone: `555-01${String(50 + i).padStart(2, '0')}`,
      role_id: roleId(u.role),
      status: 'active',
      password_hash: pwHash,
      subcontractor_id: u.sub ?? null,
      employee_number: u.sub ? null : `DEMO-${String(100 + i)}`,
      hire_date: u.sub ? null : d(-365 * (1 + (i % 7))),
      emergency_contact_name: u.sub ? null : 'Demo Contact',
      emergency_contact_phone: u.sub ? null : '555-0100',
      emergency_contact_relation: u.sub ? null : 'Spouse',
      is_demo: 1,
    }),
  );

  // ---------------------------------------------------------------- Projects (fictional)
  const projects = [
    {
      id: 'prj_demo_medical', number: 'DEMO-2601', name: 'Riverside Medical Office Building (Demo)', status: 'active',
      address: '100 Example Parkway', city: 'Springfield', state: 'MA', zip: '01103', latitude: 42.1015, longitude: -72.5898,
      client_name: 'Riverside Health Partners (Fictional)', pm: 'usr_demo_pm', super: 'usr_demo_super', start: -120, end: 180, budget: 1_250_000_000, progress: 38,
      description: 'Two-story 24,000 SF medical office building with surface parking. Fictional demonstration project.',
    },
    {
      id: 'prj_demo_warehouse', number: 'DEMO-2602', name: 'Northgate Distribution Warehouse (Demo)', status: 'active',
      address: '55 Sample Industrial Drive', city: 'Westfield', state: 'MA', zip: '01085', latitude: 42.1251, longitude: -72.7495,
      client_name: 'Northgate Logistics (Fictional)', pm: 'usr_demo_pm2', super: 'usr_demo_super', start: -200, end: 40, budget: 860_000_000, progress: 61,
      description: '80,000 SF pre-engineered metal building warehouse with 12 loading docks. Fictional demonstration project.',
    },
    {
      id: 'prj_demo_school', number: 'DEMO-2603', name: 'Maple Street Elementary Renovation (Demo)', status: 'active',
      address: '12 Maple Street', city: 'Chicopee', state: 'MA', zip: '01013', latitude: 42.1487, longitude: -72.6079,
      client_name: 'Town of Example (Fictional)', pm: 'usr_demo_pm', super: 'usr_demo_super', start: -60, end: 240, budget: 540_000_000, progress: 22,
      description: 'Interior renovation and roof replacement of an occupied elementary school. Fictional demonstration project.',
    },
    {
      id: 'prj_demo_retail', number: 'DEMO-2604', name: 'Elm Plaza Retail Fit-Out (Demo)', status: 'planning',
      address: '300 Placeholder Avenue', city: 'Holyoke', state: 'MA', zip: '01040', latitude: 42.2043, longitude: -72.6162,
      client_name: 'Elm Plaza LLC (Fictional)', pm: 'usr_demo_pm2', super: null, start: 30, end: 150, budget: 120_000_000, progress: 0,
      description: 'Tenant fit-out of a 6,500 SF retail space. Fictional demonstration project.',
    },
    {
      id: 'prj_demo_bridge', number: 'DEMO-2505', name: 'Mill River Pedestrian Bridge (Demo)', status: 'completed',
      address: 'Mill River Greenway', city: 'Northampton', state: 'MA', zip: '01060', latitude: 42.3251, longitude: -72.6412,
      client_name: 'City of Example (Fictional)', pm: 'usr_demo_pm', super: 'usr_demo_super', start: -420, end: -30, budget: 310_000_000, progress: 100,
      description: 'Prefabricated steel truss pedestrian bridge with concrete abutments. Fictional demonstration project.',
    },
  ];
  for (const p of projects) {
    insert('projects', {
      id: p.id, number: p.number, name: p.name, description: p.description, address: p.address, city: p.city, state: p.state, zip: p.zip,
      latitude: p.latitude, longitude: p.longitude, client_name: p.client_name, project_manager_id: p.pm, superintendent_id: p.super,
      start_date: d(p.start), estimated_completion_date: d(p.end), actual_completion_date: p.status === 'completed' ? d(p.end) : null,
      budget_cents: p.budget, status: p.status, progress_percent: p.progress, is_demo: 1, created_by: 'usr_demo_owner',
    });
    const members: [string, string][] = [[p.pm, 'project_manager']];
    if (p.super) members.push([p.super, 'superintendent']);
    members.push(['usr_demo_foreman', 'foreman'], ['usr_demo_emp', 'member'], ['usr_demo_emp2', 'member'], ['usr_demo_drone', 'member']);
    for (const [u, r] of members) insert('project_members', { project_id: p.id, user_id: u, project_role: r });
  }
  insert('project_members', { project_id: 'prj_demo_medical', user_id: 'usr_demo_sub', project_role: 'subcontractor' });
  insert('project_subcontractors', { project_id: 'prj_demo_medical', subcontractor_id: 'sub_demo_concrete', scope: 'Foundations, slab on grade, site concrete', start_date: d(-100), end_date: d(30) });
  insert('project_subcontractors', { project_id: 'prj_demo_medical', subcontractor_id: 'sub_demo_steel', scope: 'Structural steel and metal deck', start_date: d(-20), end_date: d(45) });
  insert('project_subcontractors', { project_id: 'prj_demo_medical', subcontractor_id: 'sub_demo_electric', scope: 'Electrical and low voltage', start_date: d(20), end_date: d(170) });
  {
    const now = new Date().toISOString();
    const contact = (id: string, name: string, company: string, role: string, email: string | null, phone: string | null, mobile: string | null, notes: string) =>
      insert('project_contacts', { id, project_id: 'prj_demo_medical', name, company, role, email, phone, mobile, notes, is_demo: 1, created_at: now, updated_at: now });
    contact('pct_demo_1', 'Morgan Reyes (Demo)', 'Riverside Health Partners (Demo)', 'owner', 'morgan.reyes@example.com', '(413) 555-0142', '(413) 555-0198', "Owner's representative. Prefers a call before 10 AM.");
    contact('pct_demo_2', 'Taylor Brooks (Demo)', 'Brooks Lane Architects (Demo)', 'architect', 'tbrooks@example.com', '(413) 555-0110', null, 'Send RFIs by email, copy the PM.');
    contact('pct_demo_3', 'Jordan Ellis (Demo)', 'City Building Department (Demo)', 'inspector', null, '(413) 555-0177', null, 'Schedule inspections 48 hours ahead.');
  }
  insert('project_subcontractors', { project_id: 'prj_demo_warehouse', subcontractor_id: 'sub_demo_site', scope: 'Earthwork, utilities, paving', start_date: d(-200), end_date: d(30) });
  insert('project_subcontractors', { project_id: 'prj_demo_warehouse', subcontractor_id: 'sub_demo_concrete', scope: 'Slab and dock pits', start_date: d(-150), end_date: d(-60) });

  // ---------------------------------------------------------------- Schedules (tasks) & milestones
  const sched: Record<string, [string, number, number, number, string][]> = {
    // name, startOffset, endOffset, percent, assignee
    prj_demo_medical: [
      ['Mobilization & site layout', -120, -110, 100, 'usr_demo_super'],
      ['Clearing, grubbing & erosion control', -110, -95, 100, 'usr_demo_foreman'],
      ['Mass excavation', -95, -75, 100, 'usr_demo_emp2'],
      ['Footings & foundation walls', -75, -45, 100, 'usr_demo_foreman'],
      ['Underground utilities', -60, -30, 90, 'usr_demo_emp2'],
      ['Slab on grade', -35, -15, 80, 'usr_demo_foreman'],
      ['Structural steel erection', -15, 20, 30, 'usr_demo_super'],
      ['Metal deck & 2nd floor slab', 15, 40, 0, 'usr_demo_foreman'],
      ['Roofing', 40, 60, 0, 'usr_demo_super'],
      ['Exterior envelope', 45, 100, 0, 'usr_demo_foreman'],
      ['MEP rough-in', 60, 120, 0, 'usr_demo_super'],
      ['Interior finishes', 110, 165, 0, 'usr_demo_foreman'],
      ['Sitework & paving', 130, 170, 0, 'usr_demo_emp2'],
      ['Punch list & closeout', 165, 180, 0, 'usr_demo_pm'],
    ],
    prj_demo_warehouse: [
      ['Site work & grading', -200, -160, 100, 'usr_demo_emp2'],
      ['Foundations', -160, -130, 100, 'usr_demo_foreman'],
      ['Slab on grade & dock pits', -130, -100, 100, 'usr_demo_foreman'],
      ['PEMB erection', -100, -60, 100, 'usr_demo_super'],
      ['Roof & wall panels', -60, -30, 85, 'usr_demo_super'],
      ['Dock equipment & overhead doors', -30, 0, 40, 'usr_demo_foreman'],
      ['Fire protection', -40, 10, 50, 'usr_demo_super'],
      ['Electrical & lighting', -40, 20, 45, 'usr_demo_super'],
      ['Paving & striping', 5, 30, 0, 'usr_demo_emp2'],
      ['Closeout & certificate of occupancy', 30, 40, 0, 'usr_demo_pm2'],
    ],
    prj_demo_school: [
      ['Abatement (summer)', -60, -35, 100, 'usr_demo_super'],
      ['Selective demolition', -40, -10, 90, 'usr_demo_foreman'],
      ['Roof replacement', -20, 30, 25, 'usr_demo_super'],
      ['MEP upgrades', 0, 120, 0, 'usr_demo_super'],
      ['Classroom finishes — Phase A', 60, 150, 0, 'usr_demo_foreman'],
      ['Classroom finishes — Phase B', 150, 230, 0, 'usr_demo_foreman'],
      ['Closeout', 230, 240, 0, 'usr_demo_pm'],
    ],
    prj_demo_retail: [
      ['Permitting', 0, 30, 0, 'usr_demo_pm2'],
      ['Demolition', 30, 45, 0, 'usr_demo_foreman'],
      ['Framing & MEP rough', 45, 90, 0, 'usr_demo_foreman'],
      ['Finishes', 90, 140, 0, 'usr_demo_foreman'],
    ],
  };
  for (const [pid, tasks] of Object.entries(sched)) {
    tasks.forEach(([name, s, e, pct, who], i) => {
      const status = pct >= 100 ? 'done' : pct > 0 ? 'in_progress' : 'not_started';
      insert('tasks', {
        id: `tsk_demo_${pid.slice(9)}_${i}`, project_id: pid, name, assignee_id: who, start_date: d(s), end_date: d(e),
        actual_start: pct > 0 ? d(s + (i % 3)) : null, actual_end: pct >= 100 ? d(e + (i % 4)) : null,
        percent_complete: pct, status, sort_order: (i + 1) * 10, created_by: 'usr_demo_pm',
        depends_on: i > 0 ? JSON.stringify([`tsk_demo_${pid.slice(9)}_${i - 1}`]) : '[]',
      });
    });
  }
  const ms: [string, string, number, boolean][] = [
    ['prj_demo_medical', 'Foundation inspection passed', -40, true],
    ['prj_demo_medical', 'Building dried-in', 65, false],
    ['prj_demo_medical', 'Substantial completion', 170, false],
    ['prj_demo_warehouse', 'Building enclosed', -25, true],
    ['prj_demo_warehouse', 'Fire marshal final inspection', 25, false],
    ['prj_demo_warehouse', 'Certificate of occupancy', 38, false],
    ['prj_demo_school', 'Roof watertight before winter', 14, false],
    ['prj_demo_school', 'Phase A classrooms turned over', 150, false],
    ['prj_demo_retail', 'Building permit issued', 25, false],
  ];
  ms.forEach(([pid, name, off, done], i) =>
    insert('milestones', { id: `mst_demo_${i}`, project_id: pid, name, due_date: d(off), completed_at: done ? new Date(today.getTime() + off * 86400_000).toISOString() : null }),
  );

  // ---------------------------------------------------------------- Initial activity
  const act: [string, string, string, number][] = [
    ['usr_demo_pm', 'prj_demo_medical', 'Riley Bennett updated task "Structural steel erection"', 1],
    ['usr_demo_super', 'prj_demo_warehouse', 'Sam Kowalski updated task "Roof & wall panels"', 2],
    ['usr_demo_pm', 'prj_demo_school', 'Riley Bennett added milestone "Roof watertight before winter"', 5],
    ['usr_demo_owner', 'prj_demo_retail', 'Alex Morgan created project Elm Plaza Retail Fit-Out (Demo)', 9],
  ];
  act.forEach(([actor, pid, summary, hrs], i) =>
    insert('audit_log', {
      id: `aud_demo_${i}`, actor_id: actor, action: 'demo.seed', entity_type: 'project', entity_id: pid, project_id: pid, summary,
      created_at: new Date(today.getTime() - hrs * 3600_000).toISOString(),
    }),
  );

  out.push(`-- Demo accounts use the password: ${DEMO_PASSWORD}`);
}

process.stdout.write(out.join('\n') + '\n');
