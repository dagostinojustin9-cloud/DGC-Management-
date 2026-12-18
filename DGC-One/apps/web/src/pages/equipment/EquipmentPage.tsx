import { EQUIPMENT_CATEGORIES, EQUIPMENT_STATUSES, PRE_USE_CHECKLIST } from '@dgc/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Gauge, LogIn, LogOut, Plus, Printer, QrCode, Search, Truck, Wrench } from 'lucide-react';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { get, patch, post } from '../../lib/api';
import { fmtDate, fmtDateTime, fmtMoney, todayStr } from '../../lib/format';
import { Badge, DemoBadge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Panel, errMsg, useToast } from '../../components/ui';
import { useProjectOptions } from '../workforce/common';

type Status = keyof typeof EQUIPMENT_STATUSES;
const STATUS_TONE: Record<string, 'ok' | 'info' | 'warn' | 'danger' | undefined> = { available: 'ok', in_use: 'info', maintenance: 'warn', out_of_service: 'danger', retired: undefined };
export const StatusBadge = ({ s }: { s: string }) => <Badge tone={STATUS_TONE[s]}>{EQUIPMENT_STATUSES[s as Status] ?? s}</Badge>;

interface Row {
  id: string;
  asset_tag: string;
  name: string;
  category: string;
  make: string | null;
  model: string | null;
  status: string;
  hours: number | null;
  odometer: number | null;
  project_name: string | null;
  assigned_name: string | null;
  maintenance_due: number;
  last_inspection: string | null;
  last_inspection_at: string | null;
  is_demo: number;
}

