import { TechnicalDetails, useExpertMode } from '@/components/ExpertMode';
import { Help } from '@/components/Help';
import { WorkspaceIcon } from '@/components/WorkspaceIcon';
import { WorkerActivity } from '@/components/WorkerActivity';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ResourceHistoryChart } from '@/components/services/ResourceHistoryChart';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Box,
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  CircleX,
  Cloud,
  Cpu,
  HardDrive,
  MemoryStick,
  Network,
  RefreshCw,
  Timer,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../api/client';
import { Button, ErrorState, PageIntro, Skeleton } from '../components/ui';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card';
import { Progress } from '../components/ui/progress';
import { Separator } from '../components/ui/separator';
import { cn } from '../lib/utils';
import type {
  ServerHealthId,
  ServerHealthStatus,
  ServerMetricsCurrent,
  ServerMetricsRange,
  ServerMetricsResponse,
} from '../types';
import { formatRelative } from '../utils/format';
import {
  clampPercent,
  formatByteRate,
  formatBytes,
  formatMetricPercent,
  formatUptime,
  healthFromPercent,
  serverMetricsRanges,
} from '../utils/server-metrics';
import { useI18n } from '../i18n';

const healthIcons: Record<ServerHealthId, LucideIcon> = {
  collector: Activity,
  worker: Workflow,
  docker: Box,
  cpu: Cpu,
  memory: MemoryStick,
  storage: HardDrive,
  traefik: Network,
  cloudflared: Cloud,
};

function healthLabel(status: ServerHealthStatus, t: ReturnType<typeof useI18n>['t']) {
  if (status === 'healthy') return t('Healthy', 'In Ordnung');
  if (status === 'warning') return t('Warning', 'Warnung');
  if (status === 'critical') return t('Critical', 'Kritisch');
  return t('Unknown', 'Unbekannt');
}

function HealthGlyph({ status }: { status: ServerHealthStatus }) {
  if (status === 'healthy') return <CheckCircle2 className="size-4 text-success" aria-hidden="true" />;
  if (status === 'warning') return <CircleAlert className="size-4 text-warning" aria-hidden="true" />;
  if (status === 'critical') return <CircleX className="size-4 text-destructive" aria-hidden="true" />;
  return <CircleDashed className="size-4 text-muted-foreground" aria-hidden="true" />;
}

function statusBadge(status: ServerMetricsResponse['status'], t: ReturnType<typeof useI18n>['t']) {
  const labels = {
    healthy: t('All systems operational', 'Alle Systeme betriebsbereit'),
    warning: t('Attention recommended', 'Prüfung empfohlen'),
    critical: t('Action required', 'Handlung erforderlich'),
    collecting: t('Collecting metrics', 'Metriken werden gesammelt'),
  } as const;
  const dot = status === 'healthy'
    ? 'bg-success'
    : status === 'warning'
      ? 'bg-warning'
      : status === 'critical'
        ? 'bg-destructive'
        : 'bg-muted-foreground';
  return (
    <Badge variant={status === 'critical' ? 'destructive' : 'outline'} className="h-8 gap-2 px-3 shadow-none">
      <span className={cn('size-1.5 rounded-full', dot, status === 'collecting' && 'status-pulse')} aria-hidden="true" />
      {labels[status]}
    </Badge>
  );
}

function ResourceMetricCard({
  help,
  label,
  value,
  detail,
  icon: Icon,
  percent,
  status,
}: {
  help: string;
  label: string;
  value: string;
  detail: string;
  icon: LucideIcon;
  percent: number;
  status: ServerHealthStatus;
}) {
  const bounded = clampPercent(percent);
  const { t } = useI18n();
  const alert = status === 'critical' || status === 'warning';
  return (
    <Card size="sm" className="gap-3 sm:py-4">
      <CardHeader className="gap-1 sm:px-4">
        <CardDescription className="flex min-w-0 items-center gap-1 text-xs [overflow-wrap:anywhere] sm:text-sm">
          <Icon className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />
          {label}<Help topic={label} text={help} />
        </CardDescription>
        <CardTitle variant="metric" className="mt-1 text-2xl sm:text-3xl">{value}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 sm:px-4">
        <Progress
          value={bounded}
          aria-label={label}
          className={cn(
            status === 'warning' && '[&_[data-slot=progress-indicator]]:bg-warning',
            status === 'critical' && '[&_[data-slot=progress-indicator]]:bg-destructive',
          )}
        />
        <p className="text-xs leading-relaxed tabular-nums text-muted-foreground">{detail}</p>
        {alert && (
          <span className="flex items-center gap-1.5 text-xs">
            <HealthGlyph status={status} />
            {healthLabel(status, t)}
          </span>
        )}
      </CardContent>
    </Card>
  );
}

