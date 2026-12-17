import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { get } from '../../lib/api';
import { fmtBytes, fmtDateTime } from '../../lib/format';
import { Badge, ErrorBox, Loading, Panel } from '../../components/ui';

interface Sys {
  status: string;
  checkedAt: string;
  environment: string;
  database: { ok: boolean; latencyMs: number };
  objectStorage: { ok: boolean; scannedObjects: number; truncated: boolean; byPrefix: Record<string, { objects: number; bytes: number }> };
  counts: Record<string, number>;
  configuration: Record<string, boolean>;
}

export function SystemPage() {
  const q = useQuery({ queryKey: ['system'], queryFn: () => get<Sys>('/api/admin/system') });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const s = q.data!;
  const totalBytes = Object.values(s.objectStorage.byPrefix).reduce((a, b) => a + b.bytes, 0);
  return (
    <div className="stack">
      <div className="row">
        <span>Checked {fmtDateTime(s.checkedAt)} · environment <code>{s.environment}</code></span>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => q.refetch()}><RefreshCw size={14} /> Re-check</button>
      </div>
      <div className="grid grid-4">
        <div className="panel kpi"><div className="label">Overall</div><div className="value">{s.status === 'ok' ? 'Healthy' : 'Degraded'}</div></div>
        <div className="panel kpi"><div className="label">Database</div><div className="value">{s.database.latencyMs} ms</div><div className="hint">Query round-trip</div></div>
        <div className="panel kpi"><div className="label">File storage</div><div className="value">{fmtBytes(totalBytes)}</div><div className="hint">{s.objectStorage.scannedObjects} objects{s.objectStorage.truncated ? ' (first 10,000 counted)' : ''}</div></div>
        <div className="panel kpi"><div className="label">Active sessions</div><div className="value">{s.counts.activeSessions}</div><div className="hint">{s.counts.activeUsers} active accounts</div></div>
      </div>
      <div className="grid grid-2">
        <Panel title="Storage by area" flush>
          <table className="table">
            <thead><tr><th>Area</th><th className="right">Files</th><th className="right">Size</th></tr></thead>
            <tbody>
              {Object.entries(s.objectStorage.byPrefix).map(([k, v]) => (
                <tr key={k}><td>{k}</td><td className="right">{v.objects}</td><td className="right">{fmtBytes(v.bytes)}</td></tr>
              ))}
              {!Object.keys(s.objectStorage.byPrefix).length && <tr><td colSpan={3} className="muted">No files stored yet.</td></tr>}
            </tbody>
          </table>
        </Panel>
        <Panel title="Configuration checks" flush>
          <table className="table">
            <tbody>
              <tr><td>Encryption key for secrets at rest</td><td>{s.configuration.encryptionKey ? <Badge tone="ok">Configured</Badge> : <Badge tone="danger">Missing</Badge>}</td></tr>
              <tr><td>Microsoft Entra ID single sign-on</td><td>{s.configuration.entraSso ? <Badge tone="ok">Configured</Badge> : <Badge>Not configured</Badge>}</td></tr>
              <tr><td>External AI provider key</td><td>{s.configuration.aiProviderKey ? <Badge tone="ok">Configured</Badge> : <Badge>Not configured</Badge>}</td></tr>
              <tr><td>Records</td><td className="small">{s.counts.users} accounts · {s.counts.projects} projects · {s.counts.auditEntries} audit entries</td></tr>
            </tbody>
          </table>
        </Panel>
      </div>
      <Panel title="Backups and recovery">
        <p>
          <strong>Database:</strong> Cloudflare D1 Time Travel keeps a continuous point-in-time history for the last 30 days. An administrator with Cloudflare
          account access can restore the database to any minute in that window with <code>wrangler d1 time-travel restore</code>. Scheduled exports with
          <code> wrangler d1 export</code> should also be copied to separate storage weekly.
        </p>
        <p>
          <strong>Files:</strong> uploaded documents, drawings, photos and 3D models are stored in a private Cloudflare R2 bucket. Original files are never
          overwritten; new revisions are stored as new objects.
        </p>
        <p className="small muted">Restores require Cloudflare account credentials and are intentionally not available from this web page. The full procedure is in docs/BACKUP_AND_RECOVERY.md.</p>
      </Panel>
    </div>
  );
}
