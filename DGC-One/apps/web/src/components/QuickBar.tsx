import { useQuery } from '@tanstack/react-query';
import { Building2, ClipboardList, Clock, LayoutDashboard, Menu, MessageSquare, Plus, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { get } from '../lib/api';
import { useAuth } from '../lib/auth';

interface ClockStatus {
  open: { clock_in: string; break_started_at: string | null; project_name?: string | null } | null;
}

function hm(from: string): string {
  const mins = Math.max(0, Math.floor((Date.now() - Date.parse(from)) / 60_000));
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
}

/** Header chip: shows whether you're on the clock and for how long; one tap opens your time card. */
export function ClockChip() {
  const { can } = useAuth();
  const nav = useNavigate();
  const enabled = can('timesheets.self');
  const q = useQuery({ queryKey: ['clock-status'], queryFn: () => get<ClockStatus>('/api/workforce/timesheets/me'), enabled, refetchInterval: 60_000, staleTime: 30_000 });
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!enabled || !q.data) return null;
  const open = q.data.open;
  if (!open) {
    return (
      <button className="clock-chip off hide-sm" onClick={() => nav('/timesheets')} title="You're off the clock. Open your time card to clock in.">
        <Clock size={14} /> Clock in
      </button>
    );
  }
  const onBreak = !!open.break_started_at;
  return (
    <button className={`clock-chip ${onBreak ? 'break' : 'on'}`} onClick={() => nav('/timesheets')} title={onBreak ? 'On break — open your time card' : `On the clock${open.project_name ? ` at ${open.project_name}` : ''} — open your time card`}>
      <span className="dot" /> {onBreak ? 'On break' : hm(open.clock_in)}
    </button>
  );
}

/** Header "New" menu: shortcuts to the things people start most often. Every item opens a real page or dialog. */
export function NewMenu() {
  const { can } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const items = [
    can('messages.use') && { label: 'Message someone', icon: MessageSquare, to: '/messages?new=1' },
    can('daily_reports.submit') && { label: 'Daily report', icon: ClipboardList, to: '/daily-reports' },
    can('timesheets.self') && { label: 'Clock in or out', icon: Clock, to: '/timesheets' },
    can('ai.use') && { label: 'Ask the assistant', icon: Sparkles, to: '/assistant' },
    can('projects.create') && { label: 'New project', icon: Building2, to: '/projects?new=1' },
  ].filter(Boolean) as { label: string; icon: typeof Plus; to: string }[];
  if (!items.length) return null;
  return (
    <div className="new-menu" ref={ref}>
      <button className="hbtn new-btn" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label="Start something new">
        <Plus size={18} /> <span className="hide-sm">New</span>
      </button>
      {open && (
        <div className="popover" role="menu">
          {items.map((i) => (
            <button
              key={i.label}
              role="menuitem"
              className="menu-item"
              onClick={() => {
                setOpen(false);
                nav(i.to);
              }}
            >
              <i.icon size={16} /> {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Phone-only bottom bar for the screens people use most in the field. */
export function BottomNav({ unread, onMenu }: { unread: number; onMenu: () => void }) {
  const { can } = useAuth();
  const { pathname } = useLocation();
  // Screens with their own typing box at the bottom (an open conversation, the assistant) get the full height.
  const hidden = /^\/messages\/[^/]+/.test(pathname) || /^\/projects\/[^/]+\/messages\/[^/]+/.test(pathname) || pathname.startsWith('/assistant');
  const items = [
    { to: '/', label: 'Home', icon: LayoutDashboard, show: can('dashboard.view') },
    { to: '/projects', label: 'Projects', icon: Building2, show: true },
    { to: '/messages', label: 'Messages', icon: MessageSquare, show: can('messages.use'), badge: unread },
    { to: '/timesheets', label: 'Time', icon: Clock, show: can('timesheets.self') },
  ].filter((i) => i.show);
  if (hidden) return null;
  return (
    <nav className="bottom-nav" aria-label="Quick">
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} end={i.to === '/'} className={({ isActive }) => `bottom-link ${isActive ? 'active' : ''}`}>
          <span className="bottom-icon">
            <i.icon size={20} />
            {!!i.badge && <span className="bottom-badge">{i.badge > 99 ? '99+' : i.badge}</span>}
          </span>
          {i.label}
        </NavLink>
      ))}
      <button className="bottom-link" onClick={onMenu}>
        <span className="bottom-icon">
          <Menu size={20} />
        </span>
        More
      </button>
    </nav>
  );
}
