import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { GitCommitHorizontal, RotateCcw } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { AnalyticsRange, AnalyticsReport } from '@/api/analytics';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { chartGeometry } from './metrics';

interface ChartProps {
  projectId: string;
  report: AnalyticsReport;
  range: AnalyticsRange;
  values: Array<number | null>;
  previous: number[] | null;
  onCompare: () => void;
  label: string;
  goals: boolean;
}

export function AnalyticsChart({ projectId, report, range, values, previous, onCompare, label, goals }: ChartProps) {
  const { t, locale } = useI18n();
  const gradient = useId();
  const reduce = useReducedMotion();
  const [cursor, setCursor] = useState<number | null>(null);
  const interval = report.buckets[1]! - report.buckets[0]!;
  const start = previous ? report.comparisonStart! : report.buckets[0]!;
  const buckets = report.buckets.map((_, i) => start + i * interval);
  const deployments = report.deployments.filter(d => d.at >= start && d.at < start + interval * buckets.length);
  const { paths, reference, x, y, step } = chartGeometry(values, previous);
  const format = (n: number) => n.toLocaleString(locale);
  const last = buckets.length - 1;
  const short = new Intl.DateTimeFormat(locale, range === '24h'
    ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
    : { day: 'numeric', month: 'short' });
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const tick = (i: number) => short.format(buckets[i]);
  const weekly = range === '7d' && buckets.length === 28;
  const divisions = Math.min(last, weekly && tick(last) !== tick(24) ? 7 : 6);
  const ticks = Array.from({ length: divisions + 1 }, (_, i) =>
    weekly && i < divisions ? i * 4 : Math.round(i / divisions * last));
  const peak = values.indexOf(Math.max(...values.map(v => v ?? -1)));
  const index = Math.min(last, cursor ?? Math.max(0, peak));
  const amount = values[index];
  const value = amount == null ? t('No data', 'Keine Daten') : format(amount);
  const stamp = date.format(buckets[index]);
  const comparison = t('Previous period', 'Vorzeitraum');
  const priorValue = previous ? comparison + ' · ' + format(previous[index]!) : '';
  const coverage = (n: number) => n.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
  const releases = new Map<number, AnalyticsReport['deployments']>();
  for (const deployment of deployments) {
    const slot = Math.floor((deployment.at - buckets[0]!) / interval);
    if (slot < 0 || slot > last) continue;
    const entries = releases.get(slot) ?? [];
    entries.push(deployment);
    releases.set(slot, entries);
  }
  const deployment = cursor === null ? deployments[0] : releases.get(index)?.[0];
  const releaseName = (release: AnalyticsReport['deployments'][number]) =>
    (release.rollback ? t('Rollback', 'Rollback') : t('Deployment', 'Deployment')) + ' · ' + date.format(release.at);
  const releasePath = (id: string) => '/projects/' + projectId + '/deployments/' + id;
  const labelStep = range === '24h' ? t('Hourly', 'Stündlich')
    : range === '7d' ? t('Every 6 hours', 'Alle 6 Stunden') : t('Daily', 'Täglich');
  const unit = goals ? t('Goal hits', 'Zieltreffer') : t('Requests', 'Abrufe');
  return (
    <div className={cn('min-w-0', goals ? 'text-chart-5' : 'text-chart-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn('size-2 shrink-0 rounded-sm', goals ? 'bg-chart-5' : 'bg-chart-3')} />
          <span className="truncate font-medium text-foreground" title={label}>{label}</span>
          <span className="shrink-0">· {labelStep}</span>
        </span>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {peak >= 0 && values[peak] !== 0 && (
            <span className="tabular-nums">{t('Peak', 'Spitze')} <strong className="font-medium text-foreground">{format(values[peak]!)}</strong> · {date.format(buckets[peak])}</span>
          )}
          {report.comparisonAvailable && <Button variant={previous ? 'secondary' : 'outline'} size="sm"
            className="text-xs" aria-pressed={Boolean(previous)} onClick={onCompare}>
            <span aria-hidden="true" className="w-4 border-t-2 border-dashed border-current" />{comparison}
          </Button>}
        </div>
      </div>
      <div className="relative mt-8 mr-1 mb-10 ml-10 h-40 sm:h-52">
        {[0, 1, 2, 3, 4].map(level => (
          <div key={level} aria-hidden="true" className="absolute inset-x-0 border-t border-dashed border-border" style={{ bottom: level * 25 + '%' }}>
            <span className="absolute right-full -translate-y-1/2 pr-2 text-[0.7rem] text-muted-foreground tabular-nums">
              {(level * step).toLocaleString(locale, { notation: 'compact', maximumFractionDigits: 1 })}
            </span>
          </div>
        ))}
        {ticks.map((slot, i) => {
          return <span key={i} aria-hidden="true" style={{ left: x(slot) + '%' }}
            className={cn('absolute top-full mt-3 text-[0.7rem] whitespace-nowrap text-muted-foreground tabular-nums',
              i !== 0 && (i === divisions ? '-translate-x-full' : '-translate-x-1/2'),
              i !== divisions && (i % 2 !== 0 || divisions - i < 2) && 'hidden sm:block')}>{tick(slot)}</span>;
        })}
        <motion.svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible"
          initial={reduce ? false : { opacity: 0, scaleY: 0.88 }} animate={{ opacity: 1, scaleY: 1 }}
          transition={{ duration: 0.32, ease: 'easeOut' }} style={{ transformOrigin: 'bottom' }}
          role="img" aria-label={t('{label} over time', '{label} im Zeitverlauf', { label })}>
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity=".2" />
              <stop offset="100%" stopColor="currentColor" stopOpacity=".012" />
            </linearGradient>
          </defs>
          {reference && <path d={reference} fill="none" stroke="var(--muted-foreground)" strokeOpacity=".7"
            vectorEffect="non-scaling-stroke" strokeWidth="1.5" strokeDasharray="4 4" />}
          {paths.map(path => (
            <g key={path.first}>
              <path d={path.line + ' L' + x(path.last) + ' 100 L' + x(path.first) + ' 100 Z'} fill={'url(#' + gradient + ')'} />
              <path d={path.line} stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="2.25"
                fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          ))}
        </motion.svg>
        {Array.from(releases, ([slot, group]) => (
          <div key={slot} style={{ left: x(slot) + '%' }}
            className="absolute inset-y-0 border-l border-dashed border-muted-foreground/50">
            <Link to={releasePath(group[0]!.id)} title={releaseName(group[0]!)} aria-label={releaseName(group[0]!)}
              className="absolute top-0 z-10 grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border bg-card text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              {group[0]?.rollback ? <RotateCcw className="size-3" /> : <GitCommitHorizontal className="size-3.5" />}
            </Link>
          </div>
        ))}
        {paths.map(({ last: i }) => (
          <span key={i} aria-hidden="true" style={{ left: x(i) + '%', top: y(values[i]!) + '%' }}
            className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-current ring-4 ring-current/10" />
        ))}
        {cursor !== null && (
          <>
            <div className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: x(index) + '%' }}>
              {amount != null && <span className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-current shadow" style={{ top: y(amount) + '%' }} />}
            </div>
            <div aria-hidden="true" className={cn('pointer-events-none absolute top-3 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-sm',
              index > last / 2 ? '-translate-x-full' : '')} style={{ left: x(index) + '%' }}>
              <p className="text-muted-foreground">{stamp}</p>
              <p className="mt-1 font-medium tabular-nums">{value} {amount != null && unit}</p>
              {previous && <p className="mt-1 text-muted-foreground tabular-nums">{priorValue}</p>}
            </div>
          </>
        )}
        <input type="range" min={0} max={last} value={index} aria-label={t('Explore chart', 'Diagramm erkunden')}
          aria-valuetext={stamp + ' · ' + value + ' ' + unit + (previous ? ' · ' + priorValue : '')}
          className="peer absolute inset-0 size-full cursor-crosshair opacity-0"
          onFocus={() => setCursor(index)} onBlur={() => setCursor(null)}
          onPointerMove={event => {
            if (event.pointerType !== 'mouse') return;
            const rect = event.currentTarget.getBoundingClientRect();
            if (rect.width) setCursor(Math.max(0, Math.min(last, Math.round((event.clientX - rect.left) / rect.width * last))));
          }}
          onPointerLeave={event => { if (event.pointerType === 'mouse') setCursor(null); }}
          onChange={event => setCursor(Number(event.target.value))} />
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-ring" />
      </div>
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted-foreground">
        {deployment ? (
          <Link className="inline-flex items-center gap-1.5 hover:text-foreground hover:underline" to={releasePath(deployment.id)}>
            {deployment.rollback ? <RotateCcw className="size-4" /> : <GitCommitHorizontal className="size-4" />}
            {releaseName(deployment)}
          </Link>
        ) : <span>{t('No deployment in this interval', 'Kein Deployment in diesem Zeitraum')}</span>}
        <span>{previous ? t('Comparing complete intervals', 'Vergleich vollständiger Intervalle') : report.coverage < 1
          ? t('Partial data · {value} coverage', 'Teildaten · {value} erfasst', {
              value: report.coverage > .999 ? '> ' + coverage(.999) : report.coverage < .001 ? '< ' + coverage(.001) : coverage(report.coverage),
            })
          : t('Complete period', 'Zeitraum vollständig erfasst')}</span>
      </div>
    </div>
  );
}
