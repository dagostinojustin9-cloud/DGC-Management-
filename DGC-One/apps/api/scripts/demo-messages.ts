/**
 * FICTIONAL demo conversations for messaging. Ids contain "_demo_"; the script deletes
 * and recreates them so it can be run repeatedly.
 *
 *   npm run db:seed:messages:local
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), '.wrangler', 'demo');
const sql: string[] = [];
const q = (v: unknown): string => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const insert = (table: string, row: Record<string, unknown>) => {
  const cols = Object.keys(row);
  sql.push(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => q(row[c])).join(', ')});`);
};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

sql.push(
  "DELETE FROM message_attachments WHERE message_id LIKE 'msg_demo_%';",
  "DELETE FROM messages WHERE conversation_id LIKE 'cnv_demo_%';",
  "DELETE FROM conversation_members WHERE conversation_id LIKE 'cnv_demo_%';",
  "DELETE FROM notifications WHERE link LIKE '/messages/cnv_demo_%';",
  "DELETE FROM conversations WHERE id LIKE 'cnv_demo_%';",
  // Replace any auto-created default conversations for demo projects with the demo ones.
  "DELETE FROM conversations WHERE project_id LIKE 'prj_demo_%' AND is_default = 1 AND id NOT LIKE 'cnv_demo_%' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = conversations.id);",
);

type Conv = { id: string; kind: 'project' | 'direct' | 'group'; project?: string; title?: string; def?: boolean; members?: string[]; msgs: [string, number, string][] };
const convs: Conv[] = [
  {
    id: 'cnv_demo_med', kind: 'project', project: 'prj_demo_medical', title: 'General', def: true,
    msgs: [
      ['usr_demo_pm', 600, 'Morning all. Owner meeting moved to Thursday 10:00. Agenda: level 3 deck pour, curtain wall mockup, change order #7.'],
      ['usr_demo_super', 585, 'Copy. Steel crew finishes the level 3 deck today, so we can pour Friday if inspection clears Thursday.'],
      ['usr_demo_sub', 560, 'Keystone can do Friday 6:00 AM start. Need the pump location confirmed by Wednesday noon.'],
      ['usr_demo_super', 540, 'Pump goes at the north gate, same as level 2. I will mark it on the site logistics sheet.'],
      ['usr_demo_foreman', 120, 'Embeds on grid line C are 2" off from the drawings. Marked it up on S-201, can someone from the engineer side confirm before we close the deck?'],
      ['usr_demo_pm', 95, 'Sent an RFI to the structural engineer. Hold the deck pour on grid C bay until we hear back; rest of the deck can proceed.'],
      ['usr_demo_super', 30, 'Understood. Inspector is booked Thursday 8:00.'],
    ],
  },
  {
    id: 'cnv_demo_med_owner', kind: 'project', project: 'prj_demo_medical', title: 'Owner coordination',
    msgs: [
      ['usr_demo_pm', 2900, 'Collecting questions for the owner here before Thursday.'],
      ['usr_demo_exec', 2800, 'Make sure CO #7 pricing is final before it goes to them. I want to review it Wednesday.'],
      ['usr_demo_pm', 2700, 'Will have it to you Tuesday end of day.'],
    ],
  },
  {
    id: 'cnv_demo_wh', kind: 'project', project: 'prj_demo_warehouse', title: 'General', def: true,
    msgs: [
      ['usr_demo_pm2', 1500, 'Dock door 6 leveler installer is back Monday. Super, please make sure the pit stays barricaded until then.'],
      ['usr_demo_super', 1470, 'Barricaded and coned. Logged it as a hazard in Safety too.'],
      ['usr_demo_pm2', 300, 'Punch walk with the owner is set for the 28th. Let us target 90% of the list closed before that.'],
    ],
  },
  {
    id: 'cnv_demo_sch', kind: 'project', project: 'prj_demo_school', title: 'General', def: true,
    msgs: [['usr_demo_pm', 4000, 'Abatement report is in Documents. Demo of classrooms 101–104 can start after the clearance letter.']],
  },
  {
    id: 'cnv_demo_dm1', kind: 'direct', members: ['usr_demo_pm', 'usr_demo_super'],
    msgs: [
      ['usr_demo_pm', 200, 'Can you send me a couple of photos of the level 3 deck when steel wraps up? Owner asked for progress pictures.'],
      ['usr_demo_super', 45, 'Will do after lunch.'],
    ],
  },
  {
    id: 'cnv_demo_grp', kind: 'group', title: 'PM / Super weekly', members: ['usr_demo_pm', 'usr_demo_pm2', 'usr_demo_super', 'usr_demo_exec'],
    msgs: [
      ['usr_demo_exec', 3000, 'Weekly check-in Monday 7:00 at the office. Bring three-week lookaheads for each job.'],
      ['usr_demo_pm2', 2950, 'Northgate lookahead attached in the project Documents.'],
    ],
  },
];

for (const c of convs) {
  const last = c.msgs.length ? ago(Math.min(...c.msgs.map((m) => m[1]))) : null;
  insert('conversations', {
    id: c.id, kind: c.kind, project_id: c.project ?? null, title: c.kind === 'direct' ? null : c.title ?? null,
    direct_key: c.kind === 'direct' ? [...c.members!].sort().join('|') : null, is_default: c.def ? 1 : 0,
    created_by: c.msgs[0]?.[0] ?? null, created_at: ago(Math.max(...c.msgs.map((m) => m[1])) + 5), last_message_at: last,
  });
  for (const u of c.members ?? []) insert('conversation_members', { conversation_id: c.id, user_id: u, joined_at: ago(5000), last_read_at: u === c.msgs[0]?.[0] ? ago(Math.max(...c.msgs.map((m) => m[1]))) : null });
  // Project team members have read everything except the last two messages, so the demo looks lived-in.
  if (c.kind === 'project' && c.msgs.length > 2) {
    const readUpTo = ago(c.msgs[c.msgs.length - 2][1] + 1);
    sql.push(
      `INSERT OR REPLACE INTO conversation_members (conversation_id, user_id, joined_at, last_read_at) SELECT ${q(c.id)}, user_id, ${q(ago(5000))}, ${q(readUpTo)} FROM project_members WHERE project_id = ${q(c.project)};`,
    );
  }
  c.msgs.forEach(([u, min, body], i) => insert('messages', { id: `msg_demo_${c.id.slice(9)}_${i}`, conversation_id: c.id, user_id: u, body, created_at: ago(min) }));
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'messages.sql'), sql.join('\n') + '\n');
execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--local', '--file', join(OUT, 'messages.sql')], { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
console.log(`Messaging demo data loaded (${sql.length} statements).`);
