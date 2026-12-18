import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { get, put } from '../../lib/api';
import { Field, Loading, Panel, errMsg, useToast } from '../../components/ui';
import { useRoles } from './Users';

type S = Record<string, unknown>;

export function SettingsPage() {
  const q = useQuery({ queryKey: ['settings'], queryFn: () => get<{ settings: S }>('/api/admin/settings') });
  const roles = useRoles();
  const [s, setS] = useState<S | null>(null);
  const toast = useToast();
  const qc = useQueryClient();
  useEffect(() => { if (q.data) setS(q.data.settings); }, [q.data]);
  if (!s || !roles.data) return <Loading />;
  const str = (k: string) => (s[k] as string) ?? '';
  const mfaRoles = (s['security.mfa_required_roles'] as string[]) ?? [];
  async function save(keys: string[]) {
    try {
      await put('/api/admin/settings', Object.fromEntries(keys.map((k) => [k, s![k]])));
      qc.invalidateQueries({ queryKey: ['settings'] });
      toast('Settings saved');
    } catch (e) {
      toast(errMsg(e), true);
    }
  }
  return (
    <div className="stack" style={{ maxWidth: 900 }}>
      <Panel title="Company" footer={<button className="btn btn-primary" onClick={() => save(['company.name', 'company.short_name', 'company.address', 'company.phone', 'company.timezone'])}>Save</button>}>
        <div className="form-grid">
          <Field label="Legal company name" full><input className="input" value={str('company.name')} onChange={(e) => setS({ ...s, 'company.name': e.target.value })} /></Field>
          <Field label="Short name"><input className="input" value={str('company.short_name')} onChange={(e) => setS({ ...s, 'company.short_name': e.target.value })} /></Field>
          <Field label="Main phone"><input className="input" value={str('company.phone')} onChange={(e) => setS({ ...s, 'company.phone': e.target.value })} /></Field>
          <Field label="Time zone" hint="Used for work dates on timesheets, schedules and daily reports.">
            <select className="input" value={str('company.timezone') || 'America/New_York'} onChange={(e) => setS({ ...s, 'company.timezone': e.target.value })}>
              {['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'].map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </Field>
          <Field label="Office address" full hint="Printed on exported PDF reports"><input className="input" value={str('company.address')} onChange={(e) => setS({ ...s, 'company.address': e.target.value })} /></Field>
        </div>
      </Panel>
      <Panel title="Branding" footer={<button className="btn btn-primary" onClick={() => save(['branding.primary_color'])}>Save</button>}>
        <div className="row" style={{ gap: 16, alignItems: 'flex-start' }}>
          <Field label="Primary brand colour" hint="Used on exported reports. The application theme uses the DGC maroon palette.">
            <div className="row">
              <input type="color" value={str('branding.primary_color')} onChange={(e) => setS({ ...s, 'branding.primary_color': e.target.value })} aria-label="Brand colour" />
              <code>{str('branding.primary_color')}</code>
            </div>
          </Field>
          <div className="small muted" style={{ maxWidth: 360 }}>
            Logo files are served from <code>apps/web/public/brand/</code>. Replace <code>logo-light.svg</code>, <code>logo-dark.svg</code> and <code>icon.svg</code> with the official D’Agostino artwork and redeploy (see docs/BRANDING.md).
          </div>
        </div>
      </Panel>
      <Panel title="Security" footer={<button className="btn btn-primary" onClick={() => save(['security.mfa_required_roles'])}>Save</button>}>
        <p className="small muted">Require two-step verification for these roles. People in these roles must enrol before they can use DGC One.</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 6 }}>
          {roles.data.items.map((r) => (
            <label key={r.id} className="checkbox">
              <input
                type="checkbox"
                checked={mfaRoles.includes(r.key)}
                onChange={(e) => setS({ ...s, 'security.mfa_required_roles': e.target.checked ? [...mfaRoles, r.key] : mfaRoles.filter((x) => x !== r.key) })}
              />
              {r.name}
            </label>
          ))}
        </div>
      </Panel>
      <Panel title="AI features" footer={<button className="btn btn-primary" onClick={() => save(['ai.enabled', 'ai.allow_external_provider'])}>Save</button>}>
        <p className="small muted">
          AI summaries are off by default. Confidential company information is never sent to an external AI service unless both options below are enabled by an authorized administrator.
        </p>
        <label className="checkbox"><input type="checkbox" checked={!!s['ai.enabled']} onChange={(e) => setS({ ...s, 'ai.enabled': e.target.checked })} /> Enable AI-assisted summaries</label>
        <br />
        <label className="checkbox"><input type="checkbox" checked={!!s['ai.allow_external_provider']} onChange={(e) => setS({ ...s, 'ai.allow_external_provider': e.target.checked })} /> Company authorizes sending project data to the configured external AI provider</label>
      </Panel>
    </div>
  );
}
