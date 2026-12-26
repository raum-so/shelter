import { isFileStorageProject } from '../utils/project-runtime';
import { useExpertMode } from '@/components/ExpertMode';
import { Help } from '@/components/Help';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  Box,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  Cpu,
  Download,
  HardDrive,
  HeartPulse,
  MemoryStick,
  Pause,
  Play,
  RefreshCw,
  Search,
  TerminalSquare,
  Timer,
  type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, streamRuntimeLogs } from '../api/client';
import { useI18n } from '../i18n';
import { cn } from '../lib/utils';
import type {
  Project,
  ProjectObservabilityCurrent,
  ProjectObservabilityHistoryPoint,
  ProjectObservabilityRange,
  ProjectObservabilityResponse,
  ProjectObservabilityWarning,
  RuntimeLog,
} from '../types';
import { formatDate, formatRelative } from '../utils/format';
import {
  buildMetricChartPath,
  clampPercent,
  formatByteRate,
  formatBytes,
  formatMetricPercent,
  formatUptime,
} from '../utils/server-metrics';
import { Button, ErrorState, Skeleton } from './ui';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Badge } from './ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from './ui/empty';
import { Input } from './ui/input';
import { Progress } from './ui/progress';

const ranges: ProjectObservabilityRange[] = ['15m', '1h', '6h', '24h', '48h'];
const LOG_VIEW_LIMIT = 500;

function statusCopy(status: ProjectObservabilityResponse['status'], t: ReturnType<typeof useI18n>['t']) {
  if (status === 'healthy') return t('The app is running', 'Die App läuft');
  if (status === 'warning') return t('Attention recommended', 'Prüfung empfohlen');
  if (status === 'critical') return t('Action required', 'Handlung erforderlich');
  if (status === 'stale') return t('Collector delayed', 'Messwerte verzögert');
  return t('Collecting first sample', 'Erster Messpunkt wird gesammelt');
}

function runtimeLabel(status: ProjectObservabilityCurrent['runtime']['status'], t: ReturnType<typeof useI18n>['t']) {
  const labels: Record<ProjectObservabilityCurrent['runtime']['status'], string> = {
    created: t('Created', 'Erstellt'),
    running: t('Running', 'Läuft'),
    paused: t('Paused', 'Pausiert'),
    restarting: t('Restarting', 'Startet neu'),
    removing: t('Stopping', 'Wird gestoppt'),
    exited: t('Stopped', 'Gestoppt'),
    dead: t('Failed', 'Ausgefallen'),
    missing: t('Not found', 'Nicht gefunden'),
    unknown: t('Unknown', 'Unbekannt'),
  };
  return labels[status];
}

function healthLabel(health: ProjectObservabilityCurrent['runtime']['health'], t: ReturnType<typeof useI18n>['t']) {
  if (health === 'healthy') return t('Responding', 'Antwortet');
  if (health === 'unhealthy') return t('Health check fails', 'Test fehlgeschlagen');
  if (health === 'starting') return t('Health check starts', 'Test startet');
  if (health === 'none') return t('No container health check', 'Kein Test eingerichtet');
  return t('Status unknown', 'Status unbekannt');
}

