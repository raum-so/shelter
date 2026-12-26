import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Cpu, HardDrive, MemoryStick } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '@/api/client';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import type { ServerMetricsHistoryPoint } from '@/types';
import { clampPercent, formatMetricPercent, healthFromPercent } from '@/utils/server-metrics';
import { formatRelative } from '@/utils/format';
import { Button, Skeleton } from './ui';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from './ui/card';

function Sparkline({ history, metric, interval, end }: {
  history: ServerMetricsHistoryPoint[];
  metric: 'cpuUsagePercent' | 'memoryUsagePercent' | 'storageUsagePercent';
  interval: number;
  end: number;
}) {
  const start = end - 3_600_000;
  // The endpoint groups a one-hour window into at most 180 time buckets.
  const gap = Math.max(interval * 1000, 3_600_000 / 180) * 2.5;
  let previous = -Infinity;
  const path = history.map(sample => {
    const time = Date.parse(sample.sampledAt);
    if (!Number.isFinite(time) || time < start || time > end || !Number.isFinite(sample[metric])) return '';
    const x = (time - start) / 30_000;
    const y = 31 - clampPercent(sample[metric]) * 0.3;
    const move = time - previous > gap;
    previous = time;
    return `${move ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
  }).join('');
  return (
    <svg aria-hidden="true" viewBox="0 0 120 34" preserveAspectRatio="none" className="h-9 min-w-0 flex-1">
      <path d="M0,32 H120 M0,17 H120 M0,2 H120" stroke="var(--border)" strokeDasharray="2 3" fill="none" />
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function ServerSnapshot() {
  const { t, locale } = useI18n();
  const metrics = useQuery({
    queryKey: ['server-metrics', '1h'],
    queryFn: () => api.serverMetrics('1h'),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
  const data = metrics.data;
  const current = data?.current;
  const end = Date.parse(data?.sampledAt ?? '');
  const stale = data?.health?.some(check => check.id === 'collector' && (check.status === 'warning' || check.status === 'critical'));
  const resources = [
    { icon: Cpu, label: 'CPU', value: current?.cpu.usagePercent, key: 'cpuUsagePercent' },
    { icon: MemoryStick, label: 'RAM', value: current?.memory.usagePercent, key: 'memoryUsagePercent' },
    { icon: HardDrive, label: t('Disk', 'Speicher'), value: current?.storage.usagePercent, key: 'storageUsagePercent' },
  ] as const;
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="flex items-center justify-between gap-2 border-b py-4 sm:px-5">
        <CardTitle><h2>{t('Server usage', 'Auslastung')}</h2></CardTitle>
        <CardAction><Button asChild size="sm" variant="ghost"><Link to="/server">{t('Last hour', 'Letzte Stunde')}<ArrowUpRight data-icon="inline-end" /></Link></Button></CardAction>
      </CardHeader>
      <CardContent className="grid gap-3 py-4 sm:px-5">
        {metrics.isLoading ? <Skeleton className="h-36" /> : metrics.isError ? (
          <p className="text-sm text-muted-foreground">{t('Usage data unavailable.', 'Auslastung nicht verfügbar.')}</p>
        ) : !current || !data || !Number.isFinite(end) ? (
          <p className="text-sm text-muted-foreground">{t('Waiting for the first measurement.', 'Warte auf die erste Messung.')}</p>
        ) : <>
          {resources.map(({ icon: Icon, label, value, key }) => {
            const status = healthFromPercent(value ?? 0);
            return (
              <div key={key} className="flex items-center gap-3 text-xs">
                <span className="flex w-[5rem] items-center gap-2 font-medium"><Icon className="size-4 text-muted-foreground" aria-hidden="true" />{label}</span>
                <Sparkline history={data.history} end={end} interval={data.intervalSeconds} metric={key} />
                <span className={cn('min-w-12 text-right font-mono font-medium tabular-nums', status === 'critical' && 'text-destructive', status === 'warning' && 'text-warning')}>{formatMetricPercent(value, locale)}</span>
              </div>
            );
          })}
          <p className={cn('mt-1 text-xs', stale ? 'text-warning' : 'text-muted-foreground')}>
            {stale && t('Delayed · ', 'Verzögert · ')}
            {t('Measured {time}', 'Gemessen {time}', { time: formatRelative(data.sampledAt ?? undefined, locale) })}
          </p>
        </>}
      </CardContent>
    </Card>
  );
}
