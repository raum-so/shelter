import { trafficReport, TRAFFIC_SCHEMA } from "./analytics-traffic.js";
import { randomUUID } from "node:crypto";
import type { Database } from "../lib/database.js";
import { conflict } from "../lib/errors.js";
import type { DomainRow } from "../types/models.js";
import {
  analyticsConfigSchema, analyticsEligible, analyticsSeries, analyticsSettingsSchema, defaultAnalyticsSettings,
  type AnalyticsConfig, type AnalyticsSeries, type AnalyticsSettings
} from "./analytics-rules.js";

export const ANALYTICS_SCHEMA = `
CREATE TABLE IF NOT EXISTS analytics_domains (
  domain_id TEXT PRIMARY KEY REFERENCES domains(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  generation TEXT NOT NULL,
  rules TEXT NOT NULL CHECK(json_valid(rules)),
  changed_at INTEGER NOT NULL,
  series_since TEXT NOT NULL CHECK(json_valid(series_since)),
  since INTEGER,
  sampled_at INTEGER,
  process_started_at INTEGER,
  counters TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(counters))
);
${TRAFFIC_SCHEMA}
CREATE TABLE IF NOT EXISTS analytics_buckets (
  domain_id TEXT NOT NULL REFERENCES analytics_domains(domain_id) ON DELETE CASCADE,
  resolution INTEGER NOT NULL,
  bucket INTEGER NOT NULL,
  series TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount >= 0),
  PRIMARY KEY(domain_id, resolution, bucket, series)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS analytics_expiry ON analytics_buckets(resolution, bucket);

CREATE TRIGGER IF NOT EXISTS analytics_disable_private
AFTER UPDATE OF password_protection_enabled ON domains
WHEN NEW.password_protection_enabled = 1
BEGIN
  UPDATE analytics_domains SET enabled=0, generation=lower(hex(randomblob(16))), counters='{}',
    process_started_at=NULL WHERE domain_id=NEW.id AND enabled=1;
END;
`;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MAX_INTERVAL = 90_000;
const COVERAGE = "observed_ms";
const ranges = {
  "24h": { duration: DAY, step: HOUR, resolution: MINUTE },
  "7d": { duration: 7 * DAY, step: 6 * HOUR, resolution: HOUR },
  "30d": { duration: 30 * DAY, step: DAY, resolution: HOUR }
};

interface DomainStats {
  domain_id: string;
  generation: string;
  enabled: number;
  rules: string;
  changed_at: number;
  series_since: string;
  since: number | null;
  sampled_at: number | null;
  process_started_at: number | null;
  counters: string;
}

type Counts = Record<string, number>;

function settingsFor(row?: DomainStats): AnalyticsSettings {
  if (!row) return defaultAnalyticsSettings();
  const result = analyticsSettingsSchema.safeParse({
    ...JSON.parse(row.rules), enabled: row.enabled === 1, generation: row.generation
  });
  // Rules cross the database boundary again before generating proxy configuration.
  return result.success && result.data.generation ? result.data : defaultAnalyticsSettings();
}

// A goal added to a page that already has traffic starts at zero. The source
// stays shared, but the two series have independent lifetimes.
function reportSeries(sources: AnalyticsSeries[]): AnalyticsSeries[] {
  return [
    ...sources.filter(s => s.method === "GET").map(s => ({ ...s, goal: null })),
    ...sources.filter(s => s.goal !== null).map(s => ({ ...s, key: "goal:" + s.key }))
  ];
}

const floorTo = (time: number, unit: number) => Math.floor(time / unit) * unit;

export class AnalyticsStore {
  constructor(private readonly db: Database) {}

  private row(domainId: string): DomainStats | undefined {
    return this.db.sqlite.prepare("SELECT * FROM analytics_domains WHERE domain_id=?").get(domainId) as DomainStats | undefined;
  }

  settings(domainId: string) {
    return settingsFor(this.row(domainId));
  }

