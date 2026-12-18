import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, RotateCcw, Send, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { get, post } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { Empty, ErrorBox, Loading, PageHeader, errMsg, useToast } from '../../components/ui';
import { useProjectOptions } from '../workforce/common';

interface Status {
  ready: boolean;
  problem: string | null;
  provider: 'openai' | 'anthropic' | 'openai_compatible';
  model: string;
  allowProjectData: boolean;
  dailyLimit: number;
  usedToday: number;
}
interface Turn {
  role: 'user' | 'assistant';
  content: string;
  project?: string | null;
  error?: boolean;
}

const PROVIDER: Record<Status['provider'], string> = { openai: 'ChatGPT (OpenAI)', anthropic: 'Claude (Anthropic)', openai_compatible: 'OpenAI-compatible service' };
const SUGGESTIONS = [
  'Summarize what happened on this job over the last week.',
  'What is behind schedule or overdue, and what should I do about it?',
  "Draft a short weekly update email to the owner's rep.",
  'Write an agenda for this week’s owner / architect / contractor meeting.',
  'Draft an RFI to the structural engineer about the open drawing issues.',
  'Make a 3-week look-ahead from the open schedule tasks.',
];
const STORE = 'dgc.assistant.thread';

/** A chat assistant (ChatGPT, Claude or a compatible service) for project managers. */
export default function AssistantPage() {
  const user = useUser();
  const isAdmin = user.permissions.includes('admin.settings');
  const status = useQuery({ queryKey: ['ai-status'], queryFn: () => get<Status>('/api/ai/status') });
  const projects = useProjectOptions();
  const [params] = useSearchParams();
  const [projectId, setProjectId] = useState(params.get('project') ?? '');
  const [include, setInclude] = useState(false);
  const [text, setText] = useState('');
  const [turns, setTurns] = useState<Turn[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(STORE) ?? '[]') as Turn[];
    } catch {
      return [];
    }
  });
  const toast = useToast();
  const qc = useQueryClient();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    sessionStorage.setItem(STORE, JSON.stringify(turns.slice(-30)));
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns]);
  useEffect(() => {
    if (!projectId && projects.length === 1) setProjectId(projects[0]!.id);
  }, [projects, projectId]);

  const ask = useMutation({
    mutationFn: (history: Turn[]) =>
      post<{ answer: string; refused: boolean; includedProject: string | null }>('/api/ai/chat', {
        messages: history.filter((t) => !t.error).map((t) => ({ role: t.role, content: t.content })),
        projectId: projectId || null,
        includeProject: include && !!projectId,
      }),
    onSuccess: (r) => {
      setTurns((t) => [...t, { role: 'assistant', content: r.answer, project: r.includedProject }]);
      qc.invalidateQueries({ queryKey: ['ai-status'] });
    },
    onError: (e) => setTurns((t) => [...t, { role: 'assistant', content: errMsg(e), error: true }]),
  });
  const send = (q: string) => {
    const content = q.trim();
    if (!content || ask.isPending) return;
    const next = [...turns.filter((t) => !t.error), { role: 'user' as const, content }];
    setTurns(next);
    setText('');
    ask.mutate(next);
  };

  if (status.isLoading) return <Loading />;
  if (status.error) return <div className="page"><ErrorBox error={status.error} /></div>;
  const s = status.data!;
  const left = Math.max(0, s.dailyLimit - s.usedToday);
  return (
    <div className="page assistant">
      <PageHeader
        title="Assistant"
        sub={s.ready ? `${PROVIDER[s.provider]} · ${s.model} · ${left} of ${s.dailyLimit} questions left today` : 'AI help for running your projects'}
        actions={
          turns.length > 0 && (
            <button className="btn" onClick={() => setTurns([])}>
              <RotateCcw size={15} /> New chat
            </button>
          )
        }
      />
      {!s.ready && (
        <div className="alert alert-warn" style={{ marginBottom: 16 }}>
          <span>
            <strong>The assistant isn't available yet.</strong> {s.problem}{' '}
            {isAdmin && <Link to="/admin/settings">Open AI settings</Link>}
          </span>
        </div>
      )}
      <div className="assistant-tools">
        <select className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label="Project">
          <option value="">No project selected</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.number ? `${p.number} · ` : ''}
              {p.name}
            </option>
          ))}
        </select>
        <label className={`checkbox ${!s.allowProjectData ? 'muted' : ''}`} title={s.allowProjectData ? '' : 'Your company has not authorized sharing project information with the AI provider.'}>
          <input type="checkbox" checked={include && s.allowProjectData} disabled={!s.allowProjectData || !projectId} onChange={(e) => setInclude(e.target.checked)} />
          Include this project's schedule, daily reports, team messages and open issues
        </label>
      </div>
      {!s.allowProjectData && <p className="small muted" style={{ marginTop: -6 }}>Project information can't be shared with the AI service until your company authorizes it (Settings → AI assistant). You can still ask general questions and get drafts.</p>}

      <div className="assistant-thread">
        {!turns.length ? (
          <Empty icon={<Sparkles size={28} />} title="Ask anything about running your jobs">
            <div className="assistant-suggestions">
              {SUGGESTIONS.map((q) => (
                <button key={q} className="chip" disabled={!s.ready} onClick={() => send(q)}>
                  {q}
                </button>
              ))}
            </div>
          </Empty>
        ) : (
          turns.map((t, i) => (
            <div key={i} className={`assistant-turn ${t.role} ${t.error ? 'error' : ''}`}>
              <div className="assistant-bubble">{t.content}</div>
              {t.role === 'assistant' && !t.error && (
                <div className="assistant-meta small muted">
                  {t.project ? `Used information from ${t.project}` : 'No project information was shared'}
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => navigator.clipboard.writeText(t.content).then(() => toast('Copied'), () => toast('Copy failed', true))}
                  >
                    <Copy size={13} /> Copy
                  </button>
                </div>
              )}
            </div>
          ))
        )}
        {ask.isPending && (
          <div className="assistant-turn assistant">
            <div className="assistant-bubble muted">Thinking…</div>
          </div>
        )}
        <div ref={end} />
      </div>

      <form
        className="assistant-composer"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <textarea
          className="input"
          rows={2}
          placeholder={s.ready ? 'Ask a question or ask for a draft… (Enter to send, Shift+Enter for a new line)' : 'The assistant is not set up yet'}
          value={text}
          disabled={!s.ready}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              send(text);
            }
          }}
          aria-label="Question for the assistant"
        />
        <button className="btn btn-primary" disabled={!s.ready || !text.trim() || ask.isPending}>
          <Send size={15} /> Send
        </button>
      </form>
      <p className="small muted">
        Answers come from an outside AI service and can be wrong. Check facts, dates and quantities before you send anything. Your questions are not saved in DGC One.
      </p>
    </div>
  );
}
