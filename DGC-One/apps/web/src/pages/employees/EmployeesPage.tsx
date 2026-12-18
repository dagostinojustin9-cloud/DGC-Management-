import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Award, Camera, Download, GraduationCap, Lock, Phone, Search, Trash2, Users } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { del, get, patch, post } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { fmtDate, todayStr } from '../../lib/format';
import { fileUrl, uploadFile } from '../../lib/upload';
import { Avatar, Badge, DemoBadge, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Panel, errMsg, useToast } from '../../components/ui';
import { DropZone, UploadList, useUploads } from '../../components/Upload';
import { ExpiryBadge } from '../documents/DocumentLibrary';
import { ContactActions } from '../../components/Contact';

interface EmpRow {
  id: string;
  name: string;
  email: string;
  title: string | null;
  department: string | null;
  phone: string | null;
  mobile: string | null;
  photo_url: string | null;
  role_name: string;
  active_projects: number;
  next_cert_expiry: string | null;
  expired_certs: number;
  is_demo: number;
}

function Directory() {
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const nav = useNavigate();
  const query = useQuery({
    queryKey: ['employees', q, dept],
    queryFn: () => get<{ items: EmpRow[]; departments: string[]; total: number }>(`/api/employees?${new URLSearchParams({ q, department: dept })}`),
    placeholderData: (p) => p,
  });
  return (
    <div className="page">
      <PageHeader title="Employees" sub={query.data ? `${query.data.total} active employees` : undefined} />
      <div className="toolbar">
        <div className="input-icon" style={{ maxWidth: 340, flex: 1 }}>
          <Search size={15} />
          <input className="input" placeholder="Search name, title, email or phone" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <select className="input" style={{ width: 200 }} value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department">
          <option value="">All departments</option>
          {query.data?.departments.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </div>
      {query.error && <ErrorBox error={query.error} />}
      {query.isLoading && <Loading />}
      {query.data && (
        <Panel flush>
          {!query.data.items.length ? (
            <Empty icon={<Users size={22} />} title="No employees match" />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="hide-sm">Department</th>
                  <th>Phone</th>
                  <th className="hide-sm">Active projects</th>
                  <th className="hide-sm">Certifications</th>
                </tr>
              </thead>
              <tbody>
                {query.data.items.map((e) => (
                  <tr key={e.id} className="clickable" onClick={() => nav(`/employees/${e.id}`)}>
                    <td>
                      <div className="row">
                        <Avatar name={e.name} url={e.photo_url} size={32} />
                        <div>
                          <div style={{ fontWeight: 500 }}>
                            {e.name} <DemoBadge show={e.is_demo} />
                          </div>
                          <div className="small muted">{e.title ?? e.role_name}</div>
                        </div>
                      </div>
                    </td>
                    <td className="hide-sm">{e.department ?? '—'}</td>
                    <td className="small">
                      <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                        <span className="hide-sm nowrap">{e.mobile ?? e.phone}</span>
                        <ContactActions name={e.name} phone={e.phone} mobile={e.mobile} email={e.email} />
                      </div>
                    </td>
                    <td className="hide-sm">{e.active_projects}</td>
                    <td className="hide-sm">
                      {e.expired_certs > 0 ? <Badge tone="danger">{e.expired_certs} expired</Badge> : <ExpiryBadge date={e.next_cert_expiry} />}
                      {!e.expired_certs && !e.next_cert_expiry && <span className="muted small">—</span>}
                    </td>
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

interface Profile {
  employee: {
    id: string;
    name: string;
    email: string;
    title: string | null;
    department: string | null;
    phone: string | null;
    mobile: string | null;
    photo_url: string | null;
    employee_number: string | null;
    hire_date: string | null;
    status: string;
    is_demo: number;
    role_name: string;
    emergency_contact_name?: string | null;
    emergency_contact_phone?: string | null;
    emergency_contact_relation?: string | null;
  };
  projects: { id: string; name: string; number: string | null; status: string; project_role: string }[];
  certifications: { id: string; name: string; issuer: string | null; number: string | null; issued_on: string | null; expires_on: string | null; file_id: string | null }[];
  training: { id: string; course: string; provider: string | null; completed_on: string; hours: number | null; notes: string | null; file_id: string | null }[];
  permissions: { edit: boolean; editSelf: boolean; viewSensitive: boolean; manageRecords: boolean };
}

function EditProfileModal({ p, onClose }: { p: Profile; onClose: () => void }) {
  const e = p.employee;
  const manager = p.permissions.edit;
  const [v, setV] = useState({
    title: e.title ?? '',
    department: e.department ?? '',
    employeeNumber: e.employee_number ?? '',
    hireDate: e.hire_date ?? '',
    phone: e.phone ?? '',
    mobile: e.mobile ?? '',
    emergencyContactName: e.emergency_contact_name ?? '',
    emergencyContactPhone: e.emergency_contact_phone ?? '',
    emergencyContactRelation: e.emergency_contact_relation ?? '',
  });
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const set = (k: keyof typeof v) => (ev: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: ev.target.value });
  return (
    <Modal
      title="Edit profile"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={async () => {
              const payload: Record<string, string | null> = {
                phone: v.phone || null,
                mobile: v.mobile || null,
              };
              if (p.permissions.viewSensitive) {
                payload.emergencyContactName = v.emergencyContactName || null;
                payload.emergencyContactPhone = v.emergencyContactPhone || null;
                payload.emergencyContactRelation = v.emergencyContactRelation || null;
              }
              if (manager) {
                payload.title = v.title || null;
                payload.department = v.department || null;
                payload.employeeNumber = v.employeeNumber || null;
                payload.hireDate = v.hireDate || null;
              }
              try {
                await patch(`/api/employees/${e.id}`, payload);
                qc.invalidateQueries({ queryKey: ['employee', e.id] });
                qc.invalidateQueries({ queryKey: ['employees'] });
                onClose();
              } catch (x) {
                setErr(errMsg(x));
              }
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div className="form-grid">
        {err && <div className="alert alert-danger full">{err}</div>}
        {manager && (
          <>
            <Field label="Job title">
              <input className="input" value={v.title} onChange={set('title')} />
            </Field>
            <Field label="Department">
              <input className="input" value={v.department} onChange={set('department')} />
            </Field>
            <Field label="Employee number">
              <input className="input" value={v.employeeNumber} onChange={set('employeeNumber')} />
            </Field>
            <Field label="Hire date">
              <input className="input" type="date" value={v.hireDate} onChange={set('hireDate')} />
            </Field>
          </>
        )}
        <Field label="Office phone">
          <input className="input" value={v.phone} onChange={set('phone')} />
        </Field>
        <Field label="Mobile">
          <input className="input" value={v.mobile} onChange={set('mobile')} />
        </Field>
        {p.permissions.viewSensitive && (
          <>
            <div className="full small muted row">
              <Lock size={13} /> Emergency contact — visible only to the employee and authorized HR staff.
            </div>
            <Field label="Emergency contact name">
              <input className="input" value={v.emergencyContactName} onChange={set('emergencyContactName')} />
            </Field>
            <Field label="Relationship">
              <input className="input" value={v.emergencyContactRelation} onChange={set('emergencyContactRelation')} />
            </Field>
            <Field label="Emergency contact phone">
              <input className="input" value={v.emergencyContactPhone} onChange={set('emergencyContactPhone')} />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}

function RecordModal({ kind, employeeId, onClose }: { kind: 'certification' | 'training'; employeeId: string; onClose: () => void }) {
  const [v, setV] = useState({ name: '', issuer: '', number: '', issuedOn: '', expiresOn: '', completedOn: todayStr(), hours: '', notes: '' });
  const [file, setFile] = useState<File | null>(null);
  const up = useUploads({ purpose: 'certification' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const set = (k: keyof typeof v) => (ev: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: ev.target.value });
  return (
    <Modal
      title={kind === 'certification' ? 'Add certification' : 'Record training'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !v.name || (kind === 'training' && !v.completedOn)}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              let fileId: string | null = null;
              if (file) {
                const f = await up.start(file);
                if (!f) return setBusy(false);
                fileId = f.id;
              }
              try {
                if (kind === 'certification')
                  await post(`/api/employees/${employeeId}/certifications`, {
                    name: v.name,
                    issuer: v.issuer || null,
                    number: v.number || null,
                    issuedOn: v.issuedOn || null,
                    expiresOn: v.expiresOn || null,
                    fileId,
                  });
                else
                  await post(`/api/employees/${employeeId}/training`, {
                    course: v.name,
                    provider: v.issuer || null,
                    completedOn: v.completedOn,
                    hours: v.hours ? Number(v.hours) : null,
                    notes: v.notes || null,
                    fileId,
                  });
                qc.invalidateQueries({ queryKey: ['employee', employeeId] });
                qc.invalidateQueries({ queryKey: ['employees'] });
                onClose();
              } catch (x) {
                setErr(errMsg(x));
              }
              setBusy(false);
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div className="form-grid">
        {err && <div className="alert alert-danger full">{err}</div>}
        <Field label={kind === 'certification' ? 'Certification' : 'Course'} full>
          <input className="input" value={v.name} onChange={set('name')} placeholder={kind === 'certification' ? 'e.g. OSHA 30-Hour Construction' : 'e.g. Fall protection refresher'} autoFocus />
        </Field>
        <Field label={kind === 'certification' ? 'Issuing organization' : 'Provider'}>
          <input className="input" value={v.issuer} onChange={set('issuer')} />
        </Field>
        {kind === 'certification' ? (
          <>
            <Field label="Certificate number">
              <input className="input" value={v.number} onChange={set('number')} />
            </Field>
            <Field label="Issued">
              <input className="input" type="date" value={v.issuedOn} onChange={set('issuedOn')} />
            </Field>
            <Field label="Expires" hint="Reminders are sent 30 and 7 days before.">
              <input className="input" type="date" value={v.expiresOn} onChange={set('expiresOn')} />
            </Field>
          </>
        ) : (
          <>
            <Field label="Completed">
              <input className="input" type="date" value={v.completedOn} onChange={set('completedOn')} />
            </Field>
            <Field label="Hours">
              <input className="input" type="number" min={0} step={0.5} value={v.hours} onChange={set('hours')} />
            </Field>
            <Field label="Notes" full>
              <textarea className="input" value={v.notes} onChange={set('notes')} />
            </Field>
          </>
        )}
        <div className="full">
          <div className="label">Certificate scan (optional, private)</div>
          {file ? (
            <div className="row">
              {file.name}{' '}
              <button className="btn btn-sm btn-ghost" onClick={() => setFile(null)}>
                Remove
              </button>
            </div>
          ) : (
            <DropZone compact accept=".pdf,.jpg,.jpeg,.png" onFiles={(f) => setFile(f[0])} />
          )}
          <UploadList items={up.items} />
        </div>
      </div>
    </Modal>
  );
}

function PhotoButton({ employeeId }: { employeeId: string }) {
  const input = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const toast = useToast();
  return (
    <>
      <button className="btn btn-sm" onClick={() => input.current?.click()}>
        <Camera size={14} /> Change photo
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept=".jpg,.jpeg,.png,.webp"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            const small = await downscale(f, 512);
            const up = await uploadFile(small, { purpose: 'avatar' });
            await patch(`/api/employees/${employeeId}`, { photoFileId: up.id });
            qc.invalidateQueries({ queryKey: ['employee', employeeId] });
            qc.invalidateQueries({ queryKey: ['employees'] });
            qc.invalidateQueries({ queryKey: ['me'] });
            toast('Photo updated');
          } catch (x) {
            toast(errMsg(x), true);
          }
        }}
      />
    </>
  );
}

/** Resize a photo in the browser so profile pictures stay small. */
async function downscale(file: File, max: number): Promise<File> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not process the image.'))), 'image/jpeg', 0.88));
  return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
}

function ProfilePage() {
  const { id } = useParams<{ id: string }>();
  const me = useUser();
  const q = useQuery({ queryKey: ['employee', id], queryFn: () => get<Profile>(`/api/employees/${id}`) });
  const [editing, setEditing] = useState(false);
  const [record, setRecord] = useState<'certification' | 'training' | null>(null);
  const qc = useQueryClient();
  if (q.isLoading) return <Loading />;
  if (q.error) return <div className="page"><ErrorBox error={q.error} /></div>;
  const p = q.data!;
  const e = p.employee;
  const canAddCert = p.permissions.manageRecords || p.permissions.editSelf;
  const canTraining = p.permissions.manageRecords || me.permissions.includes('safety.manage');
  const refresh = () => qc.invalidateQueries({ queryKey: ['employee', id] });

  return (
    <div className="page">
      <PageHeader
        crumbs={<Link to="/employees">Employees</Link>}
        title={
          <span className="row">
            <Avatar name={e.name} url={e.photo_url} size={44} /> {e.name} <DemoBadge show={e.is_demo} />
          </span>
        }
        sub={`${e.title ?? e.role_name}${e.department ? ` · ${e.department}` : ''}`}
        actions={
          <>
            {(p.permissions.editSelf || p.permissions.edit) && <PhotoButton employeeId={e.id} />}
            {(p.permissions.edit || p.permissions.editSelf) && (
              <button className="btn" onClick={() => setEditing(true)}>
                Edit profile
              </button>
            )}
          </>
        }
      />
      <div className="grid grid-2">
        <Panel title="Contact">
          <dl className="dl">
            <dt>Email</dt>
            <dd>
              <a href={`mailto:${e.email}`}>{e.email}</a>
            </dd>
            <dt>Office phone</dt>
            <dd>{e.phone ? <a href={`tel:${e.phone}`}>{e.phone}</a> : '—'}</dd>
            <dt>Mobile</dt>
            <dd>{e.mobile ? <a href={`tel:${e.mobile}`}>{e.mobile}</a> : '—'}</dd>
            <dt>Role</dt>
            <dd>{e.role_name}</dd>
            <dt>Employee number</dt>
            <dd>{e.employee_number ?? '—'}</dd>
            <dt>Hire date</dt>
            <dd>{fmtDate(e.hire_date)}</dd>
          </dl>
        </Panel>
        {p.permissions.viewSensitive ? (
          <Panel
            title={
              <span className="row">
                <Lock size={14} /> Emergency contact
              </span>
            }
          >
            {e.emergency_contact_name ? (
              <dl className="dl">
                <dt>Name</dt>
                <dd>{e.emergency_contact_name}</dd>
                <dt>Relationship</dt>
                <dd>{e.emergency_contact_relation ?? '—'}</dd>
                <dt>Phone</dt>
                <dd>{e.emergency_contact_phone ? <a href={`tel:${e.emergency_contact_phone}`}>{e.emergency_contact_phone}</a> : '—'}</dd>
              </dl>
            ) : (
              <Empty icon={<Phone size={20} />} title="No emergency contact on file" />
            )}
            <p className="small muted" style={{ marginBottom: 0 }}>
              Restricted. Views by anyone other than the employee are recorded in the audit log.
            </p>
          </Panel>
        ) : (
          <Panel title="Assigned projects" flush>
            <ProjectList p={p} />
          </Panel>
        )}
        {p.permissions.viewSensitive && (
          <Panel title="Assigned projects" flush>
            <ProjectList p={p} />
          </Panel>
        )}
        <Panel
          title="Certifications"
          flush
          actions={
            canAddCert && (
              <button className="btn btn-sm" onClick={() => setRecord('certification')}>
                <Award size={14} /> Add
              </button>
            )
          }
        >
          {!p.certifications.length ? (
            <Empty title="No certifications recorded" />
          ) : (
            <ul className="list">
              {p.certifications.map((c) => (
                <li key={c.id}>
                  <Award size={16} style={{ marginTop: 2, flex: 'none' }} />
                  <div style={{ flex: 1 }}>
                    <div>
                      {c.name} <ExpiryBadge date={c.expires_on} />
                    </div>
                    <div className="small muted">
                      {[c.issuer, c.number && `No. ${c.number}`, c.expires_on ? `Expires ${fmtDate(c.expires_on)}` : 'No expiration'].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  {c.file_id && (
                    <a className="btn btn-sm btn-ghost btn-icon" href={fileUrl(c.file_id, true)} aria-label="Download certificate">
                      <Download size={14} />
                    </a>
                  )}
                  {p.permissions.manageRecords && (
                    <button
                      className="btn btn-sm btn-ghost btn-icon"
                      aria-label="Delete certification"
                      onClick={async () => {
                        if (confirm(`Delete "${c.name}"?`)) {
                          await del(`/api/employees/${e.id}/certifications/${c.id}`);
                          refresh();
                        }
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel
          title="Training"
          flush
          actions={
            canTraining && (
              <button className="btn btn-sm" onClick={() => setRecord('training')}>
                <GraduationCap size={14} /> Record
              </button>
            )
          }
        >
          {!p.training.length ? (
            <Empty title="No training recorded" />
          ) : (
            <ul className="list">
              {p.training.map((t) => (
                <li key={t.id}>
                  <GraduationCap size={16} style={{ marginTop: 2, flex: 'none' }} />
                  <div style={{ flex: 1 }}>
                    <div>{t.course}</div>
                    <div className="small muted">{[fmtDate(t.completed_on), t.provider, t.hours != null && `${t.hours} h`].filter(Boolean).join(' · ')}</div>
                    {t.notes && <div className="small">{t.notes}</div>}
                  </div>
                  {t.file_id && (
                    <a className="btn btn-sm btn-ghost btn-icon" href={fileUrl(t.file_id, true)} aria-label="Download record">
                      <Download size={14} />
                    </a>
                  )}
                  {canTraining && (
                    <button
                      className="btn btn-sm btn-ghost btn-icon"
                      aria-label="Delete training record"
                      onClick={async () => {
                        if (confirm(`Delete "${t.course}"?`)) {
                          await del(`/api/employees/${e.id}/training/${t.id}`);
                          refresh();
                        }
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {editing && <EditProfileModal p={p} onClose={() => setEditing(false)} />}
      {record && <RecordModal kind={record} employeeId={e.id} onClose={() => setRecord(null)} />}
    </div>
  );
}

function ProjectList({ p }: { p: Profile }) {
  if (!p.projects.length) return <Empty title="Not assigned to any projects" />;
  return (
    <ul className="list">
      {p.projects.map((x) => (
        <li key={x.id}>
          <div style={{ flex: 1 }}>
            <Link to={`/projects/${x.id}`}>{x.name}</Link>
            <div className="small muted">
              {x.number} · {x.project_role.replace('_', ' ')}
            </div>
          </div>
          <Badge tone={x.status === 'active' ? 'ok' : undefined}>{x.status.replace('_', ' ')}</Badge>
        </li>
      ))}
    </ul>
  );
}

export default function EmployeesPage() {
  return (
    <Routes>
      <Route index element={<Directory />} />
      <Route path=":id" element={<ProfilePage />} />
    </Routes>
  );
}
