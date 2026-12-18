import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import { useAuth } from './lib/auth';
import { ForcedPasswordPage, LoginPage, MfaEnrollRequiredPage, MfaVerifyPage } from './pages/Auth';
import { DashboardPage } from './pages/Dashboard';

const ProjectsPage = lazy(() => import('./pages/projects/ProjectsPage'));
const ProjectPage = lazy(() => import('./pages/projects/ProjectPage'));
const AdminPage = lazy(() => import('./pages/admin/AdminPage'));
const AccountPage = lazy(() => import('./pages/Account'));
const DocumentsPage = lazy(() => import('./pages/documents/DocumentsPage'));
const EmployeesPage = lazy(() => import('./pages/employees/EmployeesPage'));
const PendingRevisionsPage = lazy(() => import('./pages/drawings/DrawingsTab').then((m) => ({ default: m.PendingRevisionsPage })));
const SearchPage = lazy(() => import('./pages/Search'));
const AssistantPage = lazy(() => import('./pages/assistant/AssistantPage'));
const EquipmentPage = lazy(() => import('./pages/equipment/EquipmentPage'));
const SchedulePage = lazy(() => import('./pages/workforce/SchedulePage'));
const TimesheetsPage = lazy(() => import('./pages/workforce/TimesheetsPage'));
const SafetyPage = lazy(() => import('./pages/safety/SafetyPage'));
const DailyReportsPage = lazy(() => import('./pages/dailyReports/DailyReportsPage'));
const MessagesPage = lazy(() => import('./pages/messages/MessagesPage'));

function NotFound() {
  return (
    <div className="page">
      <h1>Page not found</h1>
      <p className="muted">The page you requested does not exist or you do not have access to it.</p>
    </div>
  );
}

export function App() {
  const { me, loading } = useAuth();
  if (loading) return <Loading />;
  if (!me) {
    return (
      <Routes>
        <Route path="*" element={<LoginPage />} />
      </Routes>
    );
  }
  if (me.mfaPending) return <MfaVerifyPage />;
  if (me.mfaEnrollmentRequired) return <MfaEnrollRequiredPage />;
  if (me.mustChangePassword) return <ForcedPasswordPage />;

  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route element={<Layout />}>
          <Route index element={<DashboardPage />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="projects/:id/*" element={<ProjectPage />} />
          <Route path="admin/*" element={<AdminPage />} />
          <Route path="documents/*" element={<DocumentsPage />} />
          <Route path="drawings/pending" element={<PendingRevisionsPage />} />
          <Route path="employees/*" element={<EmployeesPage />} />
          <Route path="equipment/*" element={<EquipmentPage />} />
          <Route path="schedule/*" element={<SchedulePage />} />
          <Route path="timesheets/*" element={<TimesheetsPage />} />
          <Route path="safety/*" element={<SafetyPage />} />
          <Route path="daily-reports" element={<DailyReportsPage />} />
          <Route path="messages/*" element={<MessagesPage />} />
          <Route path="assistant" element={<AssistantPage />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
