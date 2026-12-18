import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, Building2, Camera, Download, FileText, Hash, MessageSquare, Paperclip, Pencil, Plus, Search, Send, Trash2, Users, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { del, get, patch, post } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { useRoom } from '../../lib/collab';
import { fmtBytes, fmtDate, timeAgo } from '../../lib/format';
import { attachImagePreviews, fileUrl, uploadFile } from '../../lib/upload';
import { Avatar, Badge, Empty, ErrorBox, Field, Loading, Modal, errMsg, useToast } from '../../components/ui';
import { ContactActions } from '../../components/Contact';

// ---------------------------------------------------------------- Types

export interface ConversationSummary {
  id: string;
  kind: 'project' | 'direct' | 'group';
  project_id: string | null;
  project_name: string | null;
  project_number: string | null;
  title: string | null;
  is_default: number;
  last_message_at: string | null;
  created_at: string;
  unread: number;
  muted: number | null;
  last: { body: string; user: string; userId: string; at: string; files: number } | null;
  members?: { id: string; name: string; title: string | null }[];
}
interface Attachment {
  id: string;
  name: string;
  content_type: string;
  size: number;
  isPhoto: boolean;
  hasThumb: boolean;
}
interface Message {
  id: string;
  user_id: string;
  user_name: string;
  user_title: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  files: Attachment[];
}
interface Thread {
  conversation: {
    id: string;
    kind: 'project' | 'direct' | 'group';
    project_id: string | null;
    title: string | null;
    project: { id: string; name: string; number: string | null } | null;
    members: { id: string; name: string; title: string | null; email?: string | null; phone?: string | null; mobile?: string | null }[];
    muted: boolean;
  };
  messages: Message[];
  hasMore: boolean;
  canRename: boolean;
}

/** Display name of a conversation for the current user. */
export function convName(c: Pick<ConversationSummary, 'kind' | 'title' | 'project_name' | 'members'>, meId: string) {
  if (c.kind === 'direct') return c.members?.find((m) => m.id !== meId)?.name ?? 'Direct message';
  if (c.kind === 'group') return c.title ?? c.members?.filter((m) => m.id !== meId).map((m) => m.name.split(' ')[0]).join(', ') ?? 'Group';
  return c.title ?? 'General';
}

// ---------------------------------------------------------------- Page

export default function MessagesPage() {
  return (
    <Routes>
      <Route index element={<Inbox />} />
      <Route path=":id" element={<Inbox />} />
    </Routes>
  );
}

function Inbox() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="chat-page">
      <ConversationList activeId={id ?? null} hrefFor={(cid) => `/messages/${cid}`} />
      <section className={`chat-main ${id ? 'open' : ''}`}>
        {id ? <ConversationView key={id} id={id} backTo="/messages" /> : <Empty icon={<MessageSquare size={28} />} title="Choose a conversation">Project conversations are shared with everyone on the project team. Direct and group messages are private to their members.</Empty>}
      </section>
    </div>
  );
}

/** Project tab: only that project's conversations. */
export function ProjectMessages({ projectId }: { projectId: string }) {
  const q = useQuery({ queryKey: ['conversations', projectId], queryFn: () => get<{ items: ConversationSummary[] }>(`/api/messages/conversations?projectId=${projectId}`) });
  const [sel, setSel] = useState<string | null>(null);
  const items = q.data?.items ?? [];
  const active = sel ?? items.find((x) => x.is_default)?.id ?? items[0]?.id ?? null;
  return (
    <div className="chat-page in-project">
      <ConversationList activeId={active} projectId={projectId} onSelect={setSel} />
      <section className={`chat-main ${active ? 'open' : ''}`}>{active ? <ConversationView key={active} id={active} /> : q.isLoading ? <Loading /> : <Empty title="No conversations yet" />}</section>
    </div>
  );
}

// ---------------------------------------------------------------- List

