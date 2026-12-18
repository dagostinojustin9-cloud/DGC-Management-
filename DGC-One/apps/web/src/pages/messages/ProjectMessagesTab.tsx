import type { ProjectDetail } from '../projects/ProjectPage';
import { ProjectMessages } from './MessagesPage';

export default function ProjectMessagesTab({ data }: { data: ProjectDetail }) {
  return <ProjectMessages projectId={data.project.id} />;
}
