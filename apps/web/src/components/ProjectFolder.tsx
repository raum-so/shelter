import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { LoaderCircle } from 'lucide-react';
import type { Project } from '@/types';
import { useI18n } from '@/i18n';
import { projectDomain } from '@/utils/project-list';
import { activePreviewUrl, isFileStorageProject } from '@/utils/project-runtime';
import { projectIdentity } from './ProjectMark';
import { ProjectPin } from './ProjectPin';
import { StatusBadge } from './ui';

export function ProjectFolder({ project, showPreview = false }: { project: Project; showPreview?: boolean }) {
  const { t } = useI18n();
  const { color, Symbol } = projectIdentity(project.id);
  const domain = projectDomain(project);
  const image = activePreviewUrl(project);
  const [unavailable, setUnavailable] = useState<string>();
  const preview = image && image !== unavailable;
  const storage = isFileStorageProject(project);
  const pending = !storage && project.preview?.status === 'pending'
    && project.preview.deploymentId === project.activeDeploymentId;
  const stateLabel = project.status === 'deploying'
    ? project.currentDeployment?.status === 'queued' ? t('Queued', 'Wartet') : t('Building', 'Build läuft')
    : project.status === 'failed' ? t('Failed', 'Fehler')
    : project.status === 'deletion_failed' ? t('Delete failed', 'Löschfehler') : undefined;
  const address = domain?.hostname ?? (storage ? t('File storage', 'Dateiablage') :
    project.repositoryUrl?.replace(/^https?:\/\/(github\.com\/)?/, '') ?? t('No domain yet', 'Noch keine Domain'));
  const hint = useId();
  const name = t('Open {name}', '{name} öffnen', { name: project.name });
  return (
    <div className="project-folder" data-project-color={color} data-expanded={showPreview || undefined}>
      <div className="folder-link">
        <span className="folder-back" aria-hidden="true" />
        <span className="folder-paper" aria-hidden="true" />
        {preview ? (
          <img className="folder-photo" src={image} alt="" loading="lazy" decoding="async" onError={() => setUnavailable(image)} />
        ) : (
          <span className="folder-note" aria-hidden="true"><Symbol strokeWidth={1.6} /></span>
        )}
        <span className="folder-face">
          <span className="folder-state" id={`${hint}-state`}>
            <Symbol aria-hidden="true" strokeWidth={1.8} />
            <StatusBadge plain status={project.status} className="folder-status" label={stateLabel} />
          </span>
          <strong className="min-w-0">
            <Link className="block truncate" to={`/projects/${encodeURIComponent(project.id)}`} aria-label={name} title={name}
              aria-describedby={`${hint}-state ${hint}-address`}>
              {project.name}
            </Link>
          </strong>
          <span className="folder-address" id={`${hint}-address`}>
            {pending ? <><LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
              <span className="truncate">{t('Creating preview', 'Erstelle Vorschau')}</span></> :
              <span className="truncate" title={address}>{address}</span>}
          </span>
        </span>
      </div>
      <ProjectPin project={project} className="folder-pin text-[var(--print)] aria-pressed:text-[var(--print)]" />
    </div>
  );
}