function ConversationList({ activeId, hrefFor, projectId, onSelect }: { activeId: string | null; hrefFor?: (id: string) => string; projectId?: string; onSelect?: (id: string) => void }) {
  const user = useUser();
  const [filter, setFilter] = useState<'all' | 'project' | 'people'>('all');
  const [search, setSearch] = useState('');
  const [sp] = useSearchParams();
  // ?new=1 (from the header's New menu) opens the new-conversation dialog straight away.
  const [creating, setCreating] = useState(() => !projectId && sp.get('new') === '1');
  const nav = useNavigate();
  const q = useQuery({
    queryKey: ['conversations', projectId ?? 'all'],
    queryFn: () => get<{ items: ConversationSummary[]; unread: number }>(`/api/messages/conversations${projectId ? `?projectId=${projectId}` : ''}`),
    refetchInterval: 20_000,
  });
  const items = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data?.items ?? []).filter((c) => {
      if (filter === 'project' && c.kind !== 'project') return false;
      if (filter === 'people' && c.kind === 'project') return false;
      if (!s) return true;
      return [convName(c, user.id), c.project_name ?? '', c.project_number ?? '', ...(c.members ?? []).map((m) => m.name)].join(' ').toLowerCase().includes(s);
    });
  }, [q.data, filter, search, user.id]);

  const open = (id: string) => (onSelect ? onSelect(id) : nav(hrefFor!(id)));
  return (
    <aside className={`chat-list ${activeId ? 'has-active' : ''}`}>
      <div className="chat-list-head">
        <h1 className="h2">{projectId ? 'Project messages' : 'Messages'}</h1>
        <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>
          <Plus size={15} /> New
        </button>
      </div>
      <div className="chat-list-tools">
        <div className="input-icon">
          <Search size={14} />
          <input className="input input-sm" placeholder="Search conversations" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search conversations" />
        </div>
        {!projectId && (
          <div className="seg">
            <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
              All
            </button>
            <button className={filter === 'project' ? 'active' : ''} onClick={() => setFilter('project')}>
              Projects
            </button>
            <button className={filter === 'people' ? 'active' : ''} onClick={() => setFilter('people')}>
              People
            </button>
          </div>
        )}
      </div>
      <div className="chat-items">
        {q.isLoading && <Loading />}
        {q.error && <ErrorBox error={q.error} />}
        {q.data && !items.length && <div className="empty small">No conversations{search ? ' match' : ''}.</div>}
        {items.map((c) => {
          const name = convName(c, user.id);
          const unread = Number(c.unread) || 0;
          return (
            <button key={c.id} className={`chat-item ${c.id === activeId ? 'active' : ''} ${unread ? 'unread' : ''}`} onClick={() => open(c.id)}>
              <span className="chat-icon">{c.kind === 'project' ? <Hash size={16} /> : c.kind === 'group' ? <Users size={16} /> : <Avatar name={name} size={30} />}</span>
              <span className="chat-item-body">
                <span className="row" style={{ gap: 6 }}>
                  <strong className="truncate">{c.kind === 'project' && !projectId ? c.project_name : name}</strong>
                  {c.muted ? <BellOff size={12} className="muted" aria-label="Muted" /> : null}
                  <span style={{ flex: 1 }} />
                  <span className="small muted">{c.last ? timeAgo(c.last.at) : ''}</span>
                </span>
                {c.kind === 'project' && !projectId && <span className="small muted truncate"># {name}</span>}
                <span className="small truncate chat-preview">
                  {c.last ? (
                    <>
                      {c.last.userId === user.id ? 'You' : c.last.user.split(' ')[0]}: {c.last.body || (c.last.files ? `📷 ${c.last.files === 1 ? 'Photo' : `${c.last.files} attachments`}` : '')}
                    </>
                  ) : (
                    <span className="muted">No messages yet</span>
                  )}
                </span>
              </span>
              {unread > 0 && <span className="chat-unread">{unread > 99 ? '99+' : unread}</span>}
            </button>
          );
        })}
      </div>
      {creating && (
        <NewConversationModal
          projectId={projectId}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            open(id);
          }}
        />
      )}
    </aside>
  );
}

// ---------------------------------------------------------------- New conversation

