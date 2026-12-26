import type { Project } from '@/types';
import { projectRuntimeSearchTerms } from './project-runtime';

export const projectFilters = ['all', 'pinned', 'live', 'deploying', 'domains', 'attention'] as const;
export type ProjectFilter = typeof projectFilters[number];

export function projectDomain(project: Project) {
  return project.domains?.find(domain => domain.isPrimary)
    ?? project.domains?.find(domain => domain.status === 'active' && !domain.redirectToDomainId)
    ?? project.domains?.[0];
}

export function matchesProjectFilter(project: Project, filter: ProjectFilter, pinned: readonly string[] = []): boolean {
  switch (filter) {
    case 'all': return true;
    case 'pinned': return pinned.includes(project.id);
    case 'domains': return Boolean(project.domains?.length);
    case 'deploying': return project.status === 'deploying';
    case 'live': return Boolean(project.activeDeploymentId && !project.deletionStatus);
    case 'attention':
      // A newer failed build can coexist with a healthy production version.
      return project.status === 'failed' || project.status === 'deletion_failed'
        || (project.currentDeployment ?? project.deployments?.[0])?.status === 'failed';
  }
}

export function matchesProjectQuery(project: Project, query: string): boolean {
  const searchable = [
    project.name, project.repositoryUrl, project.framework, project.buildType,
    ...projectRuntimeSearchTerms(project), project.currentDeployment?.runtimeKind,
    ...(project.deployments ?? []).map(deployment => deployment.runtimeKind),
    project.status, ...(project.domains ?? []).map(domain => domain.hostname),
  ].filter(Boolean).join(' ').toLowerCase();
  return searchable.includes(query.trim().toLowerCase());
}
