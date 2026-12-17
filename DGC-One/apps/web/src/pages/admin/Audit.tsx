import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { get } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Badge, Empty, Loading, Panel } from '../../components/ui';

interface Paged<T> { items: T[]; total: number; page: number; pageSize: number }

function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="row small" style={{ padding: 10, borderTop: '1px solid var(--border)' }}>
      <span className="muted">{total} entries</span>
      <span className="spacer" />
      <button className="btn btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button className="btn btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

export function AuditPage() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const data = useQuery({
    queryKey: ['audit', page, search],
    queryFn: () => get<Paged<{ id: string; action: string; summary: string; actor_name: string | null; ip: string | null; created_at: string; details: string | null }>>(`/api/admin/audit?page=${page}&pageSize=50&q=${encodeURIComponent(search)}`),
  });
  return (
    <Panel title="Audit log" flush>
      <div className="row" style={{ padding: 12, borderBottom: '1px solid var(--border)' }}>
        <form onSubmit={(e) => (e.preventDefault(), setPage(1), setSearch(q))} style={{ flex: 1, maxWidth: 360 }}>
          <input className="input" placeholder="Search audit entries" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search audit log" />
        </form>
        <span className="small muted">Every security-relevant and data-changing action is recorded. Entries cannot be edited.</span>
      </div>
      {data.isLoading && <Loading />}
      {data.data && !data.data.items.length && <Empty title="No entries" />}
      {data.data && data.data.items.length > 0 && (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th style={{ width: 170 }}>When</th><th>Event</th><th className="hide-sm">Action</th><th className="hide-sm">IP address</th></tr></thead>
              <tbody>
                {data.data.items.map((a) => (
                  <tr key={a.id}>
                    <td className="small nowrap">{fmtDateTime(a.created_at)}</td>
                    <td>{a.summary}</td>
                    <td className="hide-sm"><code>{a.action}</code></td>
                    <td className="hide-sm small mono">{a.ip ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={data.data.total} pageSize={50} onPage={setPage} />
        </>
      )}
    </Panel>
  );
}

export function LoginHistoryPage() {
  const [page, setPage] = useState(1);
  const [failed, setFailed] = useState(false);
  const data = useQuery({
    queryKey: ['logins', page, failed],
    queryFn: () => get<Paged<{ id: string; email: string; success: number; reason: string | null; ip: string | null; user_agent: string | null; created_at: string; user_name: string | null }>>(`/api/admin/login-history?page=${page}&pageSize=50${failed ? '&failed=1' : ''}`),
  });
  const reasons: Record<string, string> = { bad_password: 'Wrong password', unknown_email: 'Unknown email', inactive: 'Account inactive', locked: 'Account locked' };
  return (
    <Panel
      title="Login history"
      flush
      actions={<label className="checkbox small"><input type="checkbox" checked={failed} onChange={(e) => (setFailed(e.target.checked), setPage(1))} /> Failed only</label>}
    >
      {data.isLoading && <Loading />}
      {data.data && (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th style={{ width: 170 }}>When</th><th>Account</th><th>Result</th><th className="hide-sm">IP address</th><th className="hide-sm">Device</th></tr></thead>
              <tbody>
                {data.data.items.map((l) => (
                  <tr key={l.id}>
                    <td className="small nowrap">{fmtDateTime(l.created_at)}</td>
                    <td>{l.user_name ?? '—'}<div className="small muted">{l.email}</div></td>
                    <td>{l.success ? <Badge tone="ok">Signed in</Badge> : <Badge tone="danger">{reasons[l.reason ?? ''] ?? 'Failed'}</Badge>}</td>
                    <td className="hide-sm small mono">{l.ip ?? '—'}</td>
                    <td className="hide-sm small muted truncate" style={{ maxWidth: 320 }} title={l.user_agent ?? ''}>{l.user_agent ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} total={data.data.total} pageSize={50} onPage={setPage} />
        </>
      )}
    </Panel>
  );
}