function NewConversationModal({ projectId, onClose, onCreated }: { projectId?: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [kind, setKind] = useState<'direct' | 'group' | 'project'>(projectId ? 'project' : 'direct');
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [proj, setProj] = useState(projectId ?? '');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const people = useQuery({ queryKey: ['message-people'], queryFn: () => get<{ items: { id: string; name: string; title: string | null; company: string | null }[] }>('/api/messages/people') });
  const projects = useQuery({ queryKey: ['projects-min'], queryFn: () => get<{ items: { id: string; name: string; number: string | null }[] }>('/api/projects'), enabled: kind === 'project' && !projectId });
  const filtered = (people.data?.items ?? []).filter((p) => !search || `${p.name} ${p.title ?? ''} ${p.company ?? ''}`.toLowerCase().includes(search.toLowerCase()));

  async function create() {
    setBusy(true);
    setErr(null);
    try {
      const body =
        kind === 'direct' ? { kind, userId: picked[0] } : kind === 'group' ? { kind, title: title.trim(), userIds: picked } : { kind, projectId: proj, title: title.trim() };
      const r = await post<{ id: string }>('/api/messages/conversations', body);
      qc.invalidateQueries({ queryKey: ['conversations'] });
      onCreated(r.id);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }
  const valid = kind === 'direct' ? picked.length === 1 : kind === 'group' ? picked.length >= 1 && !!title.trim() : !!proj && !!title.trim();

  return (
    <Modal
      title="New conversation"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!valid || busy} onClick={create}>
            {kind === 'direct' ? 'Open conversation' : 'Create'}
          </button>
        </>
      }
    >
      <div className="stack">
        {err && <div className="alert alert-danger">{err}</div>}
        <div className="seg">
          <button className={kind === 'direct' ? 'active' : ''} onClick={() => (setKind('direct'), setPicked(picked.slice(0, 1)))}>
            One person
          </button>
          <button className={kind === 'group' ? 'active' : ''} onClick={() => setKind('group')}>
            Group
          </button>
          <button className={kind === 'project' ? 'active' : ''} onClick={() => setKind('project')}>
            Project topic
          </button>
        </div>
        {kind !== 'direct' && (
          <Field label={kind === 'project' ? 'Topic' : 'Group name'}>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder={kind === 'project' ? 'e.g. Curtain wall, Owner coordination, Punch list' : 'e.g. MEP coordination'} />
          </Field>
        )}
        {kind === 'project' ? (
          <>
            {!projectId && (
              <Field label="Project">
                <select className="input" value={proj} onChange={(e) => setProj(e.target.value)}>
                  <option value="">Choose a project…</option>
                  {(projects.data?.items ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.number ? `${p.number} · ` : ''}
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <div className="small muted">Everyone who can see the project can read and reply in its topics.</div>
          </>
        ) : (
          <>
            <input className="input" placeholder="Search people" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search people" />
            <div className="pick-list">
              {people.isLoading && <Loading />}
              {filtered.map((p) => {
                const on = picked.includes(p.id);
                return (
                  <label key={p.id} className={`pick ${on ? 'on' : ''}`}>
                    <input
                      type={kind === 'direct' ? 'radio' : 'checkbox'}
                      name="who"
                      checked={on}
                      onChange={() => setPicked(kind === 'direct' ? [p.id] : on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}
                    />
                    <Avatar name={p.name} size={26} />
                    <span>
                      <div>{p.name}</div>
                      <div className="small muted">{[p.title, p.company].filter(Boolean).join(' · ')}</div>
                    </span>
                  </label>
                );
              })}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- Thread

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return fmtDate(iso);
}
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function ConversationView({ id, backTo }: { id: string; backTo?: string }) {
  const user = useUser();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['thread', id], queryFn: () => get<Thread>(`/api/messages/conversations/${id}?limit=100`), refetchInterval: 15_000 });
  const [older, setOlder] = useState<Message[]>([]);
  const [hasOlder, setHasOlder] = useState<boolean | null>(null);
  const [viewer, setViewer] = useState<Attachment | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [renaming, setRenaming] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const lastCount = useRef(0);

  const { presence, connected } = useRoom(`chat:${id}`, (e) => {
    if (e.type === 'message') qc.invalidateQueries({ queryKey: ['thread', id] });
  });

  const messages = useMemo(() => {
    const seen = new Set<string>();
    return [...older, ...(q.data?.messages ?? [])].filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
  }, [older, q.data]);

  // Mark read whenever new messages arrive while the conversation is open.
  const newest = q.data?.messages.at(-1)?.id;
  useEffect(() => {
    if (!q.data) return;
    post(`/api/messages/conversations/${id}/read`)
      .then(() => {
        qc.invalidateQueries({ queryKey: ['conversations'] });
        qc.invalidateQueries({ queryKey: ['messages-unread'] });
        qc.invalidateQueries({ queryKey: ['notifications'] });
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, newest]);

  // Keep scrolled to the bottom when new messages come in (unless reading history).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const n = q.data?.messages.length ?? 0;
    if (atBottom.current || lastCount.current === 0) el.scrollTop = el.scrollHeight;
    lastCount.current = n;
  }, [q.data]);

  async function loadOlder() {
    const first = messages[0];
    if (!first) return;
    const el = scroller.current;
    const h = el?.scrollHeight ?? 0;
    const r = await get<Thread>(`/api/messages/conversations/${id}?before=${encodeURIComponent(first.created_at)}&limit=60`);
    setOlder((o) => [...r.messages, ...o]);
    setHasOlder(r.hasMore);
    requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight - h));
  }

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const t = q.data!;
  const c = t.conversation;
  const name = convName({ kind: c.kind, title: c.title, project_name: c.project?.name ?? null, members: c.members }, user.id);
  const others = presence.filter((p) => p.userId !== user.id);
  const showOlder = hasOlder ?? t.hasMore;

  return (
    <div className="chat-thread">
      <header className="chat-head">
        {backTo && (
          <Link to={backTo} className="btn btn-sm btn-ghost chat-back" aria-label="Back to conversations">
            ←
          </Link>
        )}
        <span className="chat-icon">{c.kind === 'project' ? <Hash size={18} /> : c.kind === 'group' ? <Users size={18} /> : <Avatar name={name} size={30} />}</span>
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 6 }}>
            <strong className="truncate">{name}</strong>
            {t.canRename && (
              <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setRenaming(true)} aria-label="Rename conversation">
                <Pencil size={13} />
              </button>
            )}
          </div>
          <div className="small muted truncate">
            {c.kind === 'project' && c.project ? (
              <Link to={`/projects/${c.project.id}`}>
                <Building2 size={12} /> {c.project.name}
              </Link>
            ) : (
              c.members.map((m) => m.name).join(', ')
            )}
            {c.kind === 'project' && ` · ${c.members.length} on the project team`}
          </div>
        </div>
        <div style={{ flex: 1 }} />
        {c.kind === 'direct' && (() => {
          const other = c.members.find((m) => m.id !== user.id);
          return other && (other.phone || other.mobile || other.email) ? <ContactActions name={other.name} phone={other.phone} mobile={other.mobile} email={other.email} /> : null;
        })()}
        <div className="presence hide-sm" title={connected ? 'Live' : 'Reconnecting…'}>
          <span className={`dot ${connected ? 'on' : ''}`} />
          {others.slice(0, 4).map((p) => (
            <span key={p.userId} title={`${p.userName} is here`}>
              <Avatar name={p.userName} size={22} />
            </span>
          ))}
        </div>
        <button
          className={`btn btn-sm ${c.muted ? '' : 'btn-ghost'}`}
          title={c.muted ? 'Notifications are off for this conversation' : 'Turn off notifications for this conversation'}
          onClick={async () => {
            await patch(`/api/messages/conversations/${id}`, { muted: !c.muted }).catch((e) => toast(errMsg(e), true));
            qc.invalidateQueries({ queryKey: ['thread', id] });
            qc.invalidateQueries({ queryKey: ['conversations'] });
          }}
        >
          <BellOff size={15} /> <span className="hide-sm">{c.muted ? 'Muted' : 'Mute'}</span>
        </button>
      </header>

      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {showOlder && (
          <div style={{ textAlign: 'center', padding: 8 }}>
            <button className="btn btn-sm" onClick={loadOlder}>
              Load earlier messages
            </button>
          </div>
        )}
        {!messages.length && <Empty icon={<MessageSquare size={24} />} title="No messages yet">Say hello, ask a question or share a photo from the site.</Empty>}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
          const grouped = !newDay && prev && prev.user_id === m.user_id && new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60_000;
          const mine = m.user_id === user.id;
          return (
            <Fragment key={m.id}>
              {newDay && <div className="chat-day">{dayLabel(m.created_at)}</div>}
              <div className={`msg ${mine ? 'mine' : ''} ${grouped ? 'grouped' : ''}`}>
                {!mine && <span className="msg-avatar">{!grouped && <Avatar name={m.user_name} size={30} />}</span>}
                <div className="msg-col">
                  {!grouped && (
                    <div className="msg-meta">
                      {!mine && <strong>{m.user_name}</strong>}
                      {!mine && m.user_title && <span className="muted"> · {m.user_title}</span>}
                      <span className="muted"> {timeOf(m.created_at)}</span>
                    </div>
                  )}
                  {m.body && (
                    <div className="msg-bubble">
                      {m.body}
                      {m.edited_at && <span className="msg-edited"> (edited)</span>}
                    </div>
                  )}
                  {m.files.length > 0 && (
                    <div className={`msg-files ${m.files.filter((f) => f.isPhoto).length > 1 ? 'multi' : ''}`}>
                      {m.files.map((f) =>
                        f.isPhoto ? (
                          <button key={f.id} className="msg-photo" onClick={() => setViewer(f)} aria-label={`Open photo ${f.name}`}>
                            <img src={f.hasThumb ? `/api/files/${f.id}/thumb?size=preview` : fileUrl(f.id)} alt={f.name} loading="lazy" />
                          </button>
                        ) : (
                          <a key={f.id} className="msg-file" href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer">
                            <FileText size={18} />
                            <span className="truncate">{f.name}</span>
                            <span className="small muted">{fmtBytes(f.size)}</span>
                          </a>
                        ),
                      )}
                    </div>
                  )}
                </div>
                {mine && (
                  <div className="msg-actions">
                    {m.body && (
                      <button className="btn btn-ghost btn-icon btn-sm" onClick={() => setEditing(m)} aria-label="Edit message">
                        <Pencil size={13} />
                      </button>
                    )}
                    <button
                      className="btn btn-ghost btn-icon btn-sm"
                      aria-label="Delete message"
                      onClick={async () => {
                        if (!confirm('Delete this message for everyone?')) return;
                        await del(`/api/messages/${m.id}`).catch((e) => toast(errMsg(e), true));
                        setOlder((o) => o.filter((x) => x.id !== m.id));
                        qc.invalidateQueries({ queryKey: ['thread', id] });
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>

      <Composer
        conversationId={id}
        projectId={c.kind === 'project' ? c.project_id : null}
        onSent={() => {
          atBottom.current = true;
          qc.invalidateQueries({ queryKey: ['thread', id] });
          qc.invalidateQueries({ queryKey: ['conversations'] });
        }}
      />

      {viewer && (
        <Modal title={viewer.name} wide onClose={() => setViewer(null)} footer={<a className="btn" href={fileUrl(viewer.id, true)}><Download size={15} /> Download original</a>}>
          <img src={fileUrl(viewer.id)} alt={viewer.name} style={{ maxWidth: '100%', maxHeight: '70vh', display: 'block', margin: '0 auto' }} />
        </Modal>
      )}
      {editing && (
        <EditMessage
          m={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setOlder([]);
            qc.invalidateQueries({ queryKey: ['thread', id] });
          }}
        />
      )}
      {renaming && (
        <RenameConversation
          id={id}
          current={c.title ?? ''}
          onClose={() => setRenaming(false)}
          onSaved={() => {
            setRenaming(false);
            qc.invalidateQueries({ queryKey: ['thread', id] });
            qc.invalidateQueries({ queryKey: ['conversations'] });
          }}
        />
      )}
    </div>
  );
}

function EditMessage({ m, onClose, onSaved }: { m: Message; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState(m.body);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal
      title="Edit message"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!text.trim()} onClick={() => patch(`/api/messages/${m.id}`, { body: text }).then(onSaved, (e) => setErr(errMsg(e)))}>
            Save
          </button>
        </>
      }
    >
      {err && <div className="alert alert-danger">{err}</div>}
      <textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} maxLength={8000} />
    </Modal>
  );
}

function RenameConversation({ id, current, onClose, onSaved }: { id: string; current: string; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState(current);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal
      title="Rename conversation"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!text.trim()} onClick={() => patch(`/api/messages/conversations/${id}`, { title: text }).then(onSaved, (e) => setErr(errMsg(e)))}>
            Save
          </button>
        </>
      }
    >
      {err && <div className="alert alert-danger">{err}</div>}
      <input className="input" value={text} onChange={(e) => setText(e.target.value)} maxLength={120} />
    </Modal>
  );
}

