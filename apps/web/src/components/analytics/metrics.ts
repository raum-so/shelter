import type { AnalyticsMetric, AnalyticsReport } from '@/api/analytics';

// A GET goal has a matching page series. The two sets must stay disjoint
// even when a chart is filtered to the very same path.
export function summarize(report: AnalyticsReport, goals: boolean) {
  const rows = report.series.filter(row => (row.goal !== null) === goals)
    .sort((a, b) => b.total - a.total);
  const sum = (pick: (row: AnalyticsMetric) => number | null | undefined) => {
    const values = rows.map(pick).filter((value): value is number => value != null);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  return {
    rows,
    total: sum(row => row.total) ?? 0,
    comparableTotal: sum(row => row.comparableTotal),
    comparableValues: report.comparisonAvailable ? report.buckets.map((_, i) => sum(row => row.comparableValues?.[i]) ?? 0) : null,
    previousValues: report.comparisonAvailable ? report.buckets.map((_, i) => sum(row => row.previousValues?.[i]) ?? 0) : null,
    previous: report.comparisonAvailable ? sum(row => row.previous) : null,
    live: sum(row => row.live),
    values: report.buckets.map((_, i) => sum(row => row.values[i])),
  };
}

export function change(total: number, previous: number | null, locale: string) {
  if (!previous) return null;
  return (total / previous - 1).toLocaleString(locale, {
    style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 1,
  });
}

// Never dilute a new goal with requests from before it existed. A POST
// endpoint can have multiple hits per page, so this is not a percentage.
export function hitsPerHundred(goal: AnalyticsMetric, requests: number, start: number) {
  if (!goal.goal || requests <= 0 || goal.startedAt > start) return null;
  return 100 * goal.total / requests;
}

// Preserve missing intervals. Connecting them would imply uninterrupted coverage.
export function chartGeometry(values: Array<number | null>, previous?: number[] | null) {
  const high = Math.max(1, ...values.map(v => v ?? 0), ...(previous ?? []));
  const unit = Math.max(1, 10 ** Math.floor(Math.log10(high / 4)) / 5);
  const step = Math.ceil(high / 4 / unit) * unit;
  const ceiling = step * 4;
  const x = (index: number) => index / Math.max(1, values.length - 1) * 100;
  const y = (value: number) => (1 - value / ceiling) * 100;
  const paths: { line: string; first: number; last: number }[] = [];
  values.forEach((value, i) => {
    if (value === null) return;
    const previous = paths.at(-1);
    const point = x(i) + ' ' + y(value);
    if (!previous || previous.last + 1 !== i) paths.push({ line: 'M' + point, first: i, last: i });
    else {
      previous.line += ' L' + point;
      previous.last = i;
    }
  });
  const reference = previous?.map((value, i) => (i ? 'L' : 'M') + x(i) + ' ' + y(value)).join(' ');
  return { paths, reference, x, y, step };
}
