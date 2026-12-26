import { createContext, useContext } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pin } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/api/client';
import type { Overview, Project } from '@/types';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { Button } from './ui';

// Absence means the overview hasn't loaded or the server doesn't support pins yet.
export const ProjectPins = createContext<readonly string[] | undefined>(undefined);

export function pinnedProjects(overview?: Overview) {
  const byId = new Map(overview?.projects?.map(project => [project.id, project]));
  return (overview?.pinnedProjectIds ?? []).flatMap(id => byId.get(id) ?? []);
}

export function ProjectPin({ project, className }: { project: Project; className?: string }) {
  const ids = useContext(ProjectPins);
  const { t } = useI18n();
  const client = useQueryClient();
  const pinned = ids?.includes(project.id);
  const toggle = useMutation({
    scope: { id: 'workspace-pins' },
    mutationFn: (next: boolean) => api.setProjectPin(project.id, next),
    onSuccess: async ({ pinnedProjectIds }, next) => {
      await client.cancelQueries({ queryKey: ['overview'] });
      client.setQueryData<Overview>(['overview'], current => current && { ...current, pinnedProjectIds });
      toast.success(next ? t('Pinned to home', 'Auf der Startseite angeheftet') : t('Project unpinned', 'Projekt gelöst'));
      void client.invalidateQueries({ queryKey: ['overview'] });
    },
    onError: () => toast.error(t('Could not update pinned projects.', 'Angeheftete Projekte konnten nicht aktualisiert werden.')),
  });
  if (!ids) return null;
  const title = pinned
    ? t('Unpin {name}', '{name} lösen', { name: project.name })
    : t('Pin {name} to home', '{name} auf der Startseite anheften', { name: project.name });
  return (
    <Button type="button" variant="ghost" size="icon" title={title} aria-label={title} aria-pressed={pinned}
      className={cn('text-muted-foreground aria-pressed:text-primary', className)}
      onClick={() => toggle.mutate(!pinned)} loading={toggle.isPending}>
      {!toggle.isPending && <Pin aria-hidden="true" className={cn('size-4', pinned && 'fill-current')} />}
    </Button>
  );
}