function List() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [adding, setAdding] = useState(false);
  const nav = useNavigate();
  const query = useQuery({
    queryKey: ['equipment', q, status, category],
    queryFn: () => get<{ items: Row[]; counts: Record<string, number>; canManage: boolean }>(`/api/equipment?${new URLSearchParams({ q, status, category })}`),
    placeholderData: (p) => p,
  });
  const d = query.data;
  return (
    <div className="page">
      <PageHeader
        title="Equipment & Vehicles"
        sub={d ? Object.entries(d.counts).filter(([k]) => k !== 'retired').map(([k, n]) => `${n} ${EQUIPMENT_STATUSES[k as Status]?.toLowerCase()}`).join(' · ') : undefined}
        actions={
          <>
            <Link className="btn" to="/equipment/reservations">Reservations</Link>
            {d?.canManage && (
              <button className="btn btn-primary" onClick={() => setAdding(true)}>
                <Plus size={15} /> Add equipment
              </button>
            )}
          </>
        }
      />
      <div className="toolbar">
        <div className="input-icon" style={{ maxWidth: 320, flex: 1 }}>
          <Search size={15} />
          <input className="input" placeholder="Search tag, name, make, serial or plate" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="input" style={{ width: 170 }} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All active</option>
          {Object.entries(EQUIPMENT_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className="input" style={{ width: 190 }} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          <option value="">All categories</option>
          {Object.entries(EQUIPMENT_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      {query.error && <ErrorBox error={query.error} />}
      {query.isLoading && <Loading />}
      {d && (
        <Panel flush>
          {!d.items.length ? (
            <Empty icon={<Truck size={22} />} title="No equipment matches" />
          ) : (
            <table className="table">
              <thead>
                <tr><th>Tag</th><th>Equipment</th><th>Status</th><th className="hide-sm">Location</th><th className="hide-sm">Meter</th><th className="hide-sm">Attention</th></tr>
              </thead>
              <tbody>
                {d.items.map((e) => (
                  <tr key={e.id} className="clickable" onClick={() => nav(`/equipment/${e.id}`)}>
                    <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{e.asset_tag}</td>
                    <td>
                      {e.name} <DemoBadge show={e.is_demo} />
                      <div className="small muted">{[e.make, e.model].filter(Boolean).join(' ') || EQUIPMENT_CATEGORIES[e.category as keyof typeof EQUIPMENT_CATEGORIES]}</div>
                    </td>
                    <td><StatusBadge s={e.status} />{e.assigned_name && <div className="small muted">{e.assigned_name}</div>}</td>
                    <td className="hide-sm">{e.project_name ?? <span className="muted">Yard</span>}</td>
                    <td className="hide-sm small">{e.hours != null ? `${e.hours.toLocaleString()} h` : e.odometer != null ? `${e.odometer.toLocaleString()} mi` : '—'}</td>
                    <td className="hide-sm">
                      {e.maintenance_due > 0 && <Badge tone="warn">Service due</Badge>} {e.last_inspection === 'issue' && <Badge tone="danger">Inspection issue</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
      {adding && <EquipmentForm onClose={() => setAdding(false)} onSaved={(id) => nav(`/equipment/${id}`)} />}
    </div>
  );
}

interface Detail {
  equipment: Row & {
    serial_number: string | null; plate: string | null; year: number | null; notes: string | null; project_id: string | null; assigned_to: string | null;
    service_interval_hours: number | null; registration_expires_on: string | null; insurance_expires_on: string | null;
  };
  events: { id: string; type: string; user_name: string | null; project_name: string | null; hours: number | null; odometer: number | null; condition: string | null; status: string | null; notes: string | null; checklist: { label: string; ok: boolean }[] | null; created_at: string }[];
  maintenance: { id: string; kind: string; title: string; due_on: string | null; due_hours: number | null; status: string; completed_on: string | null; completed_by_name: string | null; hours_at: number | null; cost_cents: number | null; vendor: string | null; due: number }[];
  reservations: { id: string; project_name: string; requested_by: string; requested_by_name: string; start_date: string; end_date: string; status: string; notes: string | null }[];
  canManage: boolean;
}

const EVENT_LABEL: Record<string, string> = { check_out: 'Checked out', check_in: 'Checked in', inspection: 'Pre-use inspection', meter: 'Meter reading', status: 'Status changed', move: 'Moved', note: 'Note' };

function EquipmentDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const [modal, setModal] = useState<null | 'out' | 'in' | 'inspect' | 'meter' | 'maint' | 'reserve' | 'edit' | 'qr'>(null);
  const [sp] = useSearchParams();
  const q = useQuery({ queryKey: ['equipment', id], queryFn: () => get<Detail>(`/api/equipment/${id}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ['equipment'] });
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  if (!q.data) return <Loading />;
  const { equipment: e, canManage } = q.data;
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      refresh();
    } catch (err) {
      toast(errMsg(err), true);
    }
  };
  return (
    <div className="page">
      <PageHeader
        crumbs={<Link to="/equipment">Equipment</Link>}
        title={<>{e.asset_tag} · {e.name} <DemoBadge show={e.is_demo} /></>}
        sub={<><StatusBadge s={e.status} /> {e.project_name ? `at ${e.project_name}` : 'in the yard'}{e.assigned_name ? ` · with ${e.assigned_name}` : ''}</>}
        actions={
          <>
            {e.status === 'available' && <button className="btn btn-primary" onClick={() => setModal('out')}><LogOut size={15} /> Check out</button>}
            {e.status === 'in_use' && <button className="btn btn-primary" onClick={() => setModal('in')}><LogIn size={15} /> Check in</button>}
            <button className="btn" onClick={() => setModal('inspect')}><ClipboardCheck size={15} /> Inspection</button>
            <button className="btn" onClick={() => setModal('meter')}><Gauge size={15} /> Meter</button>
            <button className="btn" onClick={() => setModal('qr')}><QrCode size={15} /> QR label</button>
            {canManage && <button className="btn" onClick={() => setModal('edit')}>Edit</button>}
          </>
        }
      />
      {sp.get('scan') && <div className="notice">Scanned from QR label. Record a pre-use inspection or check this unit out above.</div>}
      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <Panel title="Details">
          <dl className="dl">
            <dt>Category</dt><dd>{EQUIPMENT_CATEGORIES[e.category as keyof typeof EQUIPMENT_CATEGORIES]}</dd>
            <dt>Make / model</dt><dd>{[e.year, e.make, e.model].filter(Boolean).join(' ') || '—'}</dd>
            <dt>Serial / VIN</dt><dd>{e.serial_number ?? '—'}</dd>
            {e.plate && <><dt>Plate</dt><dd>{e.plate}</dd></>}
            <dt>Hour meter</dt><dd>{e.hours != null ? `${e.hours.toLocaleString()} h` : '—'}</dd>
            <dt>Odometer</dt><dd>{e.odometer != null ? `${e.odometer.toLocaleString()} mi` : '—'}</dd>
            <dt>Service interval</dt><dd>{e.service_interval_hours ? `${e.service_interval_hours} h` : '—'}</dd>
            {e.registration_expires_on && <><dt>Registration</dt><dd>{fmtDate(e.registration_expires_on)}</dd></>}
            {e.insurance_expires_on && <><dt>Insurance</dt><dd>{fmtDate(e.insurance_expires_on)}</dd></>}
            {e.notes && <><dt>Notes</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{e.notes}</dd></>}
          </dl>
          {canManage && (
            <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
              <span className="small muted">Set status:</span>
              {(Object.keys(EQUIPMENT_STATUSES) as Status[]).filter((s) => s !== e.status && s !== 'in_use').map((s) => (
                <button key={s} className="btn btn-sm" onClick={() => act(() => patch(`/api/equipment/${e.id}`, { status: s }), `Status set to ${EQUIPMENT_STATUSES[s]}`)}>{EQUIPMENT_STATUSES[s]}</button>
              ))}
            </div>
          )}
        </Panel>
        <Panel title="Maintenance" actions={canManage ? <button className="btn btn-sm" onClick={() => setModal('maint')}><Wrench size={14} /> Add</button> : undefined} flush>
          {!q.data.maintenance.length ? <Empty title="No maintenance records" /> : (
            <ul className="list">
              {q.data.maintenance.map((m) => (
                <li key={m.id}>
                  <div style={{ flex: 1 }}>
                    <div>{m.title} {m.status === 'scheduled' && (m.due ? <Badge tone="danger">Overdue</Badge> : <Badge tone="info">Scheduled</Badge>)} {m.status === 'cancelled' && <Badge>Cancelled</Badge>}</div>
                    <div className="small muted">
                      {m.status === 'done'
                        ? `Done ${fmtDate(m.completed_on)}${m.hours_at != null ? ` at ${m.hours_at} h` : ''}${m.completed_by_name ? ` by ${m.completed_by_name}` : ''}${m.cost_cents != null ? ` · ${fmtMoney(m.cost_cents)}` : ''}${m.vendor ? ` · ${m.vendor}` : ''}`
                        : `Due ${[m.due_on && fmtDate(m.due_on), m.due_hours != null && `${m.due_hours} h`].filter(Boolean).join(' or ')}`}
                    </div>
                  </div>
                  {canManage && m.status === 'scheduled' && (
                    <>
                      <button className="btn btn-sm" onClick={() => act(() => patch<{ scheduledNext: boolean }>(`/api/equipment/maintenance/${m.id}`, { status: 'done' }), 'Marked done')}>Done</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => act(() => patch(`/api/equipment/maintenance/${m.id}`, { status: 'cancelled' }), 'Cancelled')}>Cancel</button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Upcoming reservations" actions={<button className="btn btn-sm" onClick={() => setModal('reserve')}>Reserve</button>} flush>
          {!q.data.reservations.length ? <Empty title="No reservations" /> : (
            <ul className="list">
              {q.data.reservations.map((r) => (
                <li key={r.id}>
                  <div style={{ flex: 1 }}>
                    <div>{r.project_name} {r.status === 'requested' ? <Badge tone="warn">Requested</Badge> : <Badge tone="ok">Approved</Badge>}</div>
                    <div className="small muted">{fmtDate(r.start_date)} – {fmtDate(r.end_date)} · {r.requested_by_name}{r.notes ? ` · ${r.notes}` : ''}</div>
                  </div>
                  {canManage && r.status === 'requested' && (
                    <>
                      <button className="btn btn-sm" onClick={() => act(() => patch(`/api/equipment/reservations/${r.id}`, { status: 'approved' }), 'Approved')}>Approve</button>
                      <button className="btn btn-sm btn-ghost" onClick={() => act(() => patch(`/api/equipment/reservations/${r.id}`, { status: 'declined' }), 'Declined')}>Decline</button>
                    </>
                  )}
                  {!canManage && <button className="btn btn-sm btn-ghost" onClick={() => act(() => patch(`/api/equipment/reservations/${r.id}`, { status: 'cancelled' }), 'Cancelled')}>Cancel</button>}
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Usage log" flush>
          {!q.data.events.length ? <Empty title="No activity yet" /> : (
            <ul className="list">
              {q.data.events.map((ev) => (
                <li key={ev.id}>
                  <div style={{ flex: 1 }}>
                    <div>
                      {EVENT_LABEL[ev.type]}{ev.status ? `: ${EQUIPMENT_STATUSES[ev.status as Status] ?? ev.status}` : ''} {ev.condition === 'issue' && <Badge tone="danger">Issue</Badge>} {ev.condition === 'ok' && ev.type === 'inspection' && <Badge tone="ok">OK</Badge>}
                    </div>
                    <div className="small muted">
                      {fmtDateTime(ev.created_at)} · {ev.user_name ?? '—'}{ev.project_name ? ` · ${ev.project_name}` : ''}{ev.hours != null ? ` · ${ev.hours} h` : ''}{ev.odometer != null ? ` · ${ev.odometer} mi` : ''}
                    </div>
                    {ev.checklist?.some((c) => !c.ok) && <div className="small">Failed: {ev.checklist.filter((c) => !c.ok).map((c) => c.label).join('; ')}</div>}
                    {ev.notes && <div className="small">{ev.notes}</div>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {modal === 'out' && <CheckOutModal e={e} canManage={canManage} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'in' && <MeterModal title="Check in" e={e} url={`/api/equipment/${e.id}/check-in`} withCondition onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'meter' && <MeterModal title="Record meter reading" e={e} url={`/api/equipment/${e.id}/meter`} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'inspect' && <InspectionModal e={e} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'maint' && <MaintenanceModal id={e.id} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'reserve' && <ReserveModal id={e.id} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === 'edit' && <EquipmentForm initial={e} onClose={() => setModal(null)} onSaved={() => { setModal(null); refresh(); }} />}
      {modal === 'qr' && <QrModal e={e} onClose={() => setModal(null)} />}
    </div>
  );
}

function useSubmit(onDone: () => void, onClose: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try {
      await fn();
      toast(msg);
      onDone();
      onClose();
    } catch (err) {
      toast(errMsg(err), true);
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}
const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s));

function CheckOutModal({ e, canManage, onClose, onDone }: { e: Detail['equipment']; canManage: boolean; onClose: () => void; onDone: () => void }) {
  const projects = useProjectOptions();
  const people = useQuery({ queryKey: ['people'], queryFn: () => get<{ items: { id: string; name: string }[] }>('/api/employees?pageSize=500'), enabled: canManage });
  const [projectId, setProjectId] = useState(e.project_id ?? '');
  const [assigneeId, setAssignee] = useState('');
  const [hours, setHours] = useState(e.hours?.toString() ?? '');
  const [odo, setOdo] = useState(e.odometer?.toString() ?? '');
  const { busy, run } = useSubmit(onDone, onClose);
  return (
    <Modal title={`Check out ${e.asset_tag}`} onClose={onClose} footer={<button className="btn btn-primary" disabled={busy} onClick={() => run(() => post(`/api/equipment/${e.id}/check-out`, { projectId: projectId || null, assigneeId: assigneeId || undefined, hours: numOrNull(hours), odometer: numOrNull(odo) }), 'Checked out')}>Check out</button>}>
      <div className="form-grid">
        <Field label="Project" full>
          <select className="input" value={projectId} onChange={(ev) => setProjectId(ev.target.value)}>
            <option value="">Yard / shop</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        {canManage && (
          <Field label="Check out to" full>
            <select className="input" value={assigneeId} onChange={(ev) => setAssignee(ev.target.value)}>
              <option value="">Me</option>
              {people.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
        {e.hours != null && <Field label="Hour meter"><input className="input" type="number" value={hours} onChange={(ev) => setHours(ev.target.value)} /></Field>}
        {e.odometer != null && <Field label="Odometer"><input className="input" type="number" value={odo} onChange={(ev) => setOdo(ev.target.value)} /></Field>}
      </div>
    </Modal>
  );
}

function MeterModal({ title, e, url, withCondition, onClose, onDone }: { title: string; e: Detail['equipment']; url: string; withCondition?: boolean; onClose: () => void; onDone: () => void }) {
  const [hours, setHours] = useState(e.hours?.toString() ?? '');
  const [odo, setOdo] = useState(e.odometer?.toString() ?? '');
  const [condition, setCondition] = useState<'ok' | 'issue'>('ok');
  const [notes, setNotes] = useState('');
  const [yard, setYard] = useState(false);
  const { busy, run } = useSubmit(onDone, onClose);
  const showHours = e.hours != null || e.odometer == null;
  return (
    <Modal title={`${title} — ${e.asset_tag}`} onClose={onClose} footer={<button className="btn btn-primary" disabled={busy} onClick={() => run(() => post(url, { hours: showHours ? numOrNull(hours) : undefined, odometer: e.odometer != null ? numOrNull(odo) : undefined, notes: notes || null, ...(withCondition ? { condition, returnToYard: yard } : {}) }), 'Saved')}>Save</button>}>
      <div className="form-grid">
        {showHours && <Field label="Hour meter"><input className="input" type="number" value={hours} onChange={(ev) => setHours(ev.target.value)} /></Field>}
        {e.odometer != null && <Field label="Odometer"><input className="input" type="number" value={odo} onChange={(ev) => setOdo(ev.target.value)} /></Field>}
        {withCondition && (
          <Field label="Condition" full>
            <select className="input" value={condition} onChange={(ev) => setCondition(ev.target.value as 'ok' | 'issue')}>
              <option value="ok">Good — no problems</option>
              <option value="issue">Problem to report</option>
            </select>
          </Field>
        )}
        <Field label={condition === 'issue' ? 'Describe the problem' : 'Notes'} full><textarea className="input" rows={3} value={notes} onChange={(ev) => setNotes(ev.target.value)} /></Field>
        {withCondition && <label className="check full"><input type="checkbox" checked={yard} onChange={(ev) => setYard(ev.target.checked)} /> Returned to the yard</label>}
      </div>
    </Modal>
  );
}

function InspectionModal({ e, onClose, onDone }: { e: Detail['equipment']; onClose: () => void; onDone: () => void }) {
  const labels = PRE_USE_CHECKLIST[e.category === 'vehicle' || e.category === 'trailer' ? 'vehicle' : 'default'];
  const [items, setItems] = useState(labels.map((label) => ({ label, ok: true })));
  const [hours, setHours] = useState(e.hours?.toString() ?? '');
  const [notes, setNotes] = useState('');
  const [tagOut, setTagOut] = useState(false);
  const { busy, run } = useSubmit(onDone, onClose);
  const failed = items.some((i) => !i.ok);
  return (
    <Modal title={`Pre-use inspection — ${e.asset_tag}`} onClose={onClose} footer={<button className="btn btn-primary" disabled={busy} onClick={() => run(() => post(`/api/equipment/${e.id}/inspection`, { checklist: items, hours: e.hours != null ? numOrNull(hours) : undefined, notes: notes || null, tagOut }), failed ? 'Inspection recorded; equipment managers notified' : 'Inspection recorded')}>Submit inspection</button>}>
      <table className="table compact">
        <tbody>
          {items.map((it, i) => (
            <tr key={it.label}>
              <td>{it.label}</td>
              <td style={{ whiteSpace: 'nowrap' }}>
                <label className="check"><input type="radio" checked={it.ok} onChange={() => setItems(items.map((x, j) => (j === i ? { ...x, ok: true } : x)))} /> OK</label>{' '}
                <label className="check"><input type="radio" checked={!it.ok} onChange={() => setItems(items.map((x, j) => (j === i ? { ...x, ok: false } : x)))} /> Fail</label>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="form-grid" style={{ marginTop: 12 }}>
        {e.hours != null && <Field label="Hour meter"><input className="input" type="number" value={hours} onChange={(ev) => setHours(ev.target.value)} /></Field>}
        <Field label={failed ? 'Describe the failed items (required)' : 'Notes'} full><textarea className="input" rows={3} value={notes} onChange={(ev) => setNotes(ev.target.value)} /></Field>
        {failed && <label className="check full"><input type="checkbox" checked={tagOut} onChange={(ev) => setTagOut(ev.target.checked)} /> Tag out of service (unsafe to operate)</label>}
      </div>
    </Modal>
  );
}

function MaintenanceModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ kind: 'service', title: '', dueOn: '', dueHours: '', done: false, completedOn: todayStr(), cost: '', vendor: '', notes: '' });
  const { busy, run } = useSubmit(onDone, onClose);
  const save = () =>
    post(`/api/equipment/${id}/maintenance`, {
      kind: f.kind, title: f.title, dueOn: f.done ? null : f.dueOn || null, dueHours: f.done ? null : numOrNull(f.dueHours), completedOn: f.done ? f.completedOn : null,
      costCents: f.cost ? Math.round(Number(f.cost) * 100) : null, vendor: f.vendor || null, notes: f.notes || null,
    });
  return (
    <Modal title="Maintenance" onClose={onClose} footer={<button className="btn btn-primary" disabled={busy || !f.title} onClick={() => run(save, 'Saved')}>Save</button>}>
      <div className="form-grid">
        <Field label="Type"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="service">Service</option><option value="repair">Repair</option><option value="inspection">Inspection</option></select></Field>
        <Field label="Title"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. 500-hour service" /></Field>
        <label className="check full"><input type="checkbox" checked={f.done} onChange={(e) => setF({ ...f, done: e.target.checked })} /> Already done (record past work)</label>
        {f.done ? (
          <>
            <Field label="Completed on"><input className="input" type="date" value={f.completedOn} onChange={(e) => setF({ ...f, completedOn: e.target.value })} /></Field>
            <Field label="Cost ($)"><input className="input" type="number" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} /></Field>
          </>
        ) : (
          <>
            <Field label="Due date"><input className="input" type="date" value={f.dueOn} onChange={(e) => setF({ ...f, dueOn: e.target.value })} /></Field>
            <Field label="Or due at hours"><input className="input" type="number" value={f.dueHours} onChange={(e) => setF({ ...f, dueHours: e.target.value })} /></Field>
          </>
        )}
        <Field label="Vendor" full><input className="input" value={f.vendor} onChange={(e) => setF({ ...f, vendor: e.target.value })} /></Field>
        <Field label="Notes" full><textarea className="input" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function ReserveModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const projects = useProjectOptions();
  const [f, setF] = useState({ projectId: '', startDate: todayStr(), endDate: todayStr(), notes: '' });
  const { busy, run } = useSubmit(onDone, onClose);
  return (
    <Modal title="Reserve equipment" onClose={onClose} footer={<button className="btn btn-primary" disabled={busy || !f.projectId} onClick={() => run(() => post(`/api/equipment/${id}/reservations`, { ...f, notes: f.notes || null }), 'Reservation saved')}>Reserve</button>}>
      <div className="form-grid">
        <Field label="Project" full><select className="input" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">Choose…</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="From"><input className="input" type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
        <Field label="To"><input className="input" type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
        <Field label="Notes" full><input className="input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      <p className="small muted">Requests from people who are not equipment managers wait for approval.</p>
    </Modal>
  );
}

function EquipmentForm({ initial, onClose, onSaved }: { initial?: Detail['equipment']; onClose: () => void; onSaved: (id: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    assetTag: initial?.asset_tag ?? '', name: initial?.name ?? '', category: initial?.category ?? 'heavy', make: initial?.make ?? '', model: initial?.model ?? '',
    year: initial?.year?.toString() ?? '', serialNumber: initial?.serial_number ?? '', plate: initial?.plate ?? '', hours: initial?.hours?.toString() ?? '',
    odometer: initial?.odometer?.toString() ?? '', serviceIntervalHours: initial?.service_interval_hours?.toString() ?? '',
    registrationExpiresOn: initial?.registration_expires_on ?? '', insuranceExpiresOn: initial?.insurance_expires_on ?? '', notes: initial?.notes ?? '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    const payload = {
      ...f, make: f.make || null, model: f.model || null, year: numOrNull(f.year), serialNumber: f.serialNumber || null, plate: f.plate || null, hours: numOrNull(f.hours),
      odometer: numOrNull(f.odometer), serviceIntervalHours: numOrNull(f.serviceIntervalHours), registrationExpiresOn: f.registrationExpiresOn || null,
      insuranceExpiresOn: f.insuranceExpiresOn || null, notes: f.notes || null,
    };
    try {
      if (initial) {
        await patch(`/api/equipment/${initial.id}`, payload);
        onSaved(initial.id);
      } else {
        const r = await post<{ id: string }>('/api/equipment', payload);
        onSaved(r.id);
      }
      toast('Saved');
    } catch (err) {
      toast(errMsg(err), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal wide title={initial ? `Edit ${initial.asset_tag}` : 'Add equipment'} onClose={onClose} footer={<button className="btn btn-primary" disabled={busy || !f.assetTag || !f.name} onClick={save}>Save</button>}>
      <div className="form-grid">
        <Field label="Asset tag"><input className="input" value={f.assetTag} onChange={set('assetTag')} placeholder="EX-015" /></Field>
        <Field label="Name"><input className="input" value={f.name} onChange={set('name')} /></Field>
        <Field label="Category"><select className="input" value={f.category} onChange={set('category')}>{Object.entries(EQUIPMENT_CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Year"><input className="input" type="number" value={f.year} onChange={set('year')} /></Field>
        <Field label="Make"><input className="input" value={f.make} onChange={set('make')} /></Field>
        <Field label="Model"><input className="input" value={f.model} onChange={set('model')} /></Field>
        <Field label="Serial / VIN"><input className="input" value={f.serialNumber} onChange={set('serialNumber')} /></Field>
        <Field label="Plate"><input className="input" value={f.plate} onChange={set('plate')} /></Field>
        <Field label="Hour meter"><input className="input" type="number" value={f.hours} onChange={set('hours')} /></Field>
        <Field label="Odometer"><input className="input" type="number" value={f.odometer} onChange={set('odometer')} /></Field>
        <Field label="Service interval (hours)"><input className="input" type="number" value={f.serviceIntervalHours} onChange={set('serviceIntervalHours')} /></Field>
        <Field label="Registration expires"><input className="input" type="date" value={f.registrationExpiresOn} onChange={set('registrationExpiresOn')} /></Field>
        <Field label="Insurance expires"><input className="input" type="date" value={f.insuranceExpiresOn} onChange={set('insuranceExpiresOn')} /></Field>
        <Field label="Notes" full><textarea className="input" rows={2} value={f.notes} onChange={set('notes')} /></Field>
      </div>
    </Modal>
  );
}

function QrModal({ e, onClose }: { e: Detail['equipment']; onClose: () => void }) {
  const [svg, setSvg] = useState('');
  const url = `${window.location.origin}/equipment/${e.id}?scan=1`;
  useEffect(() => {
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then(setSvg);
  }, [url]);
  const print = () => {
    const w = window.open('', '_blank', 'width=420,height=520');
    if (!w) return;
    const doc = w.document;
    doc.title = `${e.asset_tag} label`;
    const style = doc.createElement('style');
    style.textContent = 'body{font-family:Arial,sans-serif;text-align:center;margin:24px}svg{width:220px;height:220px}h1{font-size:28px;margin:8px 0 0}p{margin:4px 0;font-size:13px}';
    doc.head.appendChild(style);
    const box = doc.createElement('div');
    box.innerHTML = svg; // generated by the qrcode library from our own URL
    const h = doc.createElement('h1');
    h.textContent = e.asset_tag;
    const p = doc.createElement('p');
    p.textContent = e.name;
    const p2 = doc.createElement('p');
    p2.textContent = "D'Agostino General Contractors — scan to inspect or check out";
    doc.body.append(box, h, p, p2);
    w.focus();
    w.print();
  };
  return (
    <Modal title={`QR label — ${e.asset_tag}`} onClose={onClose} footer={<button className="btn btn-primary" onClick={print} disabled={!svg}><Printer size={15} /> Print label</button>}>
      <div style={{ textAlign: 'center' }}>
        <div style={{ width: 220, margin: '0 auto', background: '#fff', padding: 8 }} dangerouslySetInnerHTML={{ __html: svg }} />
        <div style={{ fontWeight: 700, fontSize: 20, marginTop: 8 }}>{e.asset_tag}</div>
        <p className="small muted">The code opens this page in DGC One. Scanning it requires signing in, so the label reveals nothing on its own.</p>
      </div>
    </Modal>
  );
}

function Reservations() {
  const q = useQuery({ queryKey: ['equipment', 'reservations'], queryFn: () => get<{ items: { id: string; equipment_id: string; asset_tag: string; equipment_name: string; project_name: string; requested_by_name: string; start_date: string; end_date: string; status: string }[] }>('/api/equipment/reservations') });
  const nav = useNavigate();
  return (
    <div className="page">
      <PageHeader crumbs={<Link to="/equipment">Equipment</Link>} title="Reservations" sub="Upcoming and requested equipment reservations" />
      {q.error && <ErrorBox error={q.error} />}
      {q.data && (
        <Panel flush>
          {!q.data.items.length ? <Empty title="No upcoming reservations" /> : (
            <table className="table">
              <thead><tr><th>Equipment</th><th>Project</th><th>Dates</th><th>Requested by</th><th>Status</th></tr></thead>
              <tbody>
                {q.data.items.map((r) => (
                  <tr key={r.id} className="clickable" onClick={() => nav(`/equipment/${r.equipment_id}`)}>
                    <td><b>{r.asset_tag}</b> {r.equipment_name}</td><td>{r.project_name}</td><td>{fmtDate(r.start_date)} – {fmtDate(r.end_date)}</td><td>{r.requested_by_name}</td>
                    <td>{r.status === 'requested' ? <Badge tone="warn">Requested</Badge> : <Badge tone="ok">Approved</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
    </div>
  );
}

export default function EquipmentPage() {
  return (
    <Routes>
      <Route index element={<List />} />
      <Route path="reservations" element={<Reservations />} />
      <Route path=":id" element={<EquipmentDetail />} />
    </Routes>
  );
}
