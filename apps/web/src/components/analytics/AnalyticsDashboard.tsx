import { useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Check, ChevronDown, CircleCheck, FileText, GitBranch, Info, Plus, Target, X } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import type { AnalyticsMetric, AnalyticsRange, AnalyticsReport } from '@/api/analytics';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { TrafficBreakdown } from './TrafficBreakdown';
import { AnalyticsChart } from './AnalyticsChart';
import { change, hitsPerHundred, summarize } from './metrics';

interface DashboardProps {
  projectId: string;
  report: AnalyticsReport;
  range: AnalyticsRange;
  discovery?: boolean | undefined;
  paused: boolean;
  readOnly: boolean;
  onAdd: () => void;
  onSettings: () => void;
}

function Comparison({ metric }: {
  metric: Pick<AnalyticsMetric, 'total' | 'previous' | 'comparableTotal'>;
}) {
  const { t, locale } = useI18n();
  const total = metric.comparableTotal ?? metric.total;
  const delta = change(total, metric.previous, locale);
  if (!delta || metric.previous === null) return null;
  const Icon = total > metric.previous ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium tabular-nums',
      total === metric.previous ? 'text-muted-foreground' : total > metric.previous ? 'text-success' : 'text-warning')}
      title={t('Complete intervals · {current} vs. {count}', 'Vollständige Intervalle · {current} gegenüber {count}',
        { current: total.toLocaleString(locale), count: metric.previous.toLocaleString(locale) })}>
      {total !== metric.previous && <Icon aria-hidden="true" className="size-3.5" />}{delta}
    </span>
  );
}

function Ranking({ rows, total, goals, selection, select, onAction, recentSince }: {
  rows: AnalyticsMetric[]; total: number; goals: boolean; selection: string;
  select: (key: string) => void; onAction?: () => void; recentSince?: number;
}) {
  const { t, locale } = useI18n();
  const reduce = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const title = goals ? t('Conversion goals', 'Conversion-Ziele') : t('Page trends', 'Seiten im Zeitverlauf');
  const Icon = goals ? Target : FileText;
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2"><Icon aria-hidden="true" className="size-4 text-muted-foreground" />{title}</CardTitle>
        {onAction && <CardAction>
          <Button size="sm" variant="outline" onClick={onAction} disabled={goals && rows.length >= 12}>
            {goals && <Plus data-icon="inline-start" />}
            {goals ? t('Add goal', 'Ziel hinzufügen') : t('Discover pages', 'Seiten erkennen')}
          </Button>
        </CardAction>}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-2">
        {rows.length === 0 && (
          <Empty className="py-5">
            <EmptyHeader>
              <EmptyTitle>{t('What counts as a conversion?', 'Was zählt als Conversion?')}</EmptyTitle>
              <EmptyDescription>{t(
                'Choose a page like /success or count a successful form submission by its HTTP status.',
                'Wähle eine Seite wie /success oder zähle erfolgreiche Formularanfragen anhand des HTTP-Status.',
              )}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {rows.slice(0, expanded ? rows.length : 5).map(row => {
          const selected = row.key === selection;
          const share = total ? row.total / total : 0;
          const name = row.goal ?? row.path ?? t('Other pages', 'Weitere Seiten');
          const observed = row.values.some(value => value !== null);
          const count = observed ? row.total.toLocaleString(locale) : '–';
          const receipt = goals && recentSince !== undefined && row.startedAt >= recentSince
            ? row.total ? t('First hit received', 'Erster Treffer empfangen') : t('Waiting for first hit', 'Warte auf ersten Treffer')
            : null;
          const shareLabel = total && observed ? share.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }) : '–';
          return (
            <button type="button" key={row.key} aria-pressed={selected} onClick={() => select(row.key)}
              aria-label={[name, goals && row.method + ' ' + row.path + ' → ' + row.status, count, receipt,
                goals ? change(row.comparableTotal ?? row.total, row.previous, locale) : shareLabel,
              ].filter(Boolean).join(' · ')}
              className={cn('group relative isolate flex min-h-11 min-w-0 items-center gap-3 rounded-md px-3 py-2 text-left outline-none transition-colors hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring',
                selected && 'ring-1 ring-foreground/30')}>
              <motion.span aria-hidden="true" className={cn('absolute inset-y-0 left-0 -z-10 origin-left rounded-md', goals ? 'bg-chart-5/10' : 'bg-chart-3/10')}
                initial={reduce ? false : { width: 0 }} animate={{ width: share * 100 + '%' }}
                transition={{ duration: reduce ? 0 : 0.35, ease: 'easeOut' }} />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className={cn('truncate font-medium', !goals && row.path && 'font-mono text-[0.8125rem]')} title={name}>{name}</span>
                {goals && <span className="truncate font-mono text-[0.7rem] text-muted-foreground" title={row.path ?? ''}>{row.method} {row.path} → {row.status}</span>}
                {receipt && <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
                  {row.total > 0 && <CircleCheck className="size-3 shrink-0 text-success" aria-hidden="true" />}{receipt}
                </span>}
              </span>
              {selected && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
              <span className="grid justify-items-end tabular-nums">
                <span className="font-medium">{count}</span>
                {goals && <Comparison metric={row} />}
              </span>
              {!goals && <span className="w-14 text-right text-xs text-muted-foreground tabular-nums">
                {shareLabel}
              </span>}
            </button>
          );
        })}
        {rows.length > 5 && <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t('Show less', 'Weniger anzeigen') : t('Show all {count}', 'Alle {count} anzeigen', { count: rows.length })}
          <ChevronDown className={cn(expanded && 'rotate-180')} data-icon="inline-end" />
        </Button>}
      </CardContent>
    </Card>
  );
}

