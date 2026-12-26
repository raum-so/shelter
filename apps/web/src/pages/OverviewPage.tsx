import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Cloud,
  FolderKanban,
  GitBranch,
  Globe2,
  Plus,
  RefreshCw,
  Rocket,
  Server,
  ShieldCheck,
  TriangleAlert,
  Upload,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { Button, ErrorState, PageIntro, Skeleton, StatusBadge } from '../components/ui';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { ServerSnapshot } from '../components/ServerSnapshot';
import { ProjectMark } from '../components/ProjectMark';
import { matchesProjectFilter, projectDomain } from '../utils/project-list';
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '../components/ui/card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '../components/ui/empty';
import type { Deployment, Project } from '../types';
import { formatDuration, formatRelative } from '../utils/format';
import { deploymentSourceLabel } from '../utils/deployment';
import { isFileStorageProject } from '../utils/project-runtime';
import { cn } from '@/lib/utils';
import { useI18n } from '@/i18n';
import { ProductionSafetyAlert } from '../components/ProductionSafetyAlert';

function MetricCard({ icon: Icon, label, value, to, tone }: {
  icon: typeof FolderKanban;
  label: string;
  value: number;
  to: string;
  tone: 'primary' | 'success' | 'info' | 'destructive';
}) {
  return (
    <Link
      to={to} data-tone={tone}
      className="metric-card group grid min-w-0 content-start gap-3 p-4 outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:p-5 lg:px-6"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="metric-icon"><Icon className="size-[1.125rem]" aria-hidden="true" /></span>
        <ArrowUpRight aria-hidden="true" className="size-4 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className={cn('text-3xl leading-tight font-semibold tracking-[-0.04em] tabular-nums', tone === 'destructive' && 'text-destructive')}>{value}</span>
        <span className="text-[13px] font-medium text-muted-foreground [overflow-wrap:anywhere]">{label}</span>
      </div>
    </Link>
  );
}

function ProjectActivityRow({ project }: { project: Project }) {
  const { t, locale } = useI18n();
  const domain = projectDomain(project);
  const source = project.repositoryUrl?.replace(/^https?:\/\/(github\.com\/)?/, '') ??
    (isFileStorageProject(project) ? t('File storage', 'Dateiablage') : t('Direct upload', 'Direkt-Upload'));
  return (
    <li>
      <Link to={`/projects/${project.id}`} className="group flex min-w-0 items-center gap-3 px-4 py-4 outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-6">
        <ProjectMark id={project.id} />
        <div className="min-w-0 flex-1">
          <strong className="block truncate font-semibold" title={project.name}>{project.name}</strong>
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={source}>
            {project.sourceType === 'git' ? <GitBranch className="size-3.5 shrink-0" aria-hidden="true" /> : <Upload className="size-3.5 shrink-0" aria-hidden="true" />}
            <span className="truncate">{source}</span>
          </span>
        </div>
        <span className="hidden w-[28%] truncate text-[13px] text-muted-foreground sm:block" title={domain?.hostname}>
          {domain?.hostname ?? t('No domain yet', 'Noch keine Domain')}
        </span>
        <div className="grid max-w-[43%] justify-items-end gap-1 sm:w-32">
          <StatusBadge status={project.status} />
          {project.updatedAt && <span className="text-xs text-muted-foreground">{formatRelative(project.updatedAt, locale)}</span>}
        </div>
        <ArrowRight className="hidden size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 sm:block" aria-hidden="true" />
      </Link>
    </li>
  );
}

function DeploymentRow({ deployment, projects }: { deployment: Deployment; projects: Project[] }) {
  const { t, locale } = useI18n();
  const project = projects.find((candidate) => candidate.id === deployment.projectId);
  const projectName = deployment.projectName ?? project?.name ?? t('Unknown project', 'Unbekanntes Projekt');
  const time = deployment.finishedAt ?? deployment.startedAt ?? deployment.createdAt;
  const source = deployment.commitMessage || (project ? deploymentSourceLabel(deployment, project) : deployment.sourceRef ?? deployment.id);
  const row = (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <strong className="truncate font-medium">{projectName}</strong>
          {deployment.commitSha && <span className="hidden font-mono text-xs text-muted-foreground sm:block">{deployment.commitSha.slice(0, 7)}</span>}
        </div>
        <span className="mt-1 block truncate text-xs text-muted-foreground" title={source}>{source}</span>
      </div>
      <div className="grid max-w-[48%] justify-items-end gap-1 sm:flex sm:max-w-[62%] sm:items-center sm:gap-4">
        <StatusBadge status={deployment.status} />
        <span className="text-right text-xs text-muted-foreground sm:min-w-24">
          <span className="block">{formatRelative(time, locale)}</span>
          {deployment.durationSeconds != null && <span className="mt-1 hidden font-mono sm:block">{formatDuration(deployment.durationSeconds)}</span>}
        </span>
      </div>
      {deployment.projectId && <ArrowUpRight className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden="true" />}
    </>
  );
  const rowClass = 'flex min-w-0 items-center gap-3 px-4 py-4 sm:px-6';
  return (
    <li>
      {deployment.projectId ? (
        <Link to={`/projects/${deployment.projectId}/deployments/${deployment.id}`}
          className={cn(rowClass, 'outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset')}>
          {row}
        </Link>
      ) : <div className={rowClass}>{row}</div>}
    </li>
  );
}

