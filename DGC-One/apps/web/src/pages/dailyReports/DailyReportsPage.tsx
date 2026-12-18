import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { get } from '../../lib/api';
import { fmtDate, fmtDateTime } from '../../lib/format';
import { Badge, Empty, ErrorBox, Loading, PageHeader, Panel } from '../../components/ui';
import { ReportStatus } from './DailyReportsTab';

/** Daily reports across all visible projects (open a report to approve it). */
export default function DailyReportsPage() {
  const [sp, setSp] = useSearchParams();
  const status = sp.get('status') ?? '';
  const nav = useNavigate();
  const q = useQuery({
    queryKey: ['daily-reports', 'all', status],
    queryFn: () => get<{ items: { id: string; project_id: string; project_name: string; report_date: string; status: string; submitted_by_name: string | null; submitted_at: string | null; canApprove: boolean }[] }>(`/api/daily-reports${status ? `?status=${status}` : ''}`),
  });
  return (
    <div className="page">
      <PageHeader title="Daily Reports" sub="Submitted reports across your projects. Drafts are on each project's Daily Reports tab." />
      <div className="toolbar">
        <select className="input" style={{ width: 200 }} value={status} onChange={(e) => setSp(e.target.value ? { status: e.target.value } : {})} aria-label="Status">
          <option value="">All submitted</option><option value="submitted">Awaiting approval</option><option value="approved">Approved</option><option value="rejected">Returned</option>
        </select>
      </div>
      {q.error && <ErrorBox error={q.error} />}
      {q.isLoading && <Loading />}
      {q.data && (
        <Panel flush>
          {!q.data.items.length ? <Empty title="No reports" /> : (
            <table className="table">
              <thead><tr><th>Date</th><th>Project</th><th className="hide-sm">Submitted</th><th>Status</th></tr></thead>
              <tbody>
                {q.data.items.map((r) => (
                  <tr key={r.id} className="clickable" onClick={() => nav(`/projects/${r.project_id}/daily-reports/${r.id}`)}>
                    <td>{fmtDate(r.report_date)}</td>
                    <td>{r.project_name}</td>
                    <td className="hide-sm small">{r.submitted_by_name}{r.submitted_at ? ` · ${fmtDateTime(r.submitted_at)}` : ''}</td>
                    <td><ReportStatus s={r.status} /> {r.canApprove && <Badge tone="warn">Your approval</Badge>}</td>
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
