import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { get, post } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Badge, Empty, Field, Panel, errMsg, useToast } from '../../components/ui';

type S = Record<string, unknown>;
interface Status {
  email: { provider: string; problem: string | null };
  sms: { provider: string; problem: string | null };
  secrets: Record<string, boolean>;
  lastWeek: { channel: string; status: string; n: number }[];
}
interface OutboxRow {
  id: string;
  channel: 'email' | 'sms';
  to_address: string;
  subject: string | null;
  body: string;
  status: 'sent' | 'failed' | 'not_configured';
  provider: string | null;
  error: string | null;
  created_at: string;
  user_name: string | null;
}

const STATUS: Record<OutboxRow['status'], [string, 'ok' | 'danger' | 'warn']> = {
  sent: ['Sent', 'ok'],
  failed: ['Failed', 'danger'],
  not_configured: ['Not sent – no provider', 'warn'],
};

/** Settings → Email & text: provider choice, test send and the outbox of everything attempted. */
export function DeliverySettings({ s, setS, save }: { s: S; setS: (s: S) => void; save: (keys: string[]) => Promise<void> }) {
  const qc = useQueryClient();
  const toast = useToast();
  const status = useQuery({ queryKey: ['delivery-status'], queryFn: () => get<Status>('/api/admin/delivery') });
  const [filter, setFilter] = useState('');
  const outbox = useQuery({ queryKey: ['outbox', filter], queryFn: () => get<{ items: OutboxRow[] }>(`/api/admin/outbox${filter ? `?status=${filter}` : ''}`) });
  const [testTo, setTestTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const str = (k: string) => (s[k] as string) ?? '';
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['delivery-status'] });
    qc.invalidateQueries({ queryKey: ['outbox'] });
  };
  const keys = ['notify.email_provider', 'notify.sms_provider', 'notify.email_from', 'notify.sms_from', 'notify.webhook_url', 'notify.include_details', 'app.public_url'];
  const test = async (channel: 'email' | 'sms') => {
    try {
      const r = await post<{ status: string; error: string | null }>('/api/admin/delivery/test', { channel, to: testTo.trim() || undefined });
      toast(r.status === 'sent' ? `Test ${channel === 'email' ? 'email' : 'text'} sent` : `Not sent: ${r.error ?? r.status}`, r.status !== 'sent');
      refresh();
    } catch (e) {
      toast(errMsg(e), true);
    }
  };
  const usesWebhook = str('notify.email_provider') === 'webhook' || str('notify.sms_provider') === 'webhook';
  const secret = (k: string) => (status.data?.secrets[k] ? <Badge tone="ok">set</Badge> : <Badge>not set</Badge>);
  return (
    <>
      <Panel
        title="Email & text alerts"
        footer={
          <button className="btn btn-primary" onClick={async () => { await save(keys); refresh(); }}>
            Save
          </button>
        }
      >
        <p className="small muted" style={{ marginTop: 0 }}>
          Alerts always appear inside DGC One. To also send them by email or text message, choose a provider. Nothing is sent while a provider is set to
          "Off". Provider keys are stored as Cloudflare Worker secrets, never in the database (see docs/EMAIL-AND-TEXT.md). Each person chooses what they get under
          My account.
        </p>
        <div className="form-grid">
          <Field label="Email provider" hint={status.data ? (status.data.email.problem ?? 'Ready to send') : undefined}>
            <select className="input" value={str('notify.email_provider') || 'none'} onChange={(e) => setS({ ...s, 'notify.email_provider': e.target.value })}>
              <option value="none">Off</option>
              <option value="resend">Resend (RESEND_API_KEY secret)</option>
              <option value="webhook">Company relay (web address below)</option>
            </select>
          </Field>
          <Field label="Send emails from" hint="e.g. DGC One <alerts@your-domain.com>">
            <input className="input" value={str('notify.email_from')} onChange={(e) => setS({ ...s, 'notify.email_from': e.target.value })} />
          </Field>
          <Field label="Text message provider" hint={status.data ? (status.data.sms.problem ?? 'Ready to send') : undefined}>
            <select className="input" value={str('notify.sms_provider') || 'none'} onChange={(e) => setS({ ...s, 'notify.sms_provider': e.target.value })}>
              <option value="none">Off</option>
              <option value="twilio">Twilio (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN secrets)</option>
              <option value="webhook">Company relay (web address below)</option>
            </select>
          </Field>
          <Field label="Send texts from" hint="Your provider's sending number, e.g. +14135550100">
            <input className="input" value={str('notify.sms_from')} onChange={(e) => setS({ ...s, 'notify.sms_from': e.target.value })} />
          </Field>
          {usesWebhook && (
            <Field label="Company relay web address" full hint="DGC One POSTs JSON {channel, to, subject, body} here, signed with the NOTIFY_WEBHOOK_SECRET secret (X-DGC-Signature). Works with Power Automate, Logic Apps or your own mail server.">
              <input className="input" placeholder="https://…" value={str('notify.webhook_url')} onChange={(e) => setS({ ...s, 'notify.webhook_url': e.target.value })} />
            </Field>
          )}
          <Field label="DGC One web address" full hint="Used to put a link in each email and text, e.g. https://one.dagostino-gc.com">
            <input className="input" placeholder="https://…" value={str('app.public_url')} onChange={(e) => setS({ ...s, 'app.public_url': e.target.value })} />
          </Field>
          <label className="checkbox full">
            <input type="checkbox" checked={!!s['notify.include_details']} onChange={(e) => setS({ ...s, 'notify.include_details': e.target.checked })} />
            Include message text in emails and texts (off: only a short title and a link leave DGC One)
          </label>
        </div>
        {status.data && (
          <div className="small muted" style={{ marginTop: 12 }}>
            Secrets: RESEND_API_KEY {secret('RESEND_API_KEY')} · TWILIO_ACCOUNT_SID {secret('TWILIO_ACCOUNT_SID')} · TWILIO_AUTH_TOKEN {secret('TWILIO_AUTH_TOKEN')} · NOTIFY_WEBHOOK_SECRET {secret('NOTIFY_WEBHOOK_SECRET')}
          </div>
        )}
        <div className="row" style={{ marginTop: 14, alignItems: 'flex-end' }}>
          <Field label="Send a test to" hint="Blank = your own email / mobile">
            <input className="input" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="name@company.com or (413) 555-0123" />
          </Field>
          <button className="btn" onClick={() => test('email')}>Test email</button>
          <button className="btn" onClick={() => test('sms')}>Test text</button>
        </div>
      </Panel>
      <Panel
        title="Outbox"
        flush
        actions={
          <select className="input input-sm" style={{ width: 220 }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter outbox">
            <option value="">All</option>
            <option value="sent">Sent</option>
            <option value="failed">Failed</option>
            <option value="not_configured">Not sent – no provider</option>
          </select>
        }
      >
        {!outbox.data?.items.length ? (
          <Empty title="Nothing in the outbox">Emails and texts appear here once alerts are created for people who chose to receive them.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>To</th>
                  <th className="hide-sm">Message</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {outbox.data.items.map((o) => (
                  <tr key={o.id} onClick={() => setOpen(open === o.id ? null : o.id)} style={{ cursor: 'pointer' }}>
                    <td className="small nowrap">{fmtDateTime(o.created_at)}</td>
                    <td className="small">
                      <div>{o.user_name ?? '—'}</div>
                      <div className="muted">{o.channel === 'email' ? 'Email' : 'Text'} · {o.to_address}</div>
                    </td>
                    <td className="hide-sm small" style={{ maxWidth: 380 }}>
                      {open === o.id ? <pre className="outbox-body">{o.body}</pre> : <span className="truncate" style={{ display: 'block' }}>{o.subject ?? o.body}</span>}
                    </td>
                    <td className="small">
                      <Badge tone={STATUS[o.status][1]}>{STATUS[o.status][0]}</Badge>
                      {o.status === 'failed' && o.error && <div className="muted">{o.error}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