// ---------------------------------------------------------------- Composer

interface Pending {
  key: string;
  file: File;
  preview: string | null;
}
const IMAGE_RE = /\.(jpe?g|png|webp|heic)$/i;
const ALLOWED_RE = /\.(jpe?g|png|webp|heic|pdf|mp4|mov|txt|docx|xlsx)$/i;

function Composer({ conversationId, projectId, onSent }: { conversationId: string; projectId: string | null; onSent: () => void }) {
  const [text, setText] = useState(() => sessionStorage.getItem(`dgc.draft.${conversationId}`) ?? '');
  const [files, setFiles] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const toast = useToast();
  const photoInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    sessionStorage.setItem(`dgc.draft.${conversationId}`, text);
  }, [text, conversationId]);
  useEffect(() => () => files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  function add(list: FileList | File[] | null) {
    if (!list) return;
    const next: Pending[] = [];
    for (const f of Array.from(list)) {
      if (!ALLOWED_RE.test(f.name)) {
        toast(`${f.name}: only photos, PDFs, videos and Office files can be sent`, true);
        continue;
      }
      next.push({ key: `${f.name}-${f.size}-${Math.random()}`, file: f, preview: IMAGE_RE.test(f.name) && !/heic$/i.test(f.name) ? URL.createObjectURL(f) : null });
    }
    setFiles((cur) => [...cur, ...next].slice(0, 20));
  }

  async function send() {
    if (busy || (!text.trim() && !files.length)) return;
    setBusy(true);
    try {
      const ids: string[] = [];
      for (const [i, p] of files.entries()) {
        setStage(`Uploading ${i + 1} of ${files.length}`);
        const up = await uploadFile(p.file, { purpose: 'attachment', projectId });
        if (p.preview) await attachImagePreviews(up.id, p.file, { thumb: 400, preview: 1600 }).catch(() => {});
        ids.push(up.id);
      }
      setStage('Sending');
      await post(`/api/messages/conversations/${conversationId}/messages`, { body: text, fileIds: ids });
      files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
      setFiles([]);
      setText('');
      sessionStorage.removeItem(`dgc.draft.${conversationId}`);
      onSent();
      area.current?.focus();
    } catch (e) {
      toast(errMsg(e), true);
    }
    setBusy(false);
    setStage('');
  }

  return (
    <div
      className="chat-composer"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        add(e.dataTransfer.files);
      }}
    >
      {files.length > 0 && (
        <div className="composer-files">
          {files.map((f) => (
            <div key={f.key} className="composer-file">
              {f.preview ? <img src={f.preview} alt="" /> : <span className="composer-doc"><FileText size={18} /><span className="truncate">{f.file.name}</span></span>}
              <button className="composer-remove" onClick={() => setFiles(files.filter((x) => x.key !== f.key))} aria-label={`Remove ${f.file.name}`} disabled={busy}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="composer-row">
        <input ref={photoInput} type="file" hidden accept="image/*" multiple onChange={(e) => (add(e.target.files), (e.target.value = ''))} />
        <input ref={fileInput} type="file" hidden multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.mp4,.mov,.txt,.docx,.xlsx" onChange={(e) => (add(e.target.files), (e.target.value = ''))} />
        <button className="btn btn-ghost btn-icon" onClick={() => photoInput.current?.click()} disabled={busy} aria-label="Add photos" title="Add photos (or take one on a phone)">
          <Camera size={18} />
        </button>
        <button className="btn btn-ghost btn-icon" onClick={() => fileInput.current?.click()} disabled={busy} aria-label="Attach a file" title="Attach a PDF or file">
          <Paperclip size={18} />
        </button>
        <textarea
          ref={area}
          className="input composer-input"
          rows={1}
          placeholder="Write a message…"
          value={text}
          maxLength={8000}
          onChange={(e) => setText(e.target.value)}
          onPaste={(e) => {
            const imgs = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
            if (imgs.length) {
              e.preventDefault();
              add(imgs.map((f, i) => new File([f], f.name && f.name !== 'image.png' ? f.name : `pasted-${Date.now()}-${i}.png`, { type: f.type })));
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="btn btn-primary" onClick={send} disabled={busy || (!text.trim() && !files.length)} aria-label="Send">
          <Send size={16} /> <span className="hide-sm">{busy ? stage || 'Sending' : 'Send'}</span>
        </button>
      </div>
      <div className="small muted composer-hint hide-sm">Enter to send · Shift+Enter for a new line · drag photos here or paste a screenshot</div>
      {busy && stage && <Badge tone="info">{stage}</Badge>}
    </div>
  );
}
