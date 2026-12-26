import { useExpertMode } from '@/components/ExpertMode';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, ChevronDown, Cloud, Globe2, Plus, RefreshCw, Server, ShieldCheck, TriangleAlert } from 'lucide-react';
import { Link, useOutletContext } from 'react-router-dom';
import { api } from '../api/client';
import { Button, ErrorState, PageIntro, Skeleton, StatusBadge } from '../components/ui';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { ServerSnapshot } from '../components/ServerSnapshot';
import { ProjectMark } from '../components/ProjectMark';
import { ProjectFolder } from '../components/ProjectFolder';
import { pinnedProjects } from '../components/ProjectPin';
import { WorkspaceIcon } from '../components/WorkspaceIcon';
import { matchesProjectFilter } from '../utils/project-list';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '../components/ui/empty';
import type { Deployment, Project, Session } from '../types';
import { formatRelative } from '../utils/format';
import { deploymentSourceLabel } from '../utils/deployment';
import { cn } from '@/lib/utils';
import { useI18n } from '@/i18n';
import { ProductionSafetyAlert } from '../components/ProductionSafetyAlert';

function Welcome({ firstVisit }: { firstVisit: boolean }) {
  const { t, locale } = useI18n();
  const session = useOutletContext<Session | undefined>();
  const firstName = session?.user?.name?.trim().split(/\s+/)[0];
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 5 || hour >= 18 ? t('Good evening', 'Guten Abend')
    : hour < 12 ? t('Good morning', 'Guten Morgen') : t('Good afternoon', 'Guten Tag');
  const date = new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', {
    weekday: 'long', month: 'long', day: 'numeric',
  }).format(now);
  return (
    <header className="welcome">
      <span className="woodland" aria-hidden="true" />
      <p className="flex items-center gap-2 text-[13px] font-medium text-muted-foreground sm:text-sm">
        <span className="welcome-light" aria-hidden="true" />{date}
      </p>
      <h1 className="page-title">
        {firstVisit ? t('Welcome to Shelter.', 'Willkommen bei Shelter.') :
          firstName && firstName.length <= 24 && !firstName.includes('@') ? `${greeting}, ${firstName}.` : `${greeting}.`}
      </h1>
      <p className="welcome-guide mt-2 max-w-[46%] text-sm leading-relaxed text-muted-foreground max-sm:max-w-full">
        {firstVisit
          ? t('Start with your first website. The setup guide walks you through each step.', 'Starte mit deiner ersten Website. Die Einrichtung führt dich Schritt für Schritt ans Ziel.')
          : t('See which sites are online and which projects need your attention.', 'Hier siehst du, welche Websites online sind und wo du etwas tun musst.')}
      </p>
      <div className="welcome-actions">
        <Button size="lg" asChild><Link to="/projects/new">
          <Plus data-icon="inline-start" />{t('New project', 'Neues Projekt')}
        </Link></Button>
        <Button size="lg" asChild variant="outline"><Link to={firstVisit ? '/setup' : '/projects/new?source=upload'}>
          <WorkspaceIcon name={firstVisit ? 'setup' : 'files'} className="size-5" />
          {firstVisit ? t('Setup guide', 'Einrichtung') : <><span className="sm:hidden">{t('Upload', 'Hochladen')}</span><span className="hidden sm:inline">{t('Upload files', 'Dateien hochladen')}</span></>}
        </Link></Button>
      </div>
    </header>
  );
}