function serviceStateLabel(state: string, t: ReturnType<typeof useI18n>['t']) {
  const normalized = state.toLowerCase();
  if (normalized === 'running' || normalized === 'online') return t('Running', 'Läuft');
  if (normalized === 'restarting') return t('Restarting', 'Startet neu');
  if (normalized === 'exited' || normalized === 'dead' || normalized === 'stopped' || normalized === 'offline') return t('Stopped', 'Gestoppt');
  if (normalized === 'not_configured') return t('Not configured', 'Nicht eingerichtet');
  if (normalized === 'missing') return t('Not found', 'Nicht gefunden');
  return t('Unknown', 'Unbekannt');
}

function healthCopy(expert: boolean, id: ServerHealthId, current: ServerMetricsCurrent, sampledAt: string | null, t: ReturnType<typeof useI18n>['t'], locale: 'en' | 'de') {
  const labels: Record<ServerHealthId, string> = {
    collector: t('Measurements', 'Messwerte'),
    worker: t('Publishing', 'Veröffentlichungen'),
    docker: expert ? 'Docker Engine' : t('App service', 'Betrieb der Apps'),
    cpu: 'CPU',
    memory: t('Memory', 'Arbeitsspeicher'),
    storage: t('Shelter storage', 'Shelter-Speicher'),
    traefik: expert ? 'Traefik' : t('Web traffic', 'Webanfragen'),
    cloudflared: expert ? 'Cloudflare Tunnel' : t('Cloudflare connection', 'Cloudflare-Verbindung'),
  };
  const details: Record<ServerHealthId, string> = {
    collector: sampledAt ? t('Updated {time}', 'Aktualisiert {time}', { time: formatRelative(sampledAt, locale) }) : t('Waiting for the first sample', 'Wartet auf den ersten Messpunkt'),
    worker: t('Prepares, checks and starts new versions', 'Bereitet neue Versionen vor, prüft und startet sie'),
    docker: !expert ? t('Starts and runs your apps', 'Startet deine Apps und hält sie in Betrieb') : current.runtime.dockerVersion ? `Docker ${current.runtime.dockerVersion}` : t('Engine information unavailable', 'Engine-Information nicht verfügbar'),
    cpu: t('{value} utilization across {cores} cores', '{value} Auslastung auf {cores} Kernen', { value: formatMetricPercent(current.cpu.usagePercent, locale), cores: current.cpu.logicalCores }),
    memory: t('{used} of {total} used', '{used} von {total} verwendet', { used: formatBytes(current.memory.usedBytes, locale), total: formatBytes(current.memory.totalBytes, locale) }),
    storage: t('{used} of {total} used', '{used} von {total} verwendet', { used: formatBytes(current.storage.usedBytes, locale), total: formatBytes(current.storage.totalBytes, locale) }),
    traefik: t('{state} · incoming traffic', '{state} · leitet Besuche zur richtigen App', { state: serviceStateLabel(current.runtime.services.traefik, t) }),
    cloudflared: current.runtime.tunnelConfigured
      ? t('{state} · outbound tunnel', '{state} · verbindet den Server mit Cloudflare', { state: serviceStateLabel(current.runtime.services.cloudflared, t) })
      : t('Tunnel is not configured', 'Tunnel ist nicht eingerichtet'),
  };
  return { label: labels[id], detail: details[id] };
}

function ServerMetricsSkeleton() {
  return (
    <div className="grid gap-8">
      <div className="flex flex-col gap-3 border-b pb-6"><Skeleton className="h-4 w-24" /><Skeleton className="h-10 w-72" /><Skeleton className="h-4 w-full max-w-xl" /></div>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <Skeleton className="h-36" key={index} />)}</div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(20rem,0.75fr)]"><Skeleton className="h-[27rem]" /><Skeleton className="h-[27rem]" /></div>
    </div>
  );
}

