export type AnalyticsRange = '24h' | '7d' | '30d';

export interface AnalyticsGoal {
  name: string;
  path: string;
  method: 'GET' | 'POST';
  status: number;
}

export interface AnalyticsConfig {
  enabled: boolean;
  discovery?: boolean;
  pages: string[];
  goals: AnalyticsGoal[];
}

export interface AnalyticsMetric {
  key: string;
  method: 'GET' | 'POST';
  path: string | null;
  status: number;
  goal: string | null;
  startedAt: number;
  total: number;
  comparableTotal: number | null;
  comparableValues: number[] | null;
  previousValues: number[] | null;
  previous: number | null;
  live: number | null;
  values: Array<number | null>;
}

export interface TrafficRow {
  dimension: string;
  value: string;
  total: number;
}

export interface AnalyticsReport {
  traffic?: { start: number; rows: TrafficRow[] };
  changedAt: number | null;
  lastSampleAt: number | null;
  since: number | null;
  coverage: number;
  comparisonAvailable: boolean;
  comparisonStart: number | null;
  series: AnalyticsMetric[];
  buckets: number[];
  deployments: Array<{ id: string; at: number; rollback: boolean }>;
}

export interface DomainAnalytics {
  config: AnalyticsConfig;
  generation: string;
  report: AnalyticsReport | null;
  now: number;
}
