import { useState } from 'react';
import { ArrowDownLeft, ChevronLeft, ChevronRight, FileText, Search } from 'lucide-react';
import type { TrafficRow } from '@/api/analytics';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

const perPage = 6;

function Breakdown({ rows, dimension }: { rows: TrafficRow[]; dimension: string }) {
  const { t, locale } = useI18n();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const pages = dimension === 'page';
  const names = new Map([
    [':direct', t('Direct / unknown', 'Direkt / unbekannt')],
    [':internal', t('Same domain', 'Eigene Domain')],
    [':hidden', t('Redacted', 'Ausgeblendet')],
    [':other', t('Other values', 'Weitere Werte')],
  ]);
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const matches = rows.map(row => ({ ...row, label: names.get(row.value) ?? row.value }))
    .filter(row => row.label.toLowerCase().includes(query.trim().toLowerCase()));
  const last = Math.max(0, Math.ceil(matches.length / perPage) - 1);
  const current = Math.min(index, last);
  const start = current * perPage;
  const search = pages ? t('Find a page', 'Seite suchen') : t('Find a source', 'Quelle suchen');
  return (
    <CardContent className="grid min-w-0 gap-3">
      {rows.length > perPage && <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" className="pl-9" placeholder={search} aria-label={search}
          value={query} onChange={event => { setQuery(event.target.value); setIndex(0); }} />
      </div>}
      {matches.length ? <ol start={start + 1} className="grid min-w-0 gap-1">
        {matches.slice(start, start + perPage).map(({ label, value, total: amount }) => {
          const share = amount / total;
          return (
            <li key={value} className="relative isolate flex min-h-10 min-w-0 items-center gap-2 rounded-md px-2.5 py-2 tabular-nums">
              <span aria-hidden="true" style={{ width: share * 100 + '%' }}
                className={cn('absolute inset-y-0 left-0 -z-10 rounded-md border-l-2 motion-safe:transition-[width] motion-safe:duration-300',
                  pages ? 'border-chart-3/60 bg-chart-3/10' : 'border-chart-2/60 bg-chart-2/10')} />
              <bdi title={label} className={cn('min-w-0 flex-1 text-[0.8125rem] [overflow-wrap:anywhere]', pages && 'font-mono')}>{label}</bdi>
              <span className="font-medium">{amount.toLocaleString(locale)}</span>
              <span className="w-14 text-right text-xs text-muted-foreground">
                {share.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })}
              </span>
            </li>
          );
        })}
      </ol> : <p role="status" className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
        {query ? t('No results', 'Keine Treffer') : dimension.startsWith('utm_')
          ? t('No requests with this UTM tag in this period.', 'In diesem Zeitraum gab es keine Aufrufe mit diesem UTM-Parameter.')
          : t('Details appear after the first measured page load.', 'Details erscheinen nach dem ersten erfassten Seitenaufruf.')}
      </p>}
      {rows.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
        <span>{dimension.startsWith('utm_')
          ? total === 1 ? t('1 tagged request', '1 Abruf mit Parameter') : t('{count} tagged requests', '{count} Abrufe mit Parameter', { count: total.toLocaleString(locale) })
          : total === 1 ? t('1 page request', '1 Seitenabruf') : t('{count} page requests', '{count} Seitenabrufe', { count: total.toLocaleString(locale) })}</span>
        {last > 0 && <div className="flex items-center gap-2">
          <Button size="icon-sm" variant="outline" aria-label={t('Previous results', 'Vorherige Ergebnisse')}
            disabled={!current} onClick={() => setIndex(current - 1)}><ChevronLeft /></Button>
          <span aria-live="polite">{current + 1} / {last + 1}</span>
          <Button size="icon-sm" variant="outline" aria-label={t('Next results', 'Weitere Ergebnisse')}
            disabled={current === last} onClick={() => setIndex(current + 1)}><ChevronRight /></Button>
        </div>}
      </div>}
    </CardContent>
  );
}

export function TrafficBreakdown({ rows }: { rows: TrafficRow[] }) {
  const { t } = useI18n();
  const [dimension, setDimension] = useState('referrer');
  const dimensions = {
    referrer: t('Referrers', 'Referrer'),
    utm_source: t('UTM source', 'UTM-Quelle'),
    utm_medium: t('UTM medium', 'UTM-Medium'),
    utm_campaign: t('UTM campaign', 'UTM-Kampagne'),
    utm_term: t('UTM term', 'UTM-Suchbegriff'),
    utm_content: t('UTM content', 'UTM-Inhalt'),
    utm_id: t('UTM ID', 'UTM-ID'),
    utm_source_platform: t('UTM source platform', 'UTM-Plattform'),
    utm_creative_format: t('UTM creative format', 'UTM-Werbeformat'),
    utm_marketing_tactic: t('UTM marketing tactic', 'UTM-Marketingtaktik'),
  };
  return (
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="flex min-h-8 items-center gap-2">
            <FileText aria-hidden="true" className="size-4 text-muted-foreground" />{t('Pages', 'Seiten')}
          </CardTitle>
        </CardHeader>
        <Breakdown rows={rows.filter(row => row.dimension === 'page')} dimension="page" />
      </Card>
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <ArrowDownLeft aria-hidden="true" className="size-4 text-muted-foreground" />{t('Traffic sources', 'Herkunft')}
          </CardTitle>
          <NativeSelect size="sm" value={dimension} onChange={event => setDimension(event.target.value)}
            aria-label={t('Group sources by', 'Herkunft gruppieren nach')}>
            {Object.entries(dimensions).map(([key, title]) =>
              <NativeSelectOption key={key} value={key}>{title}</NativeSelectOption>)}
          </NativeSelect>
        </CardHeader>
        <Breakdown key={dimension} rows={rows.filter(row => row.dimension === dimension)} dimension={dimension} />
      </Card>
    </div>
  );
}
