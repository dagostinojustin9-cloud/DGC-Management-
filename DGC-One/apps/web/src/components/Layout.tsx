import type { Permission } from '@dgc/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Building2,
  CalendarDays,
  ClipboardList,
  Clock,
  HardHat,
  Truck,
  LayoutDashboard,
  MessageSquare,
  FileText,
  Users,
  LogOut,
  Menu,
  Moon,
  Search,
  Settings,
  Shield,
  Sun,
  UserCircle,
  type LucideIcon,
  Sparkles,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { get, post } from '../lib/api';
import { useAuth, useSignOut, useUser } from '../lib/auth';
import { timeAgo } from '../lib/format';
import { currentTheme, setTheme } from '../lib/theme';
import { Avatar } from './ui';
import { useUnreadMessages } from '../lib/messages';
import { BottomNav, ClockChip, NewMenu } from './QuickBar';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  perm?: Permission;
  anyPerm?: Permission[];
  section: string;
  badge?: 'messages';
}

/** Navigation shows only modules that are built and that the user is allowed to use. */
export const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, perm: 'dashboard.view', section: 'Projects' },
  { to: '/projects', label: 'Projects', icon: Building2, section: 'Projects' },
  { to: '/messages', label: 'Messages', icon: MessageSquare, perm: 'messages.use', section: 'Projects', badge: 'messages' },
  { to: '/assistant', label: 'Assistant', icon: Sparkles, perm: 'ai.use', section: 'Projects' },
  { to: '/documents', label: 'Documents', icon: FileText, perm: 'documents.view', section: 'Projects' },
  { to: '/daily-reports', label: 'Daily Reports', icon: ClipboardList, perm: 'daily_reports.view', section: 'Projects' },
  { to: '/safety', label: 'Safety', icon: HardHat, anyPerm: ['safety.view', 'safety.submit'], section: 'Field' },
  { to: '/equipment', label: 'Equipment', icon: Truck, perm: 'equipment.view', section: 'Field' },
  { to: '/schedule', label: 'Crew Schedule', icon: CalendarDays, anyPerm: ['schedule.view', 'timesheets.self'], section: 'Team' },
  { to: '/timesheets', label: 'Timesheets', icon: Clock, anyPerm: ['timesheets.self', 'timesheets.approve'], section: 'Team' },
  { to: '/employees', label: 'Employees', icon: Users, perm: 'employees.view', section: 'Team' },
  {
    to: '/admin',
    label: 'Administration',
    icon: Shield,
    anyPerm: ['admin.users', 'admin.roles', 'admin.audit', 'admin.settings', 'admin.system', 'dashboard.configure'],
    section: 'Company',
  },
];

export function registerNav(items: NavItem[]) {
  for (const i of items) if (!NAV.some((n) => n.to === i.to)) NAV.splice(NAV.length - 1, 0, i);
}

function useOutside(ref: React.RefObject<HTMLElement | null>, onOut: () => void) {
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onOut();
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [ref, onOut]);
}