export function projectWarningCopy(
  warning: ProjectObservabilityWarning,
  t: ReturnType<typeof useI18n>['t'],
  fileStorage = false,
) {
  const roundedValue = Math.round(warning.value ?? 0);
  if (warning.id === 'runtime') return {
    title: t('The current version is unavailable', 'Die aktuelle Version ist nicht erreichbar'),
    description: t('Visitors may have trouble opening the site. Check the latest messages and publish the current version again.', 'Besucher können die Website möglicherweise nicht öffnen. Prüfe die letzten Meldungen und veröffentliche den aktuellen Stand erneut.'),
    action: 'logs' as const,
  };
  if (warning.id === 'health' && fileStorage) return {
    title: t('File storage did not respond as expected', 'Die Dateiablage antwortet beim Test nicht wie erwartet'),
    description: t('Check the latest messages. Shelter manages the address used for this test.', 'Prüfe die letzten Meldungen. Shelter legt die Adresse für diesen Test automatisch fest.'),
    action: 'logs' as const,
  };
  if (warning.id === 'health') return {
    title: t('The application health check is failing', 'Die Antwortet beim Test nicht wie erwartet'),
    description: t('Inspect the latest application output and verify the configured health-check path.', 'Prüfe die letzten Meldungen und den Pfad, den Shelter zum Testen der App aufruft.'),
    action: 'logs' as const,
  };
  if (warning.id === 'oom') return {
    title: t('The project stopped because it used too much memory', 'Das Projekt wurde gestoppt, weil es zu viel Arbeitsspeicher benötigt hat'),
    description: t('Check whether memory use keeps growing. If the project needs more memory, adjust its limit before publishing again.', 'Prüfe, ob der Speicherverbrauch ständig steigt. Braucht das Projekt mehr Speicher, erhöhe das Limit vor der nächsten Veröffentlichung.'),
    action: 'settings' as const,
  };
  if (warning.id === 'restarts') return {
    title: t('Restarts detected: {count}', 'Erkannte Neustarts: {count}', { count: roundedValue }),
    description: t('Check the messages from each restart to find out why the project keeps stopping.', 'Prüfe die Meldungen zu den Neustarts. Sie können zeigen, warum das Projekt immer wieder stoppt.'),
    action: 'logs' as const,
  };
  if (warning.id === 'cpu') return {
    title: t('CPU is close to the configured limit', 'Die Rechenleistung ist fast ausgeschöpft'),
    description: t('{value}% of the project CPU capacity is currently used. Optimize sustained work or adjust the limit.', 'Das Projekt nutzt {value}% der zugeteilten Rechenleistung. Prüfe bei anhaltend hoher Last, ob du das Limit anpassen musst.', { value: roundedValue }),
    action: 'settings' as const,
  };
  return {
    title: t('Memory is close to the configured limit', 'Arbeitsspeicher liegt nahe am eingestellten Limit'),
    description: t('This project is using {value}% of its memory. Check usage now. If it exceeds the limit, the server may stop it.', 'Das Projekt nutzt {value}% seines Arbeitsspeichers. Prüfe den Verbrauch. Überschreitet das Projekt sein Limit, kann der Server es stoppen.', { value: roundedValue }),
    action: 'settings' as const,
  };
}

function HealthGlyph({ status }: { status: ProjectObservabilityResponse['status'] }) {
  if (status === 'healthy') return <CircleCheck className="size-4 text-success" aria-hidden="true" />;
  if (status === 'critical') return <CircleX className="size-4 text-destructive" aria-hidden="true" />;
  if (status === 'warning' || status === 'stale') return <CircleAlert className="size-4 text-warning" aria-hidden="true" />;
  return <CircleDashed className="size-4 text-muted-foreground" aria-hidden="true" />;
}

function MetricCard({
  help,
  title,
  value,
  detail,
  icon: Icon,
  progress,
  history,
  tone = 'default',
}: {
  help: string;
  title: string;
  value: string;
  detail: string;
  icon: LucideIcon;
  progress?: number;
  history: number[];
  tone?: 'default' | 'warning' | 'critical';
}) {
  const path = buildMetricChartPath(history.slice(-48), 240, 48, 3);
  return (
    <Card size="sm" className="min-w-0 gap-2 overflow-hidden">
      <CardHeader className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1">
        <div className="min-w-0">
          <CardDescription className="flex items-center gap-1 text-xs font-medium [overflow-wrap:anywhere]">{title}<Help topic={title} text={help} /></CardDescription>
          <CardTitle variant="metric" className="mt-1 text-xl sm:text-2xl [overflow-wrap:anywhere]">{value}</CardTitle>
        </div>
        <span className={cn(
          'hidden size-6 place-items-center rounded-md text-muted-foreground sm:grid',
          tone === 'warning' && 'border-warning/30 bg-warning/5 text-warning',
          tone === 'critical' && 'border-destructive/30 bg-destructive/5 text-destructive',
        )}>
          <Icon className="size-4" aria-hidden="true" />
        </span>
      </CardHeader>
      <CardContent className="grid gap-3">
        <p className="text-xs leading-relaxed text-muted-foreground">{detail}</p>
        {progress !== undefined && (
          <Progress
            aria-label={title}
            value={clampPercent(progress)}
            className={cn(
              '[&_[data-slot=progress-indicator]]:bg-foreground',
              tone === 'warning' && '[&_[data-slot=progress-indicator]]:bg-warning',
              tone === 'critical' && '[&_[data-slot=progress-indicator]]:bg-destructive',
            )}
          />
        )}
        <div className="mt-auto h-8" aria-hidden="true">
          {path ? (
            <svg viewBox="0 0 240 48" preserveAspectRatio="none" className="size-full overflow-visible">
              <path d={path} fill="none" stroke="var(--muted-foreground)" strokeOpacity="0.52" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            </svg>
          ) : <div className="h-full rounded-md bg-muted/25" />}
        </div>
      </CardContent>
    </Card>
  );
}

