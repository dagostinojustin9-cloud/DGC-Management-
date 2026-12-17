import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { del, get, post } from '../lib/api';
import { useAuth, useUser } from '../lib/auth';
import { fmtDateTime } from '../lib/format';
import { currentTheme, setTheme } from '../lib/theme';
import { Badge, Field, PageHeader, Panel, errMsg, useToast } from '../components/ui';
import { ChangePasswordForm, MfaEnroll } from './Auth';

function Sessions() {
  const q = useQuery({ queryKey: ['my-sessions'], queryFn: () => get<{ items: { id: string; created_at: string; last_seen_at: string; ip: string | null; user_agent: string | null; client: string; current: boolean }[] }>('/api/auth/sessions') });
  const qc = useQueryClient();
  return (
    <Panel title="Signed-in devices" flush>
      <table className="table">
        <thead><tr><th>Device</th><th className="hide-sm">IP address</th><th>Last active</th><th /></tr></thead>
        <tbody>
          {q.data?.items.map((s) => (
            <tr key={s.id}>
              <td className="small">
                <div className="truncate" style={{ maxWidth: 380 }} title={s.user_agent ?? ''}>{s.user_agent ?? 'Unknown'}</div>
                <span className="muted">{s.client === 'desktop' ? 'Desktop app' : 'Browser'}</span> {s.current && <Badge tone="brand">This device</Badge>}
              </td>
              <td className="hide-sm small mono">{s.ip ?? '—'}</td>
              <td className="small nowrap">{fmtDateTime(s.last_seen_at)}</td>
              <td className="right">{!s.current && <button className="btn btn-sm" onClick={async () => { await del(`/api/auth/sessions/${s.id}`); qc.invalidateQueries({ queryKey: ['my-sessions'] }); }}>Sign out</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

export default function AccountPage() {
  const user = useUser();
  const { refresh } = useAuth();
  const toast = useToast();
  const [enrolling, setEnrolling] = useState(false);
  const [disablePw, setDisablePw] = useState('');
  const [theme, setT] = useState(currentTheme());
  return (
    <div className="page">
      <PageHeader title="My account" sub={`${user.name} · ${user.role.name}`} />
      <div className="grid grid-2">
        <div className="stack">
          <Panel title="Profile">
            <dl className="dl">
              <dt>Name</dt><dd>{user.name}</dd>
              <dt>Email</dt><dd>{user.email}</dd>
              <dt>Title</dt><dd>{user.title ?? '—'}</dd>
              <dt>Department</dt><dd>{user.department ?? '—'}</dd>
              <dt>Role</dt><dd>{user.role.name}</dd>
            </dl>
            <p className="small muted" style={{ marginTop: 12 }}>Contact an administrator to change your name, email or role.</p>
          </Panel>
          <Panel title="Appearance">
            <div className="row">
              <button className={`btn ${theme === 'light' ? 'btn-primary' : ''}`} onClick={() => (setTheme('light'), setT('light'))}>Light</button>
              <button className={`btn ${theme === 'dark' ? 'btn-primary' : ''}`} onClick={() => (setTheme('dark'), setT('dark'))}>Dark</button>
            </div>
          </Panel>
          <Panel title="Two-step verification">
            {user.mfaEnabled ? (
              <div className="stack" style={{ gap: 10 }}>
                <div><Badge tone="ok">On</Badge> Your account is protected with an authenticator app.</div>
                <form className="row" onSubmit={async (e) => { e.preventDefault(); try { await post('/api/auth/mfa/disable', { password: disablePw }); setDisablePw(''); await refresh(); toast('Two-step verification turned off'); } catch (err) { toast(errMsg(err), true); } }}>
                  <Field label="Confirm password to turn off"><input className="input" type="password" value={disablePw} onChange={(e) => setDisablePw(e.target.value)} /></Field>
                  <button className="btn btn-danger" style={{ alignSelf: 'flex-end' }} disabled={!disablePw}>Turn off</button>
                </form>
              </div>
            ) : enrolling ? (
              <MfaEnroll onDone={async () => { setEnrolling(false); await refresh(); toast('Two-step verification is on'); }} />
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                <div><Badge tone="warn">Off</Badge> Add a second step to protect your account.</div>
                <div><button className="btn btn-primary" onClick={() => setEnrolling(true)}>Set up two-step verification</button></div>
              </div>
            )}
          </Panel>
        </div>
        <div className="stack">
          <Panel title="Change password"><ChangePasswordForm onDone={() => toast('Password changed')} /></Panel>
          <Sessions />
        </div>
      </div>
    </div>
  );
}