export function AnalyticsDashboard({ projectId, report, range, discovery, paused, readOnly, onAdd, onSettings }: DashboardProps) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState('pages');
  const [compare, setCompare] = useState(false);
  const comparing = compare && report.comparisonAvailable;
  const source = comparing ? {
    ...report, series: report.series.map(row => ({ ...row, total: row.comparableTotal ?? row.total })),
  } : report;
  const pages = summarize(source, false);
  const goals = summarize(source, true);
  const selected = source.series.find(s => s.key === filter);
  const showGoals = Boolean(selected?.goal || (filter === 'goals' && goals.rows.length));
  const metric = showGoals ? goals : pages;
  const label = showGoals ? t('Goal hits', 'Zieltreffer') : t('Page requests', 'Seitenabrufe');
  const name = selected?.goal ?? selected?.path ?? t('Other pages', 'Weitere Seiten');
  const live = (selected ?? metric).live;
  const series = selected ?? metric;
  const values = comparing && series.comparableValues ? series.comparableValues : series.values;
  const periodStart = comparing ? report.comparisonStart! : report.buckets[0]!;
  const recentSince = paused || comparing ? undefined
    : Math.max(periodStart, (report.lastSampleAt ?? report.changedAt ?? periodStart) - 86_400_000);
  const frequency = selected ? hitsPerHundred(selected, pages.total, Math.max(report.since ?? 0, periodStart)) : null;
  const choose = (key: string) => setFilter(filter === key ? showGoals ? 'goals' : 'pages' : key);
  const hasData = report.coverage > 0;
  return (
    <>
      <Card>
        <CardHeader className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid w-full min-w-0 grid-cols-2 gap-3 sm:flex sm:w-auto sm:gap-10">
            {[pages, goals].map((group, i) => {
              const isGoal = i === 1;
              const active = isGoal === showGoals;
              const title = isGoal ? t('Goal hits', 'Zieltreffer') : t('Page requests', 'Seitenabrufe');
              const count = group.values.some(v => v !== null) ? group.total.toLocaleString(locale) : '–';
              return (
                <button key={i} type="button" aria-pressed={active} disabled={!group.rows.length}
                  aria-label={[title, count, change(group.comparableTotal ?? group.total, group.previous, locale)].filter(Boolean).join(' ')}
                  className="group grid min-w-0 gap-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setFilter(isGoal ? 'goals' : 'pages')}>
                  <span className={cn('flex items-center gap-2 font-medium text-muted-foreground group-enabled:hover:text-foreground', active && 'text-foreground')}>
                    <span className={cn('size-2 rounded-full bg-muted-foreground/40', active && (isGoal ? 'bg-chart-5' : 'bg-chart-3'))} />
                    {title}
                  </span>
                  <span className="flex flex-col items-start gap-x-2 gap-y-0.5 sm:flex-row sm:flex-wrap sm:items-baseline">
                    <span className={cn('text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl', !active && 'text-muted-foreground')}>
                      {count}
                    </span>
                    <Comparison metric={group} />
                  </span>
                </button>
              );
            })}
          </div>
          {live !== null && !paused && (
            <div className="flex min-w-0 items-center gap-2 sm:grid sm:justify-items-end sm:gap-1">
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="size-1.5 rounded-full bg-success ring-4 ring-success/10" />{t('Last 5 min', 'Letzte 5 Min.')}
              </span>
              <span className="font-medium tabular-nums sm:text-xl">{live.toLocaleString(locale)} <span className="text-xs font-normal text-muted-foreground">{showGoals ? t('hits', 'Treffer') : t('requests', 'Abrufe')}</span></span>
            </div>
          )}
        </CardHeader>
        <CardContent className="grid gap-4">
          {selected && <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button className="min-w-0" size="sm" variant="secondary" onClick={() => choose(selected.key)} aria-label={t('Clear filter', 'Filter entfernen')}>
              <span className="truncate">{name}</span><X data-icon="inline-end" />
            </Button>
            <span className="text-sm font-medium tabular-nums">{values.some(v => v !== null) ? selected.total.toLocaleString(locale) : '–'} {label}</span>
            <Comparison metric={selected} />
            {frequency !== null && <span className="text-xs text-muted-foreground tabular-nums">
              {t('{count} hits per 100 page requests', '{count} Treffer je 100 Seitenabrufe', {
                count: frequency.toLocaleString(locale, { maximumSignificantDigits: 3 }),
              })}
            </span>}
          </div>}
          {hasData && values.some(v => v !== null)
            ? <AnalyticsChart key={range + filter} projectId={projectId} report={report} range={range} values={values}
                previous={comparing ? series.previousValues : null} onCompare={() => setCompare(!comparing)}
                label={selected ? name : label} goals={showGoals} />
            : <Empty className="min-h-56 border bg-muted/10">
              <EmptyHeader>
                <EmptyTitle>{paused ? t('Measurement paused', 'Messung pausiert') : t('No measurements yet', 'Noch keine Messwerte')}</EmptyTitle>
                <EmptyDescription>{readOnly ? t('Analytics excludes protected and redirected domains.', 'Geschützte und weitergeleitete Domains sind ausgenommen.') : paused
                  ? t('Resume in settings to collect new data.', 'Setze die Messung in den Einstellungen fort.')
                  : t('The worker checks the counters every 30 seconds. This view updates automatically.', 'Der Worker prüft die Zähler alle 30 Sekunden. Die Ansicht aktualisiert sich automatisch.')}</EmptyDescription>
              </EmptyHeader>
            </Empty>}
        </CardContent>
      </Card>
      {!comparing && (discovery || Boolean(report.traffic?.rows.length)) &&
        <TrafficBreakdown key={range} rows={report.traffic?.rows ?? []} />}
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
        <Ranking rows={pages.rows} total={pages.total} goals={false} select={choose} selection={filter} onAction={readOnly || discovery ? undefined : onSettings} />
        <Ranking rows={goals.rows} total={goals.total} goals recentSince={recentSince}
          select={choose} selection={filter} onAction={readOnly ? undefined : onAdd} />
      </div>
      <details className="group text-sm text-muted-foreground">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-sm focus-visible:outline-ring">
          <Info className="size-4" />{t('How are hits counted?', 'Was zählt als Treffer?')}
          <ChevronDown className="size-4 transition-transform group-open:rotate-180" />
        </summary>
        <Alert className="mt-3">
          <GitBranch />
          <AlertTitle>{t('Requests reaching your server', 'Anfragen an deinen Server')}</AlertTitle>
          <AlertDescription>
            {t('Page requests count successful document loads. Cached responses and browser-only navigation may be missing. Reloads and some bots count again. Page trends group paths without dedicated counters under Other pages.',
              'Gezählt werden erfolgreiche Dokumentabrufe. Cachetreffer und rein lokale Seitenwechsel können fehlen. Neuladen und manche Bots zählen mit. Im Zeitverlauf erscheinen Pfade ohne eigenen Zähler unter „Weitere Seiten“.')}
            {' '}{t('Discovery uses hourly totals. It can miss requests. Sensitive paths and excess values are grouped. A missing referrer can mean direct traffic or a browser restriction. UTM shares use only requests with the chosen tag.',
              'Die automatische Erkennung nutzt Stundensummen und kann Abrufe verpassen. Sensible Pfade und überzählige Werte werden gruppiert. Ein fehlender Referrer kann einen Direktaufruf oder eine Browsereinstellung bedeuten. UTM-Anteile beziehen sich auf Abrufe mit dem gewählten Parameter.')}
            {' '}{t('Select a goal to see its hits per 100 page requests for the same period. Repeat submissions can push this number above 100. Hits do not measure unique visitors or verify payments.',
              'Wähle ein Ziel, um seine Treffer je 100 Seitenabrufe im selben Zeitraum zu sehen. Mehrere Anfragen pro Aufruf können zu Werten über 100 führen. Treffer belegen weder einzelne Besucher noch Zahlungen.')}
          </AlertDescription>
        </Alert>
      </details>
    </>
  );
}