function normalized(values: number[]) {
  const maximum = Math.max(1, ...values);
  return values.map((value) => value / maximum * 100);
}

export function ProjectHistoryChart({
  history,
  cpuLimitCores,
}: {
  history: ProjectObservabilityHistoryPoint[];
  cpuLimitCores: number;
}) {
  const { t, locale } = useI18n();
  const [selected, setSelected] = useState<number | null>(null);
  if (history.length < 2) {
    return (
      <div className="grid min-h-64 place-items-center rounded-lg border border-dashed bg-muted/10 p-8 text-center">
        <div className="max-w-sm">
          <Activity className="mx-auto size-5 text-muted-foreground" aria-hidden="true" />
          <p className="mt-3 text-sm font-medium">{t('Building the first project timeline', 'Der erste Projektverlauf wird aufgebaut')}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t('Two measurements are required before a trend can be drawn.', 'Für einen Verlauf werden zwei Messpunkte benötigt.')}</p>
        </div>
      </div>
    );
  }
  const width = 800;
  const height = 220;
  const padding = 0;
  const cpuCapacity = Math.max(0.1, cpuLimitCores) * 100;
  const cpuPath = buildMetricChartPath(history.map((point) => point.cpuUsagePercent / cpuCapacity * 100), width, height, padding);
  const memoryPath = buildMetricChartPath(history.map((point) => point.memoryUsagePercent), width, height, padding);
  const last = history.length - 1;
  const index = Math.min(selected ?? last, last);
  const point = history[index]!;
  const cpu = formatMetricPercent(point.cpuUsagePercent / cpuCapacity * 100, locale);
  const ram = formatMetricPercent(point.memoryUsagePercent, locale);
  const timestamp = new Date(point.sampledAt).toLocaleTimeString(locale === 'de' ? 'de-DE' : 'en-US', { hour12: false });
  const chartLabel = t('CPU and memory utilization over time', 'CPU- und Arbeitsspeicherauslastung im Zeitverlauf');
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs tabular-nums text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-3 bg-chart-5" />
          <span className="sr-only">{t('CPU limit utilization', 'CPU-Limit-Auslastung')}</span>
          <span aria-hidden="true">CPU</span> <strong className="font-medium text-foreground">{cpu}</strong>
        </span>
        <span className="flex items-center gap-1.5">
          <span className="w-3 border-t-2 border-dashed border-chart-3" />
          <span className="sr-only">{t('Memory limit utilization', 'RAM-Limit-Auslastung')}</span>
          <span aria-hidden="true">RAM</span> <strong className="font-medium text-foreground">{ram}</strong>
        </span>
        <time dateTime={point.sampledAt} className="ml-auto">{timestamp}</time>
      </div>
      <div className="relative my-2 ml-10 h-48 rounded-sm has-focus-visible:ring-2 has-focus-visible:ring-ring">
        {[0, 25, 50, 75, 100].map(value => (
          <span key={value} aria-hidden="true" className="absolute right-0 left-0 border-t border-dashed" style={{ bottom: value + '%' }}>
            <span className="absolute right-full mr-2 -translate-y-1/2 text-[0.65rem] tabular-nums text-muted-foreground">{value}%</span>
          </span>
        ))}
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="relative size-full overflow-visible" aria-hidden="true">
          <path d={memoryPath} fill="none" stroke="var(--chart-3)" strokeDasharray="5 4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <path d={cpuPath} fill="none" stroke="var(--chart-5)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="pointer-events-none absolute inset-y-0 border-l border-foreground/30" style={{ left: (index / last * 100) + '%' }}>
          <span className="absolute -left-px size-2 -translate-x-1/2 translate-y-1/2 rounded-full bg-chart-3 ring-2 ring-card" style={{ bottom: clampPercent(point.memoryUsagePercent) + '%' }} />
          <span className="absolute -left-px size-2 -translate-x-1/2 translate-y-1/2 rounded-full bg-chart-5 ring-2 ring-card" style={{ bottom: clampPercent(point.cpuUsagePercent / cpuCapacity * 100) + '%' }} />
        </div>
        <input
          type="range"
          min={0}
          max={last}
          value={index}
          className="absolute inset-0 size-full cursor-crosshair opacity-0"
          aria-label={chartLabel}
          aria-valuetext={`${timestamp}, CPU ${cpu}, RAM ${ram}`}
          onChange={event => setSelected(event.target.valueAsNumber)}
          onPointerMove={event => {
            if (event.pointerType !== 'mouse') return;
            const rect = event.currentTarget.getBoundingClientRect();
            const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
            setSelected(Math.round(x * last));
          }}
          onPointerLeave={event => { if (event.pointerType === 'mouse') setSelected(null); }}
          onBlur={() => setSelected(null)}
        />
      </div>
      <div className="mt-4 ml-10 flex flex-wrap justify-between gap-1 text-[0.7rem] text-muted-foreground">
        <span>{formatRelative(history.at(0)?.sampledAt, locale)}</span>
        <span className="tabular-nums">{history.length} {t('samples', 'Messpunkte')}</span>
        <span>{formatRelative(history.at(-1)?.sampledAt, locale)}</span>
      </div>
    </div>
  );
}

