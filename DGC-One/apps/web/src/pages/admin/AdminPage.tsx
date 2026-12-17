import type { Permission } from '@dgc/shared';
import type { ReactElement } from 'react';
import { Navigate, NavLink, Route, Routes } from 'react-router-dom';
import { useAuth } from '../../lib/auth';
import { PageHeader } from '../../components/ui';
import { AuditPage, LoginHistoryPage } from './Audit';
import { DashboardConfigPage } from './DashboardConfig';
import { RolesPage } from './Roles';
import { SettingsPage } from './Settings';
import { SystemPage } from './System';
import { UsersPage } from './Users';

const SECTIONS: { path: string; label: string; perm: Permission; el: ReactElement }[] = [
  { path: 'users', label: 'Accounts', perm: 'admin.users', el: <UsersPage /> },
  { path: 'roles', label: 'Roles & permissions', perm: 'admin.roles', el: <RolesPage /> },
  { path: 'dashboard', label: 'Dashboard sections', perm: 'dashboard.configure', el: <DashboardConfigPage /> },
  { path: 'audit', label: 'Audit log', perm: 'admin.audit', el: <AuditPage /> },
  { path: 'logins', label: 'Login history', perm: 'admin.audit', el: <LoginHistoryPage /> },
  { path: 'settings', label: 'Company settings', perm: 'admin.settings', el: <SettingsPage /> },
  { path: 'system', label: 'System health & backups', perm: 'admin.system', el: <SystemPage /> },
];

export default function AdminPage() {
  const { can } = useAuth();
  const allowed = SECTIONS.filter((s) => can(s.perm));
  if (!allowed.length) return <div className="page"><h1>Not authorized</h1></div>;
  return (
    <div className="page">
      <PageHeader title="Administration" sub="Accounts, permissions, security and company settings" />
      <nav className="tabs">
        {allowed.map((s) => (
          <NavLink key={s.path} to={s.path} className={({ isActive }) => `tab ${isActive ? 'active' : ''}`}>
            {s.label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Navigate to={allowed[0].path} replace />} />
        {allowed.map((s) => (
          <Route key={s.path} path={s.path} element={s.el} />
        ))}
        <Route path="*" element={<Navigate to={allowed[0].path} replace />} />
      </Routes>
    </div>
  );
}