  enabledDomains(): DomainRow[] {
    return this.db.sqlite.prepare(`
      SELECT d.*, CASE WHEN e.domain_id IS NULL THEN 'cloudflare' ELSE 'external' END AS connection
      FROM analytics_domains a JOIN domains d ON a.domain_id=d.id
      LEFT JOIN external_domains e ON e.domain_id=d.id
      WHERE a.enabled=1 AND d.status='active' AND d.password_protection_enabled=0
        AND NOT EXISTS (SELECT 1 FROM domain_redirects r WHERE r.domain_id=d.id)
    `).all() as DomainRow[];
  }

  configure(domainId: string, input: AnalyticsConfig, now = Date.now()): AnalyticsSettings {
    const { enabled, pages, goals, discovery } = analyticsConfigSchema.parse(input);
    return this.db.sqlite.transaction(() => {
      const domain = this.db.getDomain(domainId);
      if (!domain || (enabled && !analyticsEligible(this.db, domain))) {
        throw conflict("Web analytics is unavailable for this domain.", "ANALYTICS_UNAVAILABLE");
      }
      const row = this.row(domainId);
      const rules = JSON.stringify({ pages, goals, discovery });
      if (row && row.enabled === Number(enabled) && row.rules === rules) return settingsFor(row);

      const next = { enabled, pages, goals, discovery, generation: randomUUID() };
      const previousSince: Counts = JSON.parse(row?.series_since ?? "{}");
      const series = reportSeries(analyticsSeries(next));
      const starts = Object.fromEntries(series.map(s => [s.key, previousSince[s.key] ?? now]));
      const removed = reportSeries(analyticsSeries(settingsFor(row))).filter(s => !(s.key in starts));
      if (removed.length) {
        // Folding removed pages into Other preserves historic domain totals.
        const other = series.find(s => s.path === null)!;
        this.db.sqlite.prepare(`
          INSERT INTO analytics_buckets(domain_id,resolution,bucket,series,amount)
          SELECT domain_id,resolution,bucket,?,SUM(amount) FROM analytics_buckets
          WHERE domain_id=? AND series IN (SELECT value FROM json_each(?))
          GROUP BY resolution,bucket
          ON CONFLICT(domain_id,resolution,bucket,series) DO UPDATE SET amount=amount+excluded.amount
        `).run(other.key, domainId, JSON.stringify(removed.filter(s => !s.goal).map(s => s.key)));
        this.db.sqlite.prepare(`
          DELETE FROM analytics_buckets WHERE domain_id=? AND series IN (SELECT value FROM json_each(?))
        `).run(domainId, JSON.stringify(removed.map(s => s.key)));
      }
      this.db.sqlite.prepare(`
        INSERT INTO analytics_domains(domain_id,enabled,generation,rules,changed_at,series_since)
        VALUES (?,?,?,?,?,?)
        ON CONFLICT(domain_id) DO UPDATE SET enabled=excluded.enabled, generation=excluded.generation,
          rules=excluded.rules, changed_at=excluded.changed_at, series_since=excluded.series_since,
          sampled_at=CASE WHEN excluded.enabled=1 THEN NULL ELSE sampled_at END, process_started_at=NULL, counters='{}'
      `).run(domainId, Number(enabled), next.generation, rules, now, JSON.stringify(starts));
      return next;
    }).immediate();
  }

  reset(domainId: string, now = Date.now()): void {
    this.db.sqlite.transaction(() => {
      this.db.sqlite.prepare("DELETE FROM analytics_buckets WHERE domain_id=?").run(domainId);
      this.db.sqlite.prepare("DELETE FROM analytics_traffic WHERE domain_id=?").run(domainId);
      const starts = reportSeries(analyticsSeries(this.settings(domainId))).map(s => [s.key, now]);
      this.db.sqlite.prepare(`
        UPDATE analytics_domains SET generation=?, changed_at=?, series_since=?, since=NULL, sampled_at=NULL,
          process_started_at=NULL, counters='{}' WHERE domain_id=?
      `).run(randomUUID(), now, JSON.stringify(Object.fromEntries(starts)), domainId);
    }).immediate();
  }