function ProjectObservabilitySkeleton() {
  return (
    <div className="grid gap-5">
      <Skeleton className="h-20" />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{Array.from({ length: 4 }, (_, index) => <Skeleton className="h-52" key={index} />)}</div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(18rem,0.6fr)]"><Skeleton className="h-96" /><Skeleton className="h-96" /></div>
      <Skeleton className="h-[30rem]" />
    </div>
  );
}

function mergeLogs(current: RuntimeLog[], incoming: RuntimeLog[]) {
  const byId = new Map(current.map((log) => [log.id, log]));
  for (const log of incoming) byId.set(log.id, log);
  return [...byId.values()].sort((left, right) => left.id - right.id).slice(-LOG_VIEW_LIMIT);
}

export function ProjectObservabilityTab({
  project,
  onOpenSettings,
}: {
  project: Project;
  onOpenSettings: () => void;
}) {
  const { t, locale } = useI18n();
  const { expert } = useExpertMode();
  const fileStorage = isFileStorageProject(project);
  const [range, setRange] = useState<ProjectObservabilityRange>('1h');
  const [logs, setLogs] = useState<RuntimeLog[]>([]);
  const [paused, setPaused] = useState(false);
  const [streamDelayed, setStreamDelayed] = useState(false);
  const [search, setSearch] = useState('');
  const [streamFilter, setStreamFilter] = useState<'all' | 'stdout' | 'stderr'>('all');
  const [follow, setFollow] = useState(true);
  const logViewport = useRef<HTMLDivElement>(null);
  const latestLogId = useRef(0);

  const metrics = useQuery({
    queryKey: ['project-observability', project.id, range],
    queryFn: () => api.projectObservability(project.id, range),
    staleTime: 5_000,
    refetchInterval: (query) => Math.max(10_000, (query.state.data?.intervalSeconds ?? 15) * 1_000),
    refetchIntervalInBackground: false,
    retry: 1,
  });
  const runtimeLogs = useQuery({
    queryKey: ['project-runtime-logs', project.id, project.activeDeploymentId],
    queryFn: () => api.runtimeLogs(project.id, 0, LOG_VIEW_LIMIT),
    staleTime: 5_000,
    retry: 1,
  });
  const refetchRuntimeLogs = runtimeLogs.refetch;
  const refetchMetrics = metrics.refetch;

  useEffect(() => {
    if (!runtimeLogs.data) return;
    setLogs(runtimeLogs.data.logs);
    latestLogId.current = runtimeLogs.data.logs.at(-1)?.id ?? 0;
  }, [runtimeLogs.data, runtimeLogs.dataUpdatedAt]);

  useEffect(() => {
    if (!runtimeLogs.data || paused) return undefined;
    setStreamDelayed(false);
    return streamRuntimeLogs(project.id, {
      onLog(log) {
        latestLogId.current = Math.max(latestLogId.current, log.id);
        setLogs((current) => mergeLogs(current, [log]));
        setStreamDelayed(false);
      },
      onDeployment() {
        setLogs([]);
        latestLogId.current = 0;
        void refetchRuntimeLogs();
        void refetchMetrics();
      },
      onOpen() {
        setStreamDelayed(false);
      },
      onError() {
        setStreamDelayed(true);
      },
    }, latestLogId.current);
  }, [paused, project.id, refetchMetrics, refetchRuntimeLogs, runtimeLogs.dataUpdatedAt]);

  const visibleLogs = useMemo(() => {
    const term = search.trim().toLocaleLowerCase(locale === 'de' ? 'de-DE' : 'en-US');
    return logs.filter((log) => (
      log.deploymentId === runtimeLogs.data?.activeDeploymentId
      && (streamFilter === 'all' || log.stream === streamFilter)
      && (!term || log.message.toLocaleLowerCase(locale === 'de' ? 'de-DE' : 'en-US').includes(term))
    ));
  }, [locale, logs, runtimeLogs.data?.activeDeploymentId, search, streamFilter]);

  useEffect(() => {
    if (!follow || paused) return;
    const viewport = logViewport.current;
    if (viewport) viewport.scrollTop = viewport.scrollHeight;
  }, [follow, paused, visibleLogs]);

  const downloadLogs = useCallback(() => {
    const text = visibleLogs.map((log) => `${log.timestamp} ${log.stream.padEnd(6)} ${log.message}`).join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${project.slug ?? project.id}-runtime.log`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [project.id, project.slug, visibleLogs]);

  if (metrics.isLoading && !metrics.data) return <ProjectObservabilitySkeleton />;
  if (metrics.isError && !metrics.data) {
    return (
      <ErrorState
        title={t('Project observability is unavailable', 'Projekt-Observability ist nicht erreichbar')}
        message={metrics.error instanceof Error ? metrics.error.message : t('The metrics endpoint could not be loaded.', 'Der Metrik-Endpunkt konnte nicht geladen werden.')}
        action={<Button onClick={() => metrics.refetch()}><RefreshCw /> {t('Try again', 'Erneut versuchen')}</Button>}
      />
    );
  }
  const data = metrics.data;
  if (!data) return null;
  const current = data.current;
  const status = fileStorage && data.status === 'healthy'
    ? t('File storage is running', 'Die Dateiablage läuft')
    : statusCopy(data.status, t);
  const cpuHistory = current
    ? data.history.map((point) => point.cpuUsagePercent / (current.cpu.limitCores * 100) * 100)
    : [];
  const memoryHistory = data.history.map((point) => point.memoryUsagePercent);
  const networkHistory = normalized(data.history.map((point) => point.networkReceiveBytesPerSecond + point.networkTransmitBytesPerSecond));
  const blockHistory = normalized(data.history.map((point) => point.blockReadBytes + point.blockWriteBytes));
  const warningIds = new Set(data.warnings.map((warning) => warning.id));
  const cpuTone = warningIds.has('cpu') ? (data.warnings.find((warning) => warning.id === 'cpu')?.severity ?? 'warning') : 'default';
  const memoryTone = warningIds.has('memory') || warningIds.has('oom')
    ? (data.warnings.some((warning) => ['memory', 'oom'].includes(warning.id) && warning.severity === 'critical') ? 'critical' : 'warning')
    : 'default';

  return (
    <div className="grid min-w-0 gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <HealthGlyph status={data.status} />
          <div className="min-w-0">
            <strong className="text-sm font-medium">{status}</strong>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.sampledAt
                ? t('Updated {time} · every {seconds}s', 'Aktualisiert {time} · alle {seconds}s', { time: formatRelative(data.sampledAt, locale), seconds: data.intervalSeconds })
                : t('Shelter needs up to two collection intervals for the first complete sample.', 'Shelter benötigt bis zu zwei Erfassungsintervalle für den ersten vollständigen Messpunkt.')}
            </p>
          </div>
        </div>
        <div className="flex max-w-full gap-1 overflow-x-auto rounded-lg border bg-muted/20 p-1" role="group" aria-label={t('Metrics time range', 'Zeitraum der Metriken')}>
          {ranges.map((candidate) => (
            <Button key={candidate} aria-pressed={range === candidate} size="sm" variant={range === candidate ? 'secondary' : 'ghost'} className="h-7 min-w-10 px-2 text-xs" onClick={() => setRange(candidate)}>{candidate}</Button>
          ))}
        </div>
      </div>

      {data.warnings.length > 0 && (
        <div className="grid gap-3" aria-label={t('Current runtime warnings', 'Aktuelle Laufzeitwarnungen')}>
          {data.warnings.map((warning) => {
            const copy = projectWarningCopy(warning, t, fileStorage);
            return (
              <Alert key={warning.id} variant={warning.severity === 'critical' ? 'destructive' : 'default'} className={warning.severity === 'warning' ? 'border-warning/35 bg-warning/5' : undefined}>
                <AlertTriangle className={warning.severity === 'warning' ? 'text-warning' : undefined} />
                <AlertTitle>{copy.title}</AlertTitle>
                <AlertDescription>{copy.description}</AlertDescription>
                <Button variant="outline" size="sm" className="col-start-2 mt-2 w-fit" onClick={() => {
                  if (copy.action === 'settings') onOpenSettings();
                  else {
                    logViewport.current?.focus({ preventScroll: true });
                    logViewport.current?.scrollIntoView({ block: 'center' });
                  }
                }}>
                  {copy.action === 'settings' ? t('Open project settings', 'Projekteinstellungen öffnen') : t('Inspect runtime logs', 'Meldungen prüfen')}
                </Button>
              </Alert>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <MetricCard
          title={t('CPU usage', 'CPU-Auslastung')}
          help={t('How much of its processing power this project is using. At the limit, requests can take longer.', 'So viel der zugeteilten Rechenleistung nutzt das Projekt. Am Limit können Anfragen länger dauern.')}
          value={current ? formatMetricPercent(current.cpu.limitUsagePercent, locale) : '—'}
          detail={current ? t('{used} of {limit} CPU', '{used} von {limit} CPU', {
            used: (current.cpu.usagePercent / 100).toLocaleString(locale, { maximumFractionDigits: 3 }),
            limit: current.cpu.limitCores.toLocaleString(locale),
          }) : t('Waiting for data', 'Wartet auf Messwerte')}
          icon={Cpu}
          progress={current?.cpu.limitUsagePercent}
          history={cpuHistory}
          tone={cpuTone}
        />
        <MetricCard
          title={t('Memory', 'Arbeitsspeicher')}
          help={t('Memory holds the data the project needs right now. Exceeding the limit can trigger a restart.', 'Im Arbeitsspeicher liegen Daten, die das Projekt gerade braucht. Wenn der Speicher nicht ausreicht, kann das Projekt neu starten.')}
          value={current ? formatBytes(current.memory.usedBytes, locale) : '—'}
          detail={current ? t('{percent} of {limit}', '{percent} von {limit}', { percent: formatMetricPercent(current.memory.usagePercent, locale), limit: formatBytes(current.memory.limitBytes, locale) }) : t('Waiting for data', 'Wartet auf Messwerte')}
          icon={MemoryStick}
          progress={current?.memory.usagePercent}
          history={memoryHistory}
          tone={memoryTone}
        />
        <MetricCard
          title={t('Network', 'Netzwerk')}
          help={t('How much data the project receives and sends every second. Down means incoming, up means outgoing.', 'So viele Daten empfängt und sendet das Projekt pro Sekunde. Der Pfeil nach unten zeigt den Empfang, der nach oben den Versand.')}
          value={current ? formatByteRate(current.network.receiveBytesPerSecond + current.network.transmitBytesPerSecond, locale) : '—'}
          detail={current ? `↓ ${formatByteRate(current.network.receiveBytesPerSecond, locale)} · ↑ ${formatByteRate(current.network.transmitBytesPerSecond, locale)}` : t('Waiting for data', 'Wartet auf Messwerte')}
          icon={Activity}
          history={networkHistory}
        />
        <MetricCard
          title={expert ? 'Block I/O' : t('Disk activity', 'Festplatte')}
          help={t('How much data the project has read and written on disk. A file can be read many times, so this differs from the space it occupies.', 'So viele Daten hat das Projekt gelesen und geschrieben. Da eine Datei mehrfach gelesen werden kann, ist der Wert oft größer als der belegte Platz.')}
          value={current ? formatBytes(current.blockIo.readBytes + current.blockIo.writeBytes, locale) : '—'}
          detail={current ? `${t('Read', 'Lesen')} ${formatBytes(current.blockIo.readBytes, locale)} · ${t('Write', 'Schreiben')} ${formatBytes(current.blockIo.writeBytes, locale)}` : t('Waiting for data', 'Wartet auf Messwerte')}
          icon={HardDrive}
          history={blockHistory}
        />
      </div>

      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(18rem,0.55fr)]">
        <Card className="min-w-0">
          <CardHeader className="border-b">
            <CardTitle>{t('Resource history', 'Auslastung im Verlauf')}</CardTitle>
            <CardDescription>{t('CPU and memory relative to this project’s configured limits.', 'CPU und Arbeitsspeicher relativ zu den eingestellten Projekt-Limits.')}</CardDescription>
          </CardHeader>
          <CardContent><ProjectHistoryChart key={range} history={data.history} cpuLimitCores={current?.cpu.limitCores ?? Number(project.cpuLimit ?? 1)} /></CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b">
            <CardTitle>{t('Project status', 'Projektstatus')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-1 p-0">
            {current ? [
              { icon: HeartPulse, label: expert ? 'Container' : fileStorage ? t('File storage', 'Dateiablage') : t('App', 'App'), value: runtimeLabel(current.runtime.status, t) },
              { icon: Activity, label: t('Health', 'Erreichbarkeit'), value: healthLabel(current.runtime.health, t) },
              { icon: Timer, label: t('Uptime', 'Laufzeit'), value: formatUptime(current.runtime.uptimeSeconds, locale) },
              { icon: RefreshCw, label: t('Restarts', 'Neustarts'), value: String(current.runtime.restartCount) },
            ].map(({ icon: Icon, label, value }) => (
              <div key={label} className="flex items-center justify-between gap-4 border-b px-5 py-3.5 last:border-b-0">
                <span className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="size-3.5" />{label}</span>
                <strong className="text-right text-xs font-medium tabular-nums">{value}</strong>
              </div>
            )) : (
              <Empty className="min-h-64 border-0">
                <EmptyHeader><EmptyMedia variant="icon"><Box /></EmptyMedia><EmptyTitle>{t('No active version', 'Keine aktive Version')}</EmptyTitle><EmptyDescription>{t('Deploy this project to start collecting container data.', 'Veröffentliche das Projekt, damit Shelter Messwerte sammeln kann.')}</EmptyDescription></EmptyHeader>
              </Empty>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="min-w-0 overflow-hidden" id="runtime-logs">
        <CardHeader className="border-b">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle>{fileStorage ? t('File storage messages', 'Meldungen der Dateiablage') : t('App messages', 'Meldungen der App')}</CardTitle>
              <Badge variant="outline" className="gap-1.5 font-normal">
                <span className={cn('size-1.5 rounded-full', runtimeLogs.isError ? 'bg-destructive' : paused ? 'bg-muted-foreground' : streamDelayed ? 'bg-warning' : 'bg-success')} />
                {runtimeLogs.isError ? t('Unavailable', 'Nicht verfügbar') : paused ? t('Paused', 'Pausiert') : streamDelayed ? t('Reconnecting', 'Verbindung wird erneuert') : t('Near-live', 'Nahezu live')}
              </Badge>
            </div>
            <CardDescription className="mt-1.5">{t(
              'Messages from the version that is online. Open a specific version to see its publication log.',
              'Hier siehst du die Meldungen der aktiven Version. Das Protokoll der Veröffentlichung findest du bei der jeweiligen Version.',
            )}</CardDescription>
          </div>
          <CardAction className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setPaused((value) => !value)}>{paused ? <Play /> : <Pause />}{paused ? t('Resume', 'Fortsetzen') : t('Pause', 'Pausieren')}</Button>
            <Button variant="outline" size="sm" aria-label={t('Download filtered logs', 'Gefilterte Logs herunterladen')} onClick={downloadLogs} disabled={visibleLogs.length === 0}><Download /> <span className="hidden sm:inline">{t('Download', 'Laden')}</span></Button>
          </CardAction>
        </CardHeader>
        <CardContent className="grid gap-3 bg-muted/10 p-3 sm:p-4">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input aria-label={t('Search runtime output', 'Meldungen durchsuchen')} type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t('Search runtime output…', 'Meldungen durchsuchen …')} className="pl-9" />
            </div>
            <div role="group" aria-label={t('Log streams', 'Art der Meldungen')} className="flex gap-1 overflow-x-auto rounded-lg border bg-background p-1">
              {(['all', 'stdout', 'stderr'] as const).map((stream) => (
                <Button key={stream} aria-pressed={streamFilter === stream} variant={streamFilter === stream ? 'secondary' : 'ghost'} size="sm" className="h-7 px-2 text-xs" onClick={() => setStreamFilter(stream)}>{stream === 'all' ? t('All streams', 'Alle') : expert ? stream
                  : stream === 'stdout' ? t('Output', 'Ausgaben') : t('Error output', 'Fehlerausgaben')}</Button>
              ))}
            </div>
            <Button aria-pressed={follow} variant={follow ? 'secondary' : 'outline'} size="sm" onClick={() => setFollow((value) => !value)}>{follow ? <ArrowDown /> : <Pause />}{t('Follow', 'Folgen')}</Button>
          </div>

          <div ref={logViewport} tabIndex={0} role="region" className="terminal-scrollbar h-[26rem] overflow-auto rounded-lg border bg-terminal p-3 font-mono text-[0.72rem] leading-5 text-terminal-foreground" aria-label={t('Active runtime output', 'Ausgabe der aktiven Laufzeit')}>
            {runtimeLogs.isLoading && logs.length === 0 ? (
              <div className="grid h-full place-items-center text-terminal-foreground/65"><RefreshCw className="size-4 animate-spin" /></div>
            ) : runtimeLogs.isError && !logs.length ? null : visibleLogs.length === 0 ? (
              <div className="grid h-full place-items-center p-8 text-center text-terminal-foreground/65">
                <div><TerminalSquare className="mx-auto size-5" /><p className="mt-3">{search || streamFilter !== 'all' ? t('No log lines match this filter.', 'Keine Logzeile passt zu diesem Filter.') : t('No runtime output has been collected yet.', 'Es gibt noch keine Meldungen.')}</p></div>
              </div>
            ) : visibleLogs.map((log) => (
              <div key={log.id} className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 border-b border-terminal-foreground/10 py-1 last:border-0 sm:grid-cols-[5rem_3.5rem_minmax(0,1fr)]">
                <time className="text-terminal-foreground/65" dateTime={log.timestamp} title={formatDate(log.timestamp, locale)}>{new Date(log.timestamp).toLocaleTimeString(locale === 'de' ? 'de-DE' : 'en-US', { hour12: false })}</time>
                <span className={cn(log.stream === 'stderr' ? 'text-terminal-foreground' : 'text-terminal-foreground/65')}>{log.stream}</span>
                <span className="col-span-full whitespace-pre-wrap [overflow-wrap:anywhere] sm:col-span-1">{log.message}</span>
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-2 text-[0.7rem] leading-relaxed text-muted-foreground sm:flex-row sm:items-start sm:justify-between">
            <p>{t(
              'Only administrators see these messages from the active version. Updated every {seconds}s. Up to 5,000 lines are kept for {hours}h. This view shows the latest 500.',
              'Nur Admins sehen diese Meldungen der aktiven Version. Alle {seconds} Sekunden aktualisiert. Shelter speichert bis zu 5.000 Zeilen für {hours} Stunden. Hier siehst du die letzten 500.',
              { seconds: data.intervalSeconds, hours: data.retentionHours },
            )}</p>
            <p className="max-w-xl sm:text-right">{t(
              'Application logs can still contain sensitive data. Shelter redacts exact configured environment values, but cannot recognize every derived or reformatted secret.',
              'Anwendungs-Logs können weiterhin sensible Daten enthalten. Shelter schwärzt exakt konfigurierte Umgebungswerte, kann aber nicht jedes abgeleitete oder umformatierte Secret erkennen.',
            )}</p>
          </div>
          {runtimeLogs.isError && (
            <Alert variant="destructive"><AlertTriangle /><AlertTitle>{t('Runtime logs could not be loaded', 'Meldungen konnten nicht geladen werden')}</AlertTitle><AlertDescription>{runtimeLogs.error instanceof Error ? runtimeLogs.error.message : t('Please try again.', 'Bitte versuche es erneut.')}</AlertDescription>
              <Button variant="outline" size="sm" className="col-start-2 w-fit" onClick={() => refetchRuntimeLogs()}>{t('Retry', 'Erneut versuchen')}</Button>
            </Alert>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
