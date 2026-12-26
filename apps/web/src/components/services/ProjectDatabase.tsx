import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Plus } from 'lucide-react';
import { api } from '@/api/client';
import type { SupabaseConnection } from '@/api/supabase-types';
import { useI18n, type Translate } from '@/i18n';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { ProjectServiceRow } from './ProjectServiceRow';
import { canReviewAppUpdate, SupabaseConnections } from './SupabaseConnections';

function connectionLabel(link: SupabaseConnection, t: Translate) {
  switch (link.delivery?.phase) {
    case 'preparing': return t('Connecting', 'Wird verbunden');
    case 'deploying': return t('Updating app', 'App wird aktualisiert');
    case 'checking': return t('Testing', 'Wird geprüft');
  }
  if (canReviewAppUpdate(link)) return t('Update app', 'App aktualisieren');
  if (link.status === 'needs_update' || link.status === 'error') return t('Review connection', 'Verbindung prüfen');
  if (link.status === 'ready') {
    if (link.suggestedSiteUrl) return t('Review address', 'Adresse prüfen');
    if (!link.verification?.ok) return t('Check connection', 'Verbindung prüfen');
    return t('Connected', 'Verbunden');
  }
  return t('View connection', 'Verbindung ansehen');
}

export function ProjectDatabase({ project }: { project: { id: string; name: string } }) {
  const { t } = useI18n();
  const catalog = useQuery({
    queryKey: ['supabase-connections'],
    queryFn: api.supabaseConnections,
    retry: 1,
    refetchInterval: (query) => query.state.data?.connections.some((link) =>
      link.projectId === project.id && ['preparing', 'deploying', 'checking'].includes(link.delivery?.phase ?? ''),
    ) ? 2500 : 10000,
  });
  if (catalog.isSuccess && !catalog.data.projects.some((p) => p.id === project.id)) return null;
  const link = catalog.data?.connections.find((c) => c.projectId === project.id);
  const busy = ['preparing', 'deploying', 'checking'].includes(link?.delivery?.phase ?? '');
  return (
    <Dialog>
      <ProjectServiceRow service="database" query={catalog} name={link?.instanceName}>
        <DialogTrigger asChild>
          <Button size="sm" variant={link ? 'ghost' : 'outline'}>
            {link ? (
              <>
                {busy && <Spinner aria-hidden="true" />}
                {connectionLabel(link, t)}
                <ChevronRight data-icon="inline-end" />
              </>
            ) : (
              <>
                <Plus data-icon="inline-start" />
                {t('Add database', 'Datenbank hinzufügen')}
              </>
            )}
          </Button>
        </DialogTrigger>
      </ProjectServiceRow>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {link ? t('App connection', 'App-Verbindung') : t('Add database', 'Datenbank hinzufügen')}
          </DialogTitle>
          <DialogDescription className="break-all">{project.name}</DialogDescription>
        </DialogHeader>
        <SupabaseConnections
          project={{ id: project.id, name: project.name }}
          startOpen={!link}
          updateInstance={link && !busy && canReviewAppUpdate(link) ? link.instanceId : undefined}
        />
      </DialogContent>
    </Dialog>
  );
}
