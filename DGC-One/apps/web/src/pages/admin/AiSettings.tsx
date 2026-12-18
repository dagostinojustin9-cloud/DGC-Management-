import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import { fmtDateTime } from '../../lib/format';
import { Badge, Empty, Field, Panel } from '../../components/ui';

type S = Record<string, unknown>;
interface Usage {
  id: string;
  created_at: string;
  provider: string;
  model: string;
  included_project: number;
  chars_sent: number;
  chars_received: number;
  status: 'ok' | 'error' | 'refused';
  error: string | null;
  user_name: string;
  project_name: string | null;
}

/** Settings → AI assistant: provider, model, authorization and a metadata-only usage log. */
export function AiSettings({ s, setS, save, keyConfigured }: { s: S; setS: (s: S) => void; save: (keys: string[]) => Promise<void>; keyConfigured: boolean }) {
  const usage = useQuery({ queryKey: ['ai-usage'], queryFn: () => get<{ items: Usage[] }>('/api/ai/usage') });
  const provider = (s['ai.provider'] as string) || 'openai';
  const keys = ['ai.enabled', 'ai.allow_external_provider', 'ai.provider', 'ai.model', 'ai.base_url', 'ai.daily_limit'];
  return (
    <>
      <Panel title="AI assistant" footer={<button className="btn btn-primary" onClick={() => save(keys)}>Save</button>}>
        <p className="small muted" style={{ marginTop: 0 }}>
          The assistant answers questions and writes drafts using ChatGPT (OpenAI), Claude (Anthropic) or any OpenAI-compatible service such as Azure OpenAI.
          It is off until you turn it on. The provider's API key is stored as the <code>AI_PROVIDER_API_KEY</code> Cloudflare Worker secret, never in the
          database — it is currently {keyConfigured ? <Badge tone="ok">set</Badge> : <Badge>not set</Badge>}. Only roles with the "Use AI-assisted summaries"
          permission see the assistant (managers by default).
        </p>
        <div className="form-grid">
          <Field label="Provider">
            <select className="input" value={provider} onChange={(e) => setS({ ...s, 'ai.provider': e.target.value })}>
              <option value="openai">ChatGPT (OpenAI)</option>
              <option value="anthropic">Claude (Anthropic)</option>
              <option value="openai_compatible">OpenAI-compatible service (Azure OpenAI, self-hosted…)</option>
            </select>
          </Field>
          <Field label="Model" hint={provider === 'anthropic' ? 'Blank uses claude-opus-5-5.' : 'Required: the model name from your provider account.'}>
            <input className="input" value={(s['ai.model'] as string) ?? ''} placeholder={provider === 'anthropic' ? 'claude-opus-5-5' : 'model name'} onChange={(e) => setS({ ...s, 'ai.model': e.target.value })} />
          </Field>
          <Field label="Service address" hint={provider === 'openai_compatible' ? 'Required, e.g. https://your-resource.openai.azure.com/openai/v1' : 'Leave blank to use the provider directly.'}>
            <input className="input" value={(s['ai.base_url'] as string) ?? ''} placeholder="https://…" onChange={(e) => setS({ ...s, 'ai.base_url': e.target.value })} />
          </Field>
          <Field label="Questions per person per day">
            <input className="input" type="number" min={1} max={1000} value={Number(s['ai.daily_limit'] ?? 50)} onChange={(e) => setS({ ...s, 'ai.daily_limit': Number(e.target.value) })} />
          </Field>
          <div className="stack full" style={{ gap: 6 }}>
            <label className="checkbox">
              <input type="checkbox" checked={!!s['ai.enabled']} onChange={(e) => setS({ ...s, 'ai.enabled': e.target.checked })} /> Turn on the AI assistant
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={!!s['ai.allow_external_provider']} onChange={(e) => setS({ ...s, 'ai.allow_external_provider': e.target.checked })} />
              The company authorizes sending project information (schedule, daily reports, team messages, open issues) to this AI provider when a person
              chooses to include it
            </label>
          </div>
        </div>
      </Panel>
      <Panel title="AI usage (last 100 questions)" flush>
        {!usage.data?.items.length ? (
          <Empty title="No questions asked yet">Only who asked, when, and whether project information was shared is recorded — never the questions or answers.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Person</th>
                  <th className="hide-sm">Project information</th>
                  <th className="hide-sm">Provider</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {usage.data.items.map((u) => (
                  <tr key={u.id}>
                    <td className="small nowrap">{fmtDateTime(u.created_at)}</td>
                    <td>{u.user_name}</td>
                    <td className="hide-sm small">{u.included_project ? u.project_name ?? 'Yes' : <span className="muted">Not shared</span>}</td>
                    <td className="hide-sm small">{u.provider} · {u.model}</td>
                    <td className="small">
                      <Badge tone={u.status === 'ok' ? 'ok' : u.status === 'refused' ? 'warn' : 'danger'}>{u.status === 'ok' ? 'Answered' : u.status === 'refused' ? 'Declined' : 'Error'}</Badge>
                      {u.error && <div className="muted">{u.error}</div>}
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
