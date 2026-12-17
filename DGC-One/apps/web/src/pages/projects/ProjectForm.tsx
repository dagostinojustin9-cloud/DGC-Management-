import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { get } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Field, Modal, errMsg } from '../../components/ui';

export interface Person {
  id: string;
  name: string;
  title: string | null;
  role_key: string;
}

export function usePeople(projectId?: string) {
  return useQuery({
    queryKey: ['people', projectId ?? 'all'],
    queryFn: () => get<{ items: Person[] }>(`/api/directory/people${projectId ? `?projectId=${projectId}` : ''}`),
    staleTime: 5 * 60_000,
  });
}

export interface ProjectFormValues {
  number?: string | null;
  name: string;
  description?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  clientName?: string | null;
  projectManagerId?: string | null;
  superintendentId?: string | null;
  startDate?: string | null;
  estimatedCompletionDate?: string | null;
  budgetCents?: number | null;
  status?: string;
  progressPercent?: number;
}

export function ProjectFormModal({
  initial,
  title,
  onClose,
  onSubmit,
}: {
  initial: ProjectFormValues;
  title: string;
  onClose: () => void;
  onSubmit: (v: ProjectFormValues) => Promise<void>;
}) {
  const [v, setV] = useState<ProjectFormValues>(initial);
  const [budget, setBudget] = useState(initial.budgetCents != null ? String(initial.budgetCents / 100) : '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const people = usePeople();
  const { can } = useAuth();
  const set = (k: keyof ProjectFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setV({ ...v, [k]: e.target.value === '' ? null : e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const out: ProjectFormValues = { ...v };
      if (can('projects.view_budget')) {
        const n = budget.trim() === '' ? null : Math.round(parseFloat(budget.replace(/[$,]/g, '')) * 100);
        if (n !== null && !Number.isFinite(n)) throw new Error('Budget must be a number.');
        out.budgetCents = n;
      } else delete out.budgetCents;
      for (const k of ['latitude', 'longitude'] as const) {
        const raw = out[k] as unknown;
        out[k] = raw === null || raw === undefined || raw === '' ? null : Number(raw);
        if (out[k] !== null && !Number.isFinite(out[k])) throw new Error(`${k} must be a number.`);
      }
      if (out.progressPercent !== undefined) out.progressPercent = Number(out.progressPercent);
      await onSubmit(out);
    } catch (e2) {
      setErr(errMsg(e2));
    } finally {
      setBusy(false);
    }
  }

  const managers = people.data?.items.filter((p) => !['subcontractor'].includes(p.role_key)) ?? [];

  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" form="project-form" disabled={busy}>
            Save project
          </button>
        </>
      }
    >
      <form id="project-form" onSubmit={submit} className="form-grid">
        {err && <div className="alert alert-danger full">{err}</div>}
        <Field label="Project name" full>
          <input className="input" required maxLength={200} value={v.name ?? ''} onChange={set('name')} />
        </Field>
        <Field label="Job number">
          <input className="input" maxLength={40} value={v.number ?? ''} onChange={set('number')} />
        </Field>
        <Field label="Client">
          <input className="input" maxLength={200} value={v.clientName ?? ''} onChange={set('clientName')} />
        </Field>
        <Field label="Street address" full>
          <input className="input" maxLength={300} value={v.address ?? ''} onChange={set('address')} />
        </Field>
        <Field label="City">
          <input className="input" value={v.city ?? ''} onChange={set('city')} />
        </Field>
        <div className="row" style={{ gap: 12 }}>
          <Field label="State">
            <input className="input" value={v.state ?? ''} onChange={set('state')} maxLength={40} />
          </Field>
          <Field label="ZIP">
            <input className="input" value={v.zip ?? ''} onChange={set('zip')} maxLength={20} />
          </Field>
        </div>
        <Field label="Latitude" hint="Used for job-site weather and maps">
          <input className="input" inputMode="decimal" value={v.latitude ?? ''} onChange={set('latitude')} />
        </Field>
        <Field label="Longitude">
          <input className="input" inputMode="decimal" value={v.longitude ?? ''} onChange={set('longitude')} />
        </Field>
        <Field label="Project manager">
          <select className="input" value={v.projectManagerId ?? ''} onChange={set('projectManagerId')}>
            <option value="">— None —</option>
            {managers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.title ? ` — ${p.title}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Superintendent">
          <select className="input" value={v.superintendentId ?? ''} onChange={set('superintendentId')}>
            <option value="">— None —</option>
            {managers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.title ? ` — ${p.title}` : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Start date">
          <input className="input" type="date" value={v.startDate ?? ''} onChange={set('startDate')} />
        </Field>
        <Field label="Estimated completion">
          <input className="input" type="date" value={v.estimatedCompletionDate ?? ''} onChange={set('estimatedCompletionDate')} />
        </Field>
        <Field label="Status">
          <select className="input" value={v.status ?? 'planning'} onChange={set('status')}>
            <option value="planning">Planning</option>
            <option value="active">Active</option>
            <option value="on_hold">On hold</option>
            <option value="completed">Completed</option>
          </select>
        </Field>
        <Field label="Reported progress (%)" hint="Actual percent complete">
          <input
            className="input"
            type="number"
            min={0}
            max={100}
            step={1}
            value={v.progressPercent ?? 0}
            onChange={(e) => setV({ ...v, progressPercent: Number(e.target.value) })}
          />
        </Field>
        {can('projects.view_budget') && (
          <Field label="Budget (USD)">
            <input className="input" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="0" />
          </Field>
        )}
        <Field label="Description" full>
          <textarea className="input" maxLength={5000} value={v.description ?? ''} onChange={set('description')} />
        </Field>
      </form>
    </Modal>
  );
}
