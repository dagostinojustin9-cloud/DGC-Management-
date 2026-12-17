import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { get } from '../lib/api';
import { Empty, Loading, PageHeader, Panel } from '../components/ui';
import type { ProjectRow } from './projects/ProjectsPage';

export default function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  const nav = useNavigate();
  const projects = useQuery({ queryKey: ['search-projects', q], queryFn: () => get<{ items: ProjectRow[] }>(`/api/projects?status=all&q=${encodeURIComponent(q)}`), enabled: !!q });
  const people = useQuery({ queryKey: ['search-people', q], queryFn: () => get<{ items: { id: string; name: string; title: string | null }[] }>(`/api/directory/people?q=${encodeURIComponent(q)}`), enabled: !!q });
  return (
    <div className="page">
      <PageHeader title={`Search results for “${q}”`} />
      <div className="grid grid-2">
        <Panel title="Projects" flush>
          {projects.isLoading ? <Loading /> : !projects.data?.items.length ? <Empty title="No matching projects" /> : (
            <ul className="list">{projects.data.items.map((p) => (
              <li key={p.id} className="link" onClick={() => nav(`/projects/${p.id}`)}><div><div style={{ fontWeight: 500 }}>{p.name}</div><div className="small muted">{[p.number, p.city].filter(Boolean).join(' · ')}</div></div></li>
            ))}</ul>
          )}
        </Panel>
        <Panel title="People" flush>
          {people.isLoading ? <Loading /> : !people.data?.items.length ? <Empty title="No matching people" /> : (
            <ul className="list">{people.data.items.map((p) => (
              <li key={p.id}><div><div style={{ fontWeight: 500 }}>{p.name}</div><div className="small muted">{p.title}</div></div></li>
            ))}</ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
