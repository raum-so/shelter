import { Link } from 'react-router-dom';
import { ArrowRight, ChevronRight, Plus } from 'lucide-react';
import type { ManagedModel } from '@/api/model-types';
import type { Project } from '@/types';
import { useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { ProjectServiceRow, type ServiceQuery } from './ProjectServiceRow';
import { busyJob, modelReady, taskName } from './ModelList';

export function acceptsModel(app: Project) {
  if (!app.activeDeploymentId || app.buildType === 'static') return false;
  const live =
    app.deployments?.find((deployment) => deployment.id === app.activeDeploymentId) ?? app.currentDeployment;
  return !!live?.runtimeKind && ['node', 'next', 'dockerfile'].includes(live.runtimeKind);
}

export function ProjectModel({ app, models, query }: { app: Project; models: ManagedModel[]; query?: ServiceQuery }) {
  const { t } = useI18n();
  const linked = models.find((model) => model.bindings.some((binding) => binding.projectId === app.id));
  if (!linked && !acceptsModel(app)) return null;
  const available = models.filter(
    (model) => modelReady(model) && !busyJob(model.job) && model.bindings.length < 8,
  );
  const target = (id: string) => '/services/models/' + id + '?tab=apps&project=' + encodeURIComponent(app.id);
  const add = (
    <Link to={'/services/models/new?project=' + encodeURIComponent(app.id)}>
      <Plus data-icon="inline-start" />
      {t('Add AI', 'KI hinzufügen')}
    </Link>
  );
  const name = (model: ManagedModel) => (model.active ?? model.desired).repository;
  return (
    <ProjectServiceRow service="model" query={query} name={linked ? name(linked) : undefined}>
      {linked ? (
        <Button asChild size="sm" variant="ghost">
          <Link to={target(linked.id)}>
            {modelReady(linked) ? t('Manage', 'Verwalten') : t('View model', 'Modell ansehen')}
            <ChevronRight data-icon="inline-end" />
          </Link>
        </Button>
      ) : available.length ? (
        <Dialog>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline">
              <Plus data-icon="inline-start" />
              {t('Add AI', 'KI hinzufügen')}
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>{t('Choose a model', 'Modell auswählen')}</DialogTitle>
              <DialogDescription className="break-all">{app.name}</DialogDescription>
            </DialogHeader>
            <ul className="min-w-0 divide-y rounded-lg border">
              {available.map((model) => (
                <li key={model.id}>
                  <Link
                    to={target(model.id)}
                    className="flex items-center justify-between gap-3 p-4 text-sm hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="grid min-w-0 gap-1">
                      <span className="font-medium [overflow-wrap:anywhere]">{name(model)}</span>
                      <span className="text-muted-foreground">{taskName(model.desired.task, t)}</span>
                    </div>
                    <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
            <Button asChild className="w-fit" size="sm" variant="outline">
              {add}
            </Button>
          </DialogContent>
        </Dialog>
      ) : (
        <Button asChild size="sm" variant="outline">
          {add}
        </Button>
      )}
    </ProjectServiceRow>
  );
}