export function ServerMetricsPage() {
  const { expert } = useExpertMode();
  const { t, locale } = useI18n();
  const [range, setRange] = useState<ServerMetricsRange>('1h');
  const metrics = useQuery({
    queryKey: ['server-metrics', range],
    queryFn: () => api.serverMetrics(range),
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    refetchInterval: (query) => Math.max(10_000, (query.state.data?.intervalSeconds ?? 15) * 1_000),
    refetchIntervalInBackground: false,
    retry: 1,
  });

  if (metrics.isLoading) return <ServerMetricsSkeleton />;
  if (metrics.isError && !metrics.data) {
    return (
      <div className="grid gap-8">
        <PageIntro mark={<WorkspaceIcon name="server" className="size-11 sm:size-13" />} title={t('Server', 'Server')} description={t('Live resource usage and Shelter services on this VPS.', 'Prüfe, wie stark der Server ausgelastet ist und welche Dienste laufen.')} />
        <ErrorState
          title={t('Server metrics are unavailable', 'Servermetriken sind nicht erreichbar')}
          message={metrics.error instanceof Error ? metrics.error.message : t('The metrics endpoint could not be loaded.', 'Der Metrik-Endpunkt konnte nicht geladen werden.')}
          action={<Button onClick={() => metrics.refetch()}><RefreshCw aria-hidden="true" /> {t('Try again', 'Erneut versuchen')}</Button>}
        />
      </div>
    );
  }

  const data = metrics.data;
  if (!data) return null;
  const current = data.current;
  const healthById = new Map(data.health.map((item) => [item.id, item.status]));
  const load = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div className="flex min-w-0 w-full flex-col gap-6">
      <PageIntro
        mark={<WorkspaceIcon name="server" className="size-11 sm:size-13" />}
        title={t('Server', 'Server')}
        description={t('See how much room is left for your projects and whether services are running.', 'Prüfe, wie viel Platz deine Projekte noch haben und ob alle Dienste laufen.')}
        actions={(
          <>
            {statusBadge(data.status, t)}
            <Button variant="outline" onClick={() => metrics.refetch()} disabled={metrics.isFetching}>
              <RefreshCw className={cn(metrics.isFetching && 'animate-spin')} aria-hidden="true" />
              {t('Refresh', 'Aktualisieren')}
            </Button>
          </>
        )}
      />

      {metrics.isError && (
        <Alert variant="destructive">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>{t('The latest refresh failed', 'Die letzte Aktualisierung ist fehlgeschlagen')}</AlertTitle>
          <AlertDescription>{t('The previous snapshot remains visible and may be outdated.', 'Der vorherige Messpunkt bleibt sichtbar und kann veraltet sein.')}</AlertDescription>
        </Alert>
      )}

      {!current && data.operations && <WorkerActivity summary={data.operations} />}
      {!current ? (
        data.operations?.connected === false ? null : <Alert>
          <Activity className="animate-pulse" aria-hidden="true" />
          <AlertTitle>{t('Collecting the first measurements', 'Erste Messwerte werden erfasst')}</AlertTitle>
          <AlertDescription>{t('Shelter is preparing the first server snapshot. This usually takes less than a minute.', 'Shelter bereitet den ersten Server-Messpunkt vor. Das dauert normalerweise weniger als eine Minute.')}</AlertDescription>
        </Alert>
      ) : (
        <>
          <section className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4" aria-label={t('Current resource usage', 'Aktuelle Ressourcennutzung')}>
            <ResourceMetricCard
              label="CPU"
              help={t('This shows how busy the processor is. A short spike while publishing is normal. Sustained high usage can slow your sites down.', 'Hier siehst du, wie stark der Prozessor arbeitet. Ein kurzer Anstieg beim Veröffentlichen ist normal. Dauerhaft hohe Werte können Websites verlangsamen.')}
              value={formatMetricPercent(current.cpu.usagePercent, locale)}
              detail={t('{cores} logical cores', '{cores} logische Kerne', { cores: current.cpu.logicalCores })}
              icon={Cpu}
              percent={current.cpu.usagePercent}
              status={healthById.get('cpu') ?? healthFromPercent(current.cpu.usagePercent)}
            />
            <ResourceMetricCard
              label={t('Memory', 'Arbeitsspeicher')}
              help={t('Running apps need memory (RAM). If very little is free, a new app or model may have to wait.', 'Laufende Apps brauchen Arbeitsspeicher (RAM). Bleibt zu wenig frei, kann eine neue App oder ein Modell eventuell nicht starten.')}
              value={formatMetricPercent(current.memory.usagePercent, locale)}
              detail={t('{used} of {total} used', '{used} von {total} verwendet', { used: formatBytes(current.memory.usedBytes, locale), total: formatBytes(current.memory.totalBytes, locale) })}
              icon={MemoryStick}
              percent={current.memory.usagePercent}
              status={healthById.get('memory') ?? healthFromPercent(current.memory.usagePercent)}
            />
            <ResourceMetricCard
              label={t('Shelter storage', 'Speicherplatz')}
              help={t('Files, databases and local backups take up space on disk. Keep room for new versions and backups.', 'Dateien, Datenbanken und lokale Sicherungen belegen Platz auf der Festplatte. Lass Platz für neue Versionen und Sicherungen.')}
              value={formatMetricPercent(current.storage.usagePercent, locale)}
              detail={t('{used} of {total} used', '{used} von {total} verwendet', { used: formatBytes(current.storage.usedBytes, locale), total: formatBytes(current.storage.totalBytes, locale) })}
              icon={HardDrive}
              percent={current.storage.usagePercent}
              status={healthById.get('storage') ?? healthFromPercent(current.storage.usagePercent)}
            />
            <ResourceMetricCard
              label={t('Load · 1 min', 'Last · 1 Min.')}
              help={t('Average number of tasks running or waiting over one minute. Compare it with the number of processor cores.', 'So viele Aufgaben liefen oder warteten in der letzten Minute im Schnitt. Vergleiche den Wert mit der Zahl der Prozessorkerne.')}
              value={load.format(current.cpu.loadAverage.one)}
              detail={`5 min ${load.format(current.cpu.loadAverage.five)} · 15 min ${load.format(current.cpu.loadAverage.fifteen)}`}
              icon={Activity}
              percent={(current.cpu.loadAverage.one / Math.max(1, current.cpu.logicalCores)) * 100}
              status={current.cpu.loadAverage.one >= current.cpu.logicalCores * 1.5 ? 'critical' : current.cpu.loadAverage.one >= current.cpu.logicalCores ? 'warning' : 'healthy'}
            />
          </section>

          {data.operations && <WorkerActivity summary={data.operations} />}
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(20rem,0.75fr)]">
            <section className="min-w-0" aria-labelledby="resource-history-title">
              <Card className="h-full gap-0 py-0">
                <CardHeader className="gap-y-1 border-b py-5 sm:px-6">
                  <CardTitle><h2 id="resource-history-title">{t('Resource history', 'Auslastung im Verlauf')}</h2></CardTitle>
                  <CardDescription>{t('Select a point to inspect interval averages.', 'Wähle einen Messpunkt für die Mittelwerte.')}</CardDescription>
                  <CardAction className="mt-2 sm:mt-0">
                    <div className="grid grid-cols-3 rounded-md border bg-muted/20 p-0.5" role="group" aria-label={t('History range', 'Zeitraum')}>
                      {serverMetricsRanges.map((candidate) => (
                        <Button
                          key={candidate}
                          variant={range === candidate ? 'secondary' : 'ghost'}
                          size="sm"
                          className="h-8 px-2.5 text-xs"
                          aria-pressed={range === candidate}
                          onClick={() => setRange(candidate)}
                        >
                          {candidate}
                        </Button>
                      ))}
                    </div>
                  </CardAction>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col justify-center p-4 sm:p-6" aria-busy={metrics.isPlaceholderData}>
                  {metrics.isPlaceholderData
                    ? <Skeleton className="h-[28rem]" />
                    : <ResourceHistoryChart key={range} history={data.history} range={range} intervalSeconds={data.intervalSeconds} />}
                </CardContent>
              </Card>
            </section>

            <section className="min-w-0" aria-labelledby="system-health-title">
              <Card className="h-full gap-0 py-0">
                <CardHeader className="border-b py-5">
                  <CardTitle><h2 id="system-health-title">{t('System health', 'Systemzustand')}</h2></CardTitle>
                  <CardDescription>{t('Check each service that keeps your sites running.', 'Hier siehst du, ob die Dienste für deine Websites funktionieren.')}</CardDescription>
                </CardHeader>
                <CardContent className="divide-y p-0">
                  {data.health.map((item) => {
                    const Icon = healthIcons[item.id];
                    const copy = healthCopy(expert, item.id, current, data.sampledAt, t, locale);
                    return (
                      <div className="flex min-w-0 items-center gap-2 px-4 py-3.5" key={item.id}>
                        <span className="grid size-7 shrink-0 place-items-center text-muted-foreground"><Icon className="size-3.5" aria-hidden="true" /></span>
                        <div className="min-w-0 flex-1">
                          <strong className="block text-sm font-medium [overflow-wrap:anywhere]">{copy.label}</strong>
                          <span className="block text-xs text-muted-foreground">{copy.detail}</span>
                        </div>
                        <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium"><HealthGlyph status={item.status} /> <span>{healthLabel(item.status, t)}</span></span>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            </section>
          </div>

          <TechnicalDetails title={t('Traffic, activity and server details', 'Datenverkehr, Aktivität und Serverdetails')} className="border-t pt-2">
          <section className="grid gap-6 md:grid-cols-2 xl:grid-cols-3" aria-label={t('Server details', 'Serverdetails')}>
            <Card className="gap-0 py-0">
              <CardHeader className="border-b py-5">
                <CardTitle>{t('Hosted applications', 'Gehostete Anwendungen')}</CardTitle>
                <CardDescription>{t('Usage by managed containers.', 'Nutzung durch verwaltete Container.')}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 p-5">
                <div className="flex items-center justify-between gap-4"><span className="text-sm text-muted-foreground">{t('Containers running', 'Laufende Container')}</span><strong className="tabular-nums">{current.runtime.runningManagedContainers} / {current.runtime.managedContainers}</strong></div>
                <Separator />
                <div className="flex items-center justify-between gap-4"><span className="text-sm text-muted-foreground">{t('Application CPU', 'Anwendungs-CPU')}</span><strong className="tabular-nums">{formatMetricPercent(current.runtime.applicationCpuUsagePercent, locale)}</strong></div>
                <div className="flex items-center justify-between gap-4"><span className="text-sm text-muted-foreground">{t('Application memory', 'Anwendungs-RAM')}</span><strong className="text-right tabular-nums">{formatBytes(current.runtime.applicationMemoryUsedBytes, locale)}{current.runtime.applicationMemoryLimitBytes > 0 ? ` / ${formatBytes(current.runtime.applicationMemoryLimitBytes, locale)}` : ''}</strong></div>
                <div className="flex items-center justify-between gap-4"><span className="text-sm text-muted-foreground">Docker Engine</span><strong className="text-right text-sm">{current.runtime.dockerAvailable ? `v${current.runtime.dockerVersion ?? '—'}` : t('Unavailable', 'Nicht erreichbar')}</strong></div>
              </CardContent>
            </Card>

            <Card className="gap-0 py-0">
              <CardHeader className="border-b py-5">
                <CardTitle>{t('Application traffic', 'Anwendungs-Traffic')}</CardTitle>
                <CardDescription>{t('Network and disk activity.', 'Netzwerk- und Datenträgeraktivität.')}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 p-5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border bg-muted/15 p-3"><ArrowDown className="size-4 text-muted-foreground" aria-hidden="true" /><span className="mt-3 block text-xs text-muted-foreground">{t('Receive now', 'Empfang aktuell')}</span><strong className="mt-1 block text-lg tabular-nums">{formatByteRate(current.runtime.applicationNetworkReceiveBytesPerSecond, locale)}</strong></div>
                  <div className="rounded-lg border bg-muted/15 p-3"><ArrowUp className="size-4 text-muted-foreground" aria-hidden="true" /><span className="mt-3 block text-xs text-muted-foreground">{t('Send now', 'Versand aktuell')}</span><strong className="mt-1 block text-lg tabular-nums">{formatByteRate(current.runtime.applicationNetworkTransmitBytesPerSecond, locale)}</strong></div>
                </div>
                <div className="flex items-center justify-between gap-4"><span className="text-sm text-muted-foreground">{t('Network total', 'Netzwerk gesamt')}</span><strong className="text-right text-sm tabular-nums">↓ {formatBytes(current.runtime.applicationNetworkReceivedBytes, locale)} · ↑ {formatBytes(current.runtime.applicationNetworkTransmittedBytes, locale)}</strong></div>
                <div className="flex items-center justify-between gap-4"><span className="text-sm text-muted-foreground">Block I/O</span><strong className="text-right text-sm tabular-nums">↓ {formatBytes(current.runtime.applicationBlockReadBytes, locale)} · ↑ {formatBytes(current.runtime.applicationBlockWriteBytes, locale)}</strong></div>
              </CardContent>
            </Card>

            <Card className="gap-0 py-0 md:col-span-2 xl:col-span-1">
              <CardHeader className="border-b py-5">
                <CardTitle>{t('Deployment activity', 'Deployment-Aktivität')}</CardTitle>
                <CardDescription>{t('Projects, build queue and results.', 'Projekte, Warteschlange und Ergebnisse.')}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 p-5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg border bg-muted/15 p-3"><span className="text-xs text-muted-foreground">{t('Live projects', 'Live-Projekte')}</span><strong className="mt-2 block text-2xl tabular-nums">{data.activity.liveProjects}<span className="text-sm font-normal text-muted-foreground"> / {data.activity.projects}</span></strong></div>
                  <div className="rounded-lg border bg-muted/15 p-3"><span className="text-xs text-muted-foreground">Domains</span><strong className="mt-2 block text-2xl tabular-nums">{data.activity.domains}</strong></div>
                </div>
                <div className="flex items-center justify-between gap-4"><span className="text-sm text-muted-foreground">{t('Queued / active', 'Wartend / aktiv')}</span><strong className="tabular-nums">{data.activity.deployments.queued} / {data.activity.deployments.active}</strong></div>
                <div className="flex items-center justify-between gap-4"><span className="text-sm text-muted-foreground">{t('Ready / failed (24h)', 'Bereit / fehlgeschlagen (24h)')}</span><strong className="tabular-nums">{data.activity.deployments.readyLast24Hours} / {data.activity.deployments.failedLast24Hours}</strong></div>
              </CardContent>
            </Card>
          </section>

          <section aria-labelledby="node-details-title">
            <Card className="gap-0 py-0">
              <CardHeader className="gap-y-1 border-b py-5 sm:px-6">
                <CardTitle><h2 id="node-details-title">{t('Node details', 'Angaben zum Server')}</h2></CardTitle>
                <CardDescription>{t('Identity, operating system, uptime, and maintenance context.', 'Hier findest du das Betriebssystem und Angaben zur letzten Wartung.')}</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-x-8 gap-y-5 p-5 sm:grid-cols-2 sm:p-6 xl:grid-cols-4">
                {[
                  [t('Node', 'Servername'), current.host.name],
                  [t('Operating system', 'Betriebssystem'), current.host.operatingSystem],
                  [t('Kernel / architecture', 'Kernel / Architektur'), `${current.host.kernel} · ${current.host.architecture}`],
                  [t('Uptime', 'Laufzeit'), formatUptime(current.host.uptimeSeconds, locale)],
                  [t('Available memory', 'Verfügbarer RAM'), formatBytes(current.memory.availableBytes, locale)],
                  [t('Swap used', 'Verwendeter Swap'), current.memory.swapTotalBytes > 0 ? `${formatBytes(current.memory.swapUsedBytes, locale)} / ${formatBytes(current.memory.swapTotalBytes, locale)}` : t('No swap configured', 'Kein Swap eingerichtet')],
                  [t('Storage available', 'Speicher verfügbar'), formatBytes(current.storage.availableBytes, locale)],
                  [t('Last storage cleanup', 'Letzte Speicherbereinigung'), current.runtime.lastStorageMaintenanceAt ? formatRelative(current.runtime.lastStorageMaintenanceAt, locale) : t('Not recorded yet', 'Noch nicht erfasst')],
                ].map(([label, value]) => (
                  <div className="min-w-0" key={label}>
                    <span className="block text-xs text-muted-foreground">{label}</span>
                    <strong className="mt-1 block truncate text-sm font-medium" title={value}>{value}</strong>
                  </div>
                ))}
              </CardContent>
            </Card>
          </section>

          </TechnicalDetails>

          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Timer className="size-3.5" aria-hidden="true" />
            {data.sampledAt
              ? t('Last sample {time} · refreshes every {seconds} seconds', 'Letzter Messpunkt {time} · Aktualisierung alle {seconds} Sekunden', { time: formatRelative(data.sampledAt, locale), seconds: data.intervalSeconds })
              : t('Waiting for the first sample.', 'Wartet auf den ersten Messpunkt.')}
          </p>
        </>
      )}
    </div>
  );
}