function DeploymentRow({ deployment, project }: { deployment: Deployment; project?: Project }) {
  const { t, locale } = useI18n();
  const name = deployment.projectName ?? project?.name ?? t('Unknown project', 'Unbekanntes Projekt');
  const time = deployment.finishedAt ?? deployment.startedAt ?? deployment.createdAt;
  const source = deployment.commitMessage || (project ? deploymentSourceLabel(deployment, project) : deployment.sourceRef);
  const productionIntact = deployment.status === 'failed' && project && matchesProjectFilter(project, 'live')
    && project.activeDeploymentId !== deployment.id;
  const row = <>
    <ProjectMark id={deployment.projectId ?? name} className="size-8 rounded-[.6rem] sm:size-9" />
    <div className="grid min-w-0 flex-1 items-center gap-0.5 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.3fr)] sm:gap-4">
      <strong className="truncate text-sm font-semibold sm:text-[15px]" title={name}>{name}</strong>
      <span className="truncate text-xs text-muted-foreground sm:text-sm" title={source}>{source}</span>
      {productionIntact && <span className="col-span-full text-xs text-success">
        {t('Previous version still live', 'Vorige Version ist weiter live')}
      </span>}
    </div>
    <div className="grid max-w-[42%] justify-items-end gap-1 sm:flex sm:items-center sm:gap-5">
      <StatusBadge status={deployment.status} />
      <time dateTime={time} className="text-right text-xs text-muted-foreground sm:min-w-28 sm:text-[13px]">
        {formatRelative(time, locale)}
      </time>
    </div>
    {deployment.projectId && <ArrowUpRight className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden="true" />}
  </>;
  const style = 'flex min-h-[3.875rem] min-w-0 items-center gap-2.5 py-3 sm:gap-4';
  return (
    <li>
      {deployment.projectId ? (
        <Link to={`/projects/${encodeURIComponent(deployment.projectId)}/deployments/${encodeURIComponent(deployment.id)}`}
          className={cn(style, 'rounded-lg outline-none transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring')}>
          {row}
        </Link>
      ) : <div className={style}>{row}</div>}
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
    <div className="grid gap-8" role="status" aria-label={t('Loading home', 'Startseite wird geladen')}>
      <div className="flex flex-col gap-3 border-b pb-6"><Skeleton className="h-10 w-full max-w-64" /><Skeleton className="h-5 w-full max-w-xl" /></div>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        {[0, 1, 2].map((item) => <Skeleton className="h-36" key={item} />)}
      </div>
      <div className="grid gap-4">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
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
  const [expanded, setExpanded] = useState(false);
  const { expert } = useExpertMode();
  const [showMetrics, setShowMetrics] = useState(expert);
  const pinned = pinnedProjects(data);
  const featured = (pinned.length ? pinned : [...projects].sort((a, b) =>
    new Date(b.updatedAt ?? b.createdAt ?? 0).getTime() - new Date(a.updatedAt ?? a.createdAt ?? 0).getTime()
  )).slice(0, 3);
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
        <PageIntro mark={<WorkspaceIcon name="home" className="size-11 sm:size-13" />} title={t('Home', 'Startseite')} description={t('Check your projects and recent publications.', 'Prüfe deine Projekte und die letzten Veröffentlichungen.')} />
        <ErrorState
          title={t('Home unavailable', 'Startseite nicht erreichbar')}
          message={overview.error instanceof Error ? overview.error.message : t('The overview could not be loaded.', 'Die Übersicht konnte nicht geladen werden.')}
          action={<Button onClick={() => void overview.refetch()}><RefreshCw aria-hidden="true" /> {t('Try again', 'Erneut versuchen')}</Button>}
        />
      </div>
    );
  }

  const attention = workerOnline === false
    ? {
        title: t('Build service offline', 'Veröffentlichen nicht möglich'),
        description: t('New versions have to wait. Sites that are already live keep running.', 'Neue Versionen müssen warten. Bereits veröffentlichte Websites laufen weiter.'),
        to: '/server',
        action: t('Check system', 'System prüfen'),
        destructive: true,
      }
    : failedCount > 0
      ? {
          title: failedCount === 1
            ? t('1 project needs attention', '1 Projekt braucht Aufmerksamkeit')
            : t('{count} projects need attention', '{count} Projekte brauchen Aufmerksamkeit', { count: failedCount }),
          description: t('A build or deletion failed. Open the project to see what happened.', 'Ein Build oder Löschvorgang ist fehlgeschlagen. Öffne das Projekt, um die Ursache zu sehen.'),
          to: '/projects?filter=attention',
          action: t('Check projects', 'Projekte prüfen'),
          destructive: true,
        }
      : !tunnelConfigured
        ? {
            title: t('Set up Cloudflare routing', 'Webadressen mit Cloudflare verbinden'),
            description: t('Connect Cloudflare so your sites can use their own domains.', 'Verbinde Cloudflare, damit deine Websites eigene Domains nutzen können.'),
            to: '/settings/cloudflare',
            action: t('Open Cloudflare', 'Cloudflare öffnen'),
            destructive: false,
          }
        : null;

  return (
    <div className="home-content flex min-w-0 w-full flex-col gap-7 sm:gap-10">
      <div>
        <Welcome firstVisit={!projectCount} />
        {projectCount > 0 && (
          <nav aria-label={t('Project status', 'Projektstatus')} className="welcome-status">
            <Link to="/projects?filter=live">
              <span className="bg-success" aria-hidden="true" />
              {liveCount === 1 ? t('1 project live', '1 Projekt live') : t('{count} projects live', '{count} Projekte live', { count: liveCount })}
            </Link>
            {deployingCount > 0 && <Link to="/projects?filter=deploying">
              <span className="status-pulse bg-info" aria-hidden="true" />
              {deployingCount === 1 ? t('1 active build', '1 Projekt wird vorbereitet') : t('{count} active builds', '{count} Projekte werden vorbereitet', { count: deployingCount })}
            </Link>}
            {failedCount > 0 && <Link to="/projects?filter=attention" className="text-destructive">
              <TriangleAlert className="size-3.5" aria-hidden="true" />
              {t('Needs attention', 'Handlungsbedarf')} ({failedCount})
            </Link>}
          </nav>
        )}
      </div>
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

      {projectCount > 0 ? (
        <>
          <section aria-labelledby="dashboard-projects-title" className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-name" id="dashboard-projects-title">
                {pinned.length ? t('Pinned', 'Angeheftet') : t('My projects', 'Meine Projekte')}
              </h2>
              <Button asChild size="sm" variant="ghost" className="text-muted-foreground">
                <Link to="/projects">
                  {t('All projects', 'Alle Projekte')} <ArrowRight data-icon="inline-end" />
                </Link>
              </Button>
            </div>
            <ul className="home-shelf">
              {featured.map(project => <li key={project.id} className="min-w-0">
                <ProjectFolder project={project} />
              </li>)}
            </ul>
            {pinned.length > 3 && <Button asChild size="sm" variant="ghost">
              <Link to="/projects?filter=pinned">{t('All {count} pinned projects', 'Alle {count} angehefteten Projekte', { count: pinned.length })}<ArrowRight data-icon="inline-end" /></Link>
            </Button>}
          </section>

          <section className="min-w-0" aria-labelledby="deployment-activity-title">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
              <h2 id="deployment-activity-title" className="section-name">{t('Recent publications', 'Letzte Veröffentlichungen')}</h2>
              {deployments.length > 4 && <Button variant="ghost" size="sm" aria-expanded={expanded} aria-controls="recent-deployments"
                onClick={() => setExpanded(current => !current)} className="text-muted-foreground">
                {expanded ? t('Show fewer', 'Weniger') : t('View all', 'Alle anzeigen')}
                <ChevronDown data-icon="inline-end" className={cn(expanded && 'rotate-180')} />
              </Button>}
            </div>
            {deployments.length ? (
              <ul id="recent-deployments" className="divide-y">
                {deployments.slice(0, expanded ? deployments.length : 4).map(deployment =>
                  <DeploymentRow key={deployment.id} deployment={deployment} project={projects.find(p => p.id === deployment.projectId)} />)}
              </ul>
            ) : (
              <p className="py-4 text-sm text-muted-foreground">
                {t('When you publish a version, you’ll see its progress here.', 'Sobald du eine Version veröffentlichst, siehst du hier den Fortschritt.')}
              </p>
            )}
          </section>
        </>
      ) : (
        <Empty className="min-h-64 rounded-2xl border border-dashed bg-card/60 p-6">
          <EmptyHeader>
            <WorkspaceIcon name="projects" className="size-14" />
            <EmptyTitle>{t('Your first website', 'Deine erste Website')}</EmptyTitle>
            <EmptyDescription>{t('Connect GitHub or upload a folder or ZIP file. Shelter will suggest the settings for your project.', 'Verbinde GitHub oder lade einen Ordner oder eine ZIP-Datei hoch. Shelter schlägt dir passende Einstellungen vor.')}</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant="outline"><Link to="/projects/new?source=upload">
              {t('Upload files', 'Dateien hochladen')} <ArrowRight data-icon="inline-end" />
            </Link></Button>
          </EmptyContent>
        </Empty>
      )}

      <details open={expert} className="workspace-health group border-t" onToggle={event => setShowMetrics(event.currentTarget.open)}>
        <summary className="flex min-h-14 cursor-pointer list-none flex-wrap items-center gap-2 rounded-lg py-3 text-sm font-medium text-muted-foreground outline-offset-2 hover:text-foreground [&::-webkit-details-marker]:hidden">
          <WorkspaceIcon name="server" />{t('Server & connections', 'Server & Verbindungen')}
          <span className="ml-auto hidden text-xs font-normal sm:inline">
            {t('Updated at {time}', 'Aktualisiert um {time}', { time: lastUpdate })}
          </span>
          <ChevronDown className="ml-auto size-4 group-open:rotate-180 sm:ml-0" aria-hidden="true" />
        </summary>
        <div className="grid min-w-0 grid-cols-1 items-start gap-5 md:grid-cols-2">
          <section aria-labelledby="system-status-title">
            <Card className="gap-0 overflow-hidden py-0">
              <CardHeader className="flex items-center justify-between gap-2 border-b py-4 sm:px-5">
                <CardTitle><h2 id="system-status-title">{t('System status', 'Systemstatus')}</h2></CardTitle>
                <CardAction><Button variant="ghost" size="icon-sm" loading={overview.isFetching} aria-label={t('Refresh status', 'Status aktualisieren')} onClick={() => void overview.refetch()}>{!overview.isFetching && <RefreshCw />}</Button></CardAction>
              </CardHeader>
              <CardContent className="grid divide-y px-0">
                <SystemRow icon={Globe2} label={t('Project domains', 'Projekt-Domains')} to="/projects?filter=domains" tone="neutral" value={String(domainCount)} />
                <SystemRow icon={Server} to="/server" label={t('Build service', 'Veröffentlichungen')}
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
          {showMetrics && <ServerSnapshot />}
        </div>
      </details>
    </div>
  );
}