function SystemRow({ icon: Icon, label, value, tone, to }: {
  icon: typeof Cloud;
  label: string;
  value: string;
  tone: 'success' | 'destructive' | 'warning' | 'neutral';
  to: string;
}) {
  const tones = { success: 'bg-success', destructive: 'bg-destructive', warning: 'bg-warning', neutral: 'bg-muted-foreground' };
  return (
    <Link to={to} className="flex items-center justify-between gap-2 px-4 py-4 text-[13px] outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5">
      <span className="flex min-w-0 items-center gap-2 font-medium [overflow-wrap:anywhere]"><Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />{label}</span>
      <span className="flex max-w-[48%] items-center gap-1.5 text-right text-xs text-muted-foreground"><span className={cn('size-1.5 shrink-0 rounded-full', tones[tone])} aria-hidden="true" />{value}</span>
    </Link>
  );
}

function DashboardSkeleton() {
  const { t } = useI18n();
  return (
    <div className="grid gap-8" role="status" aria-label={t('Loading dashboard', 'Dashboard wird geladen')}>
      <div className="flex flex-col gap-3 border-b pb-6"><Skeleton className="h-10 w-full max-w-64" /><Skeleton className="h-5 w-full max-w-xl" /></div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {[0, 1, 2, 3].map((item) => <Skeleton className="h-36" key={item} />)}
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(19rem,0.75fr)]">
        <Skeleton className="h-[27rem]" />
        <Skeleton className="h-[27rem]" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

export function OverviewPage() {
  const { t, locale } = useI18n();
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: api.overview,
    staleTime: 20_000,
    refetchInterval: 30_000,
  });

  const data = overview.data;
  const projects = data?.projects ?? [];
  const recentProjects = useMemo(() => [...projects]
    .sort((left, right) => new Date(right.updatedAt ?? right.createdAt ?? 0).getTime()
      - new Date(left.updatedAt ?? left.createdAt ?? 0).getTime())
    .slice(0, 5), [projects]);
  const deployments = data?.recentDeployments ?? [];
  const stats = data?.stats;
  const projectCount = stats?.projects ?? projects.length;
  const liveCount = stats?.running ?? projects.filter(project => matchesProjectFilter(project, 'live')).length;
  const domainCount = stats?.domains ?? projects.reduce((sum, project) => sum + (project.domains?.length ?? 0), 0);
  const deployingCount = stats?.deploying ?? projects.filter(project => matchesProjectFilter(project, 'deploying')).length;
  const failedCount = stats?.failed ?? stats?.failedDeployments
    ?? projects.filter(project => matchesProjectFilter(project, 'attention')).length;
  const workerOnline = data?.system?.workerOnline;
  const tunnelConfigured = Boolean(data?.system?.tunnelConfigured || data?.cloudflare?.configured || data?.cloudflare?.connected);
  const accessProtection = data?.system?.accessProtection;
  const lastUpdate = new Date(overview.dataUpdatedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

  if (overview.isLoading && !data) return <DashboardSkeleton />;

  if (overview.isError && !data) {
    return (
      <div className="grid gap-8">
        <PageIntro title="Dashboard" description={t('The current state of your projects, deployments, and infrastructure.', 'Der aktuelle Zustand deiner Projekte, Deployments und Infrastruktur.')} />
        <ErrorState
          title={t('Dashboard unavailable', 'Dashboard nicht erreichbar')}
          message={overview.error instanceof Error ? overview.error.message : t('The overview could not be loaded.', 'Die Übersicht konnte nicht geladen werden.')}
          action={<Button onClick={() => void overview.refetch()}><RefreshCw aria-hidden="true" /> {t('Try again', 'Erneut versuchen')}</Button>}
        />
      </div>
    );
  }

  const attention = workerOnline === false
    ? {
        title: t('Deployment worker offline', 'Deployment-Worker offline'),
        description: t('New builds are not being processed. Published projects remain available.', 'Neue Builds werden momentan nicht verarbeitet. Bereits veröffentlichte Projekte bleiben erreichbar.'),
        to: '/server',
        action: t('Check system', 'System prüfen'),
        destructive: true,
      }
    : failedCount > 0
      ? {
          title: failedCount === 1
            ? t('1 project needs attention', '1 Projekt braucht Aufmerksamkeit')
            : t('{count} projects need attention', '{count} Projekte brauchen Aufmerksamkeit', { count: failedCount }),
          description: t('A build or deletion failed. Check the latest logs.', 'Ein Build oder Löschvorgang ist fehlgeschlagen. Prüfe die letzten Logs.'),
          to: '/projects?filter=attention',
          action: t('Check projects', 'Projekte prüfen'),
          destructive: true,
        }
      : !tunnelConfigured
        ? {
            title: t('Set up Cloudflare routing', 'Cloudflare Routing einrichten'),
            description: t('Connect a Zero Trust tunnel so projects can be reached on their own domains.', 'Verbinde einen Zero-Trust-Tunnel, damit Projekte über eigene Domains erreichbar werden.'),
            to: '/settings/cloudflare',
            action: t('Open Cloudflare', 'Cloudflare öffnen'),
            destructive: false,
          }
        : null;

  return (
    <div className="flex w-full flex-col gap-5">
      <PageIntro
        title="Dashboard"
        description={<span className="inline-flex items-center gap-2 text-[13px]">
          <RefreshCw className={cn('size-3.5', overview.isFetching && 'animate-spin')} aria-hidden="true" />
          {t('Updated at {time}', 'Aktualisiert um {time}', { time: lastUpdate })}
        </span>}
        actions={<Button asChild size="lg"><Link to="/projects/new"><Plus data-icon="inline-start" />{t('New project', 'Neues Projekt')}</Link></Button>}
      />

      {overview.isError && data && (
        <Alert className="border-warning/40 bg-warning/10 text-warning">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>{t('The overview may be out of date', 'Die Übersicht ist möglicherweise nicht aktuell')}</AlertTitle>
          <AlertDescription className="text-warning/80">{t('Shelter is showing the last available data.', 'Shelter zeigt die zuletzt verfügbaren Daten.')}</AlertDescription>
          <div className="col-span-full mt-2 sm:col-start-2">
            <Button variant="outline" size="sm" onClick={() => void overview.refetch()}><RefreshCw aria-hidden="true" /> {t('Reload', 'Neu laden')}</Button>
          </div>
        </Alert>
      )}

      <ProductionSafetyAlert accessProtection={accessProtection} />

      {attention && (projectCount > 0 || attention.destructive) && (
        <Alert variant={attention.destructive ? 'destructive' : 'default'} className="items-center p-4 sm:has-[>svg]:grid-cols-[auto_minmax(0,1fr)_auto]">
          {attention.destructive ? <TriangleAlert aria-hidden="true" /> : <Cloud aria-hidden="true" />}
          <AlertTitle>{attention.title}</AlertTitle>
          <AlertDescription className="sm:col-start-2">{attention.description}</AlertDescription>
          <div className="col-span-full mt-2 sm:col-span-1 sm:col-start-3 sm:row-span-2 sm:row-start-1 sm:mt-0">
            <Button variant="outline" size="sm" asChild>
              <Link to={attention.to}>{attention.action} <ArrowRight data-icon="inline-end" /></Link>
            </Button>
          </div>
        </Alert>
      )}

      {projectCount > 0 && (
        <section aria-label={t('Metrics', 'Kennzahlen')} className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border shadow-panel md:grid-cols-4">
          <MetricCard icon={FolderKanban} label={projectCount === 1 ? t('Project', 'Projekt') : t('Projects', 'Projekte')} value={projectCount} to="/projects" tone="primary" />
          <MetricCard icon={Rocket} label={t('In production', 'In Produktion')} value={liveCount} to="/projects?filter=live" tone="success" />
          <MetricCard icon={Globe2} label={domainCount === 1 ? 'Domain' : 'Domains'} value={domainCount} to="/projects?filter=domains" tone="info" />
          <MetricCard icon={Activity} label={t('Needs attention', 'Handlungsbedarf')} value={failedCount} to="/projects?filter=attention" tone={failedCount > 0 ? 'destructive' : 'primary'} />
        </section>
      )}

      <div className="grid min-w-0 grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(21rem,0.5fr)]">
        <div className="grid min-w-0 grid-cols-1 gap-5">
          <section className="min-w-0" aria-labelledby="dashboard-projects-title">
            <Card className="overflow-hidden gap-0 py-0">
              <CardHeader className="flex items-center justify-between gap-2 border-b py-4">
                <CardTitle><h2 id="dashboard-projects-title">{projectCount ? t('Recent projects', 'Aktuelle Projekte') : t('Welcome to Shelter', 'Willkommen bei Shelter')}</h2></CardTitle>
                {projectCount > 0 && <CardAction><Button asChild variant="ghost" size="sm"><Link to="/projects">{t('View all', 'Alle anzeigen')} <ArrowRight data-icon="inline-end" /></Link></Button></CardAction>}
              </CardHeader>
              <CardContent className="p-0">
                {recentProjects.length > 0 ? (
                  <ul className="divide-y">{recentProjects.map((project) => <ProjectActivityRow project={project} key={project.id} />)}</ul>
                ) : (
                  <Empty className="workspace-pattern min-h-72 rounded-none p-6">
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><FolderKanban aria-hidden="true" /></EmptyMedia>
                      <EmptyTitle>{t('No projects yet', 'Noch keine Projekte')}</EmptyTitle>
                      <EmptyDescription>{t('Create your first project from Git or upload files, a folder or a ZIP archive.', 'Lege dein erstes Projekt mit Git an oder lade Dateien, einen Ordner oder ein ZIP-Archiv hoch.')}</EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent className="flex-row flex-wrap justify-center">
                      <Button asChild><Link to="/projects/new">{t('Create project', 'Projekt anlegen')} <ArrowRight data-icon="inline-end" /></Link></Button>
                      <Button asChild variant="outline"><Link to="/setup">{t('Setup guide', 'Einrichtung')}</Link></Button>
                    </EmptyContent>
                  </Empty>
                )}
              </CardContent>
            </Card>
          </section>

          {projectCount > 0 && <section className="min-w-0" aria-labelledby="deployment-activity-title">
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b py-4">
                <CardTitle><h2 id="deployment-activity-title">{t('Recent deployments', 'Letzte Deployments')}</h2></CardTitle>
                {deployingCount > 0 && <Button asChild size="sm" variant="ghost"><Link to="/projects?filter=deploying">
                  <Activity data-icon="inline-start" className="text-info" />{deployingCount === 1 ? t('1 active build', '1 Build aktiv') : t('{count} active builds', '{count} Builds aktiv', { count: deployingCount })}
                </Link></Button>}
              </CardHeader>
              <CardContent className="p-0">
                {deployments.length > 0 ? (
                  <ul className="divide-y">{deployments.slice(0, 6).map((deployment) => <DeploymentRow deployment={deployment} projects={projects} key={deployment.id} />)}</ul>
                ) : (
                  <Empty className="min-h-44 rounded-none p-6">
                    <EmptyHeader>
                      <EmptyMedia variant="icon"><Activity aria-hidden="true" /></EmptyMedia>
                      <EmptyTitle>{t('No deployment activity yet', 'Noch keine Deployment-Aktivität')}</EmptyTitle>
                      <EmptyDescription>{t('A project’s build history appears here after you create it.', 'Sobald du ein Projekt anlegst, erscheint sein Build-Verlauf hier.')}</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                )}
              </CardContent>
            </Card>
          </section>}
        </div>

        <div className="grid min-w-0 grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-1">
          <section aria-labelledby="system-status-title">
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="flex items-center justify-between gap-2 border-b py-4 sm:px-5">
                <CardTitle><h2 id="system-status-title">{t('System status', 'Systemstatus')}</h2></CardTitle>
                <CardAction><Button variant="ghost" size="icon-sm" loading={overview.isFetching} aria-label={t('Refresh status', 'Status aktualisieren')} onClick={() => void overview.refetch()}>{!overview.isFetching && <RefreshCw />}</Button></CardAction>
              </CardHeader>
              <CardContent className="grid divide-y px-0">
                <SystemRow icon={Server} to="/server" label={t('Deployment worker', 'Deployment-Worker')}
                  tone={workerOnline == null ? 'neutral' : workerOnline ? 'success' : 'destructive'}
                  value={workerOnline == null ? t('Unknown', 'Unbekannt') : workerOnline ? 'Online' : 'Offline'} />
                <SystemRow icon={Cloud} label="Cloudflare Tunnel" to="/settings/cloudflare"
                  tone={tunnelConfigured ? 'success' : 'warning'} value={tunnelConfigured ? t('Configured', 'Eingerichtet') : t('Pending', 'Offen')} />
                <SystemRow icon={ShieldCheck} label="Cloudflare Access" to="/settings/cloudflare"
                  tone={accessProtection?.status === 'confirmed_by_admin' ? 'success' : accessProtection?.status === 'action_required' ? 'destructive' : 'neutral'}
                  value={accessProtection?.status === 'confirmed_by_admin'
                    ? t('Admin confirmed', 'Manuell bestätigt')
                    : accessProtection?.status === 'action_required'
                      ? t('Action required', 'Handlung nötig')
                      : t('Not applicable', 'Nicht anwendbar')} />
              </CardContent>
            </Card>
          </section>
          <ServerSnapshot />
        </div>
      </div>
    </div>
  );
}