  record(domainId: string, generation: string, counters: Counts, now: number, startedAt: number): void {
    this.db.sqlite.transaction(() => {
      const row = this.row(domainId);
      if (!row || !row.enabled || generation !== row.generation || now <= row.changed_at
        || (row.sampled_at !== null && now <= row.sampled_at)) return;
      const domain = this.db.getDomain(domainId);
      const settings = settingsFor(row);
      if (!domain || !settings.enabled || !analyticsEligible(this.db, domain)) return;
      const sources = analyticsSeries(settings);
      const previous: Counts = JSON.parse(row.counters);
      const current: Counts = {};
      // Each generation has unique proxy router names, so its first reading
      // starts at zero. Rebase after outages and restarts instead of spiking.
      const last = row.sampled_at ?? row.changed_at;
      let continuous = now - last <= MAX_INTERVAL && (row.process_started_at === null || row.process_started_at === startedAt);
      for (const { key } of sources) {
        const value = counters[key] ?? 0;
        if (!Number.isSafeInteger(value) || value < 0) return;
        current[key] = value;
        if (value < (previous[key] ?? 0)) continuous = false;
      }
      if (continuous) {
        const add = this.db.sqlite.prepare(`
          INSERT INTO analytics_buckets(domain_id,resolution,bucket,series,amount) VALUES (?,?,?,?,?)
          ON CONFLICT(domain_id,resolution,bucket,series) DO UPDATE SET amount=amount+excluded.amount
        `);
        for (const unit of [MINUTE, HOUR]) {
          // Coverage is elapsed time, not the number of samples. A zero-traffic
          // window is distinguishable from a missing scrape without per-page zeros.
          for (let b = floorTo(last, unit); b < now; b += unit) {
            add.run(domainId, unit, b, COVERAGE, Math.min(b + unit, now) - Math.max(b, last));
          }
          const bucket = floorTo(now - 1, unit);
          for (const s of sources) {
            const delta = current[s.key]! - (previous[s.key] ?? 0);
            if (!delta) continue;
            if (s.method === "GET") add.run(domainId, unit, bucket, s.key, delta);
            if (s.goal) add.run(domainId, unit, bucket, "goal:" + s.key, delta);
          }
        }
      }
      this.db.sqlite.prepare(`
        UPDATE analytics_domains SET sampled_at=?, process_started_at=?, counters=?, since=coalesce(since,?)
        WHERE domain_id=?
      `).run(now, startedAt, JSON.stringify(current), continuous ? last : now, domainId);
    }).immediate();
  }

  // The worker can drain a backlog over multiple polls without holding the
  // shared application database write lock for an unbounded deletion.
  prune(now: number): boolean {
    const limit = 10_000;
    const remove = this.db.sqlite.prepare(`
      DELETE FROM analytics_buckets WHERE (domain_id,resolution,bucket,series) IN (
        SELECT domain_id,resolution,bucket,series FROM analytics_buckets
        WHERE resolution=? AND bucket<? ORDER BY bucket LIMIT ?
      )
    `);
    return this.db.sqlite.transaction(() => {
      const minutes = remove.run(MINUTE, floorTo(now - 2 * DAY, MINUTE), limit);
      const hours = remove.run(HOUR, floorTo(now - 90 * DAY, HOUR), limit);
      const traffic = this.db.sqlite.prepare(`
        DELETE FROM analytics_traffic WHERE rowid IN
          (SELECT rowid FROM analytics_traffic WHERE bucket<? ORDER BY bucket LIMIT ?)
      `).run(floorTo(now - 30 * DAY, HOUR), limit);
      return minutes.changes === limit || hours.changes === limit || traffic.changes === limit;
    }).immediate();
  }

  private slots(domainId: string, resolution: number, step: number, start: number, end: number) {
    const points = this.db.sqlite.prepare(`
      SELECT series, CAST((bucket - @start) / @step AS INTEGER) AS slot, SUM(amount) AS amount
      FROM analytics_buckets
      WHERE domain_id=@domainId AND resolution=@resolution AND bucket>=@start AND bucket<@end
      GROUP BY series, slot
    `).all({ domainId, resolution, start, step, end }) as Array<{ series: string; slot: number; amount: number }>;
    const values = Array.from({ length: (end - start) / step }, (): Counts => ({}));
    for (const point of points) values[point.slot]![point.series] = point.amount;
    return values;
  }

