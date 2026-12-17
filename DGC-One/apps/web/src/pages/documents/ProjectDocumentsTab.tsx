import type { ProjectDetail } from '../projects/ProjectPage';
import { DocumentLibrary } from './DocumentLibrary';

export default function ProjectDocumentsTab({ data }: { data: ProjectDetail }) {
  return <DocumentLibrary projectId={data.project.id} />;
}