interface Notif {
  id: string;
  title: string;
  body: string | null;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, () => setOpen(false));
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['notifications'],
    queryFn: () => get<{ items: Notif[]; unread: number }>('/api/notifications'),
    refetchInterval: 60_000,
  });
  const markAll = useMutation({
    mutationFn: () => post('/api/notifications/read'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const unread = q.data?.unread ?? 0;

  // Desktop notifications (Electron or browser) for newly arrived items.
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!q.data) return;
    if (seen.current === null) {
      seen.current = new Set(q.data.items.map((i) => i.id));
      return;
    }
    for (const n of q.data.items) {
      if (!seen.current.has(n.id) && !n.read_at && 'Notification' in window && Notification.permission === 'granted') {
        new Notification(n.title, { body: n.body ?? undefined, icon: '/brand/icon.svg', tag: n.id });
      }
      seen.current.add(n.id);
    }
  }, [q.data]);

  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button className="hbtn" onClick={() => setOpen(!open)} aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}>
        <Bell size={18} />
        {unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="popover" style={{ width: 360 }}>
          <div className="panel-header">
            <h3>Notifications</h3>
            {unread > 0 && (
              <button className="btn btn-sm btn-ghost" onClick={() => markAll.mutate()}>
                Mark all read
              </button>
            )}
          </div>
          <div style={{ maxHeight: 400, overflowY: 'auto' }}>
            {!q.data?.items.length && <div className="empty small">You have no notifications.</div>}
            <ul className="list">
              {q.data?.items.map((n) => (
                <li
                  key={n.id}
                  className="link"
                  onClick={() => {
                    setOpen(false);
                    if (!n.read_at) post('/api/notifications/read', { ids: [n.id] }).then(() => qc.invalidateQueries({ queryKey: ['notifications'] }));
                    if (n.link) nav(n.link);
                  }}
                  style={{ background: n.read_at ? undefined : 'var(--brand-tint)' }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: n.read_at ? 400 : 600 }}>{n.title}</div>
                    {n.body && <div className="small muted truncate">{n.body}</div>}
                    <div className="small muted">{timeAgo(n.created_at)}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
          {'Notification' in window && Notification.permission === 'default' && (
            <div className="panel-footer" style={{ justifyContent: 'flex-start' }}>
              <button className="btn btn-sm" onClick={() => Notification.requestPermission()}>
                Enable desktop notifications
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const user = useUser();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutside(ref, () => setOpen(false));
  const signOut = useSignOut();
  const nav = useNavigate();
  const [theme, setT] = useState(currentTheme());
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button className="hbtn" onClick={() => setOpen(!open)} aria-label="Account menu">
        <Avatar name={user.name} url={user.photoUrl} />
        <span className="hide-sm" style={{ fontWeight: 500 }}>
          {user.name}
        </span>
      </button>
      {open && (
        <div className="popover">
          <div style={{ padding: '12px 14px' }}>
            <div style={{ fontWeight: 600 }}>{user.name}</div>
            <div className="small muted">{user.email}</div>
            <div className="small muted">{user.role.name}</div>
          </div>
          <hr />
          <button
            className="menu-item"
            onClick={() => {
              setOpen(false);
              nav('/account');
            }}
          >
            <UserCircle size={16} /> My account & security
          </button>
          <button
            className="menu-item"
            onClick={() => {
              const t = theme === 'dark' ? 'light' : 'dark';
              setTheme(t);
              setT(t);
            }}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />} {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          <hr />
          <button
            className="menu-item"
            onClick={async () => {
              await signOut();
              nav('/');
            }}
          >
            <LogOut size={16} /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}

export function Layout({ children }: { children?: ReactNode }) {
  const { can } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  useEffect(() => setNavOpen(false), [loc.pathname]);

  const items = NAV.filter((n) => (!n.perm || can(n.perm)) && (!n.anyPerm || n.anyPerm.some(can)));
  const unreadQ = useUnreadMessages(can('messages.use'));
  const unreadMessages = unreadQ.data?.unread ?? 0;
  const sections = [...new Set(items.map((i) => i.section))];

  return (
    <div className={`shell ${navOpen ? 'nav-open' : ''}`}>
      <header className="header">
        <button className="hbtn menu-toggle" onClick={() => setNavOpen(!navOpen)} aria-label="Open menu">
          <Menu size={20} />
        </button>
        <a className="header-brand" href="/" onClick={(e) => (e.preventDefault(), nav('/'))}>
          <img src="/brand/logo-light.svg" alt="D'Agostino General Contractors" />
        </a>
        <span className="header-app">DGC One</span>
        <form
          className="header-search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (q.trim()) nav(`/search?q=${encodeURIComponent(q.trim())}`);
          }}
        >
          <Search size={15} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search projects, people…" aria-label="Search" />
        </form>
        <div className="header-actions">
          <ClockChip />
          <NewMenu />
          <Notifications />
          {can('admin.settings') && (
            <button className="hbtn hide-sm" onClick={() => nav('/admin/settings')} aria-label="Company settings">
              <Settings size={18} />
            </button>
          )}
          <UserMenu />
        </div>
      </header>
      <nav className="sidebar" aria-label="Main">
        {sections.map((s) => (
          <div key={s}>
            <div className="nav-section">{s}</div>
            {items
              .filter((i) => i.section === s)
              .map((i) => (
                <NavLink key={i.to} to={i.to} end={i.to === '/'} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                  <i.icon size={17} /> {i.label}
                  {i.badge === 'messages' && unreadMessages > 0 && <span className="nav-badge" aria-label={`${unreadMessages} unread`}>{unreadMessages > 99 ? '99+' : unreadMessages}</span>}
                </NavLink>
              ))}
          </div>
        ))}
      </nav>
      <main className="main" id="main">
        {children ?? <Outlet />}
      </main>
      <BottomNav unread={unreadMessages} onMenu={() => setNavOpen(true)} />
    </div>
  );
}