  private comparison(row: DomainStats, duration: number, resolution: number, step: number, sampledAt: number) {
    // Exclude the unfinished minute/hour from BOTH compared periods. This
    // keeps the chart live without comparing a partial hour to a full one.
    const end = floorTo(sampledAt, resolution);
    const start = end - duration;
    if (row.changed_at > start - duration) return null;
    const slots = this.slots(row.domain_id, resolution, step, start - duration, end);
    if (slots.some(slot => slot[COVERAGE] !== step)) return null;
    return { start, previous: slots.slice(0, duration / step), current: slots.slice(duration / step) };
  }

  report(domainId: string, range: keyof typeof ranges, now: number) {
    return this.db.sqlite.transaction(() => {
      const row = this.row(domainId);
      const settings = settingsFor(row);
      const { duration, step, resolution } = ranges[range];
      const end = Math.ceil(now / resolution) * resolution;
      const start = end - duration;
      const buckets = Array.from({ length: duration / step }, (_, i) => start + i * step);
      const values = this.slots(domainId, resolution, step, start, end);

      const lastSampleAt = row?.sampled_at ?? null;
      const fresh = settings.enabled && lastSampleAt !== null && now - lastSampleAt <= MAX_INTERVAL;
      const observed = values.reduce((n, counts) => n + (counts[COVERAGE] ?? 0), 0);
      const coverage = Math.min(1, observed / Math.max(1, (fresh ? lastSampleAt : now) - start));
      const comparison = row && fresh && coverage === 1 ? this.comparison(row, duration, resolution, step, lastSampleAt) : null;
      const liveEnd = Math.ceil((fresh ? lastSampleAt : now) / MINUTE) * MINUTE;
      const recent = this.db.sqlite.prepare(`
        SELECT series, SUM(amount) AS amount FROM analytics_buckets
        WHERE domain_id=? AND resolution=? AND bucket>=? AND bucket<? GROUP BY series
      `).all(domainId, MINUTE, liveEnd - 5 * MINUTE, liveEnd) as Array<{ series: string; amount: number }>;
      const live: Counts = Object.fromEntries(recent.map(r => [r.series, r.amount]));
      const starts: Counts = JSON.parse(row?.series_since ?? "{}");
      const series = reportSeries(analyticsSeries(settings)).map(s => {
        const comparableValues = comparison?.current.map(slot => slot[s.key] ?? 0) ?? null;
        const previousValues = comparison?.previous.map(slot => slot[s.key] ?? 0) ?? null;
        return {
          ...s,
          startedAt: starts[s.key] ?? row?.changed_at ?? now,
          total: values.reduce((sum, slot) => sum + (slot[s.key] ?? 0), 0),
          comparableTotal: comparableValues?.reduce((sum, n) => sum + n, 0) ?? null,
          previous: previousValues?.reduce((sum, n) => sum + n, 0) ?? null,
          comparableValues,
          previousValues,
          live: fresh && live[COVERAGE] ? live[s.key] ?? 0 : null,
          values: values.map((slot, i) => slot[COVERAGE] && buckets[i]! + step > (starts[s.key] ?? 0) ? slot[s.key] ?? 0 : null)
        };
      });

      const markers = this.db.sqlite.prepare(`
        SELECT id, finished_at, trigger FROM deployments
        WHERE project_id=(SELECT project_id FROM domains WHERE id=?) AND deployment_scope='production'
          AND status='ready' AND finished_at>=? AND finished_at<=?
        ORDER BY finished_at DESC LIMIT 100
      `).all(domainId, new Date(start).toISOString(), new Date(now).toISOString()) as Array<{
        id: string; finished_at: string; trigger: string;
      }>;
      return {
        traffic: trafficReport(this.db, domainId, Math.ceil(now / HOUR) * HOUR - duration, now),
        lastSampleAt, changedAt: row?.changed_at ?? null, since: row?.since ?? null, coverage,
        comparisonAvailable: comparison !== null, comparisonStart: comparison?.start ?? null, series, buckets,
        deployments: markers.map(d => ({ id: d.id, at: Date.parse(d.finished_at), rollback: d.trigger === "rollback" }))
      };
    })();
  }
}
