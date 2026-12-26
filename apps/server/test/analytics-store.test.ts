import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import BetterSqlite3 from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { analyticsSeries } from "../src/services/analytics-rules.js";
import { AnalyticsStore } from "../src/services/analytics-store.js";
import { seedAnalytics } from "./fixtures/analytics.js";

const start = Date.UTC(2026, 10, 4, 9);
const minute = 60_000;
const day = 1440 * minute;
const domain = "dom_analytics";
const fixtures: Array<() => void> = [];

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shelter-analytics-"));
  const config = loadConfig({ NODE_ENV: "test", DATA_DIR: dir });
  let db = new Database(config);
  fixtures.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { generation, ...rules } = seedAnalytics(db);
  const store = new AnalyticsStore(db);
  const key = (path: string | null) => analyticsSeries(rules).find(s => s.path === path)!.key;
  const record = (at: number, amount: number, token = generation, process = start - day) =>
    store.record(domain, token, { [key("/success")]: amount }, start + at, process);
  const reopen = () => {
    db.close();
    db = new Database(config);
    return new AnalyticsStore(db);
  };
  return { db, generation, rules, store, key, record, reopen };
}

afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of fixtures.splice(0)) cleanup();
});

describe("AnalyticsStore", () => {
  it("migrates existing domains without opt-in and reopens without losing settings", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shelter-analytics-upgrade-"));
    fixtures.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = loadConfig({ NODE_ENV: "test", DATA_DIR: dir });
    const legacy = new BetterSqlite3(config.databasePath);
    legacy.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, repository_branch TEXT, active_deployment_id TEXT);
      CREATE TABLE domains (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        hostname TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
      );
      INSERT INTO projects VALUES ('old-project', 'main', 'old-deploy');
      INSERT INTO domains VALUES ('old-domain', 'old-project', 'legacy.example', 'active', datetime('now'));
    `);
    legacy.close();
    const db = new Database(config);
    try {
      expect(db.getDomain("old-domain")?.hostname).toBe("legacy.example");
      const store = new AnalyticsStore(db);
      expect(store.enabledDomains()).toEqual([]);
      expect(store.settings("old-domain").enabled).toBe(false);
      db.sqlite.exec(`
        INSERT INTO deployments(id, project_id, status, internal_port, created_at)
        VALUES ('old-deploy', 'old-project', 'ready', 3000, datetime('now'))
      `);
      store.configure("old-domain", { enabled: true, pages: ["/welcome"], goals: [] });
    } finally {
      db.close();
    }
    const reopened = new Database(config);
    try {
      const store = new AnalyticsStore(reopened);
      expect(store.settings("old-domain")).toMatchObject({ enabled: true, pages: ["/welcome"] });
      reopened.sqlite.exec("DELETE FROM projects WHERE id='old-project'");
      expect(store.settings("old-domain").generation).toBe("");
      expect(reopened.sqlite.pragma("foreign_key_check")).toEqual([]);
    } finally {
      reopened.close();
    }
  });

  it("disables invalid persisted rules and rejects late observations after project quarantine", () => {
    const { db, store, record } = setup();
    db.sqlite.exec("INSERT INTO project_deletions VALUES ('prj_analytics', 'failed', NULL, datetime('now'), datetime('now'))");
    record(minute, 2);
    expect(store.report(domain, "24h", start + minute).lastSampleAt).toBeNull();
    db.sqlite.exec("DELETE FROM project_deletions");
    db.sqlite.prepare("UPDATE analytics_domains SET rules=?").run(JSON.stringify({ pages: ["https://example.org"], goals: [] }));
    expect(store.settings(domain).enabled).toBe(false);
    record(minute, 2);
    expect(db.sqlite.prepare("SELECT 1 FROM analytics_buckets").get()).toBeUndefined();
  });

  it("stores zero-traffic coverage once per minute/hour and bounds each expiry pass", () => {
    const { db, store, record } = setup();
    record(30_000, 0);
    record(minute, 0);
    const count = () => db.sqlite.prepare("SELECT count(*) AS n FROM analytics_buckets").pluck().get();
    expect(count()).toBe(2);
    db.sqlite.exec(`
      WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<10001)
      INSERT INTO analytics_buckets(domain_id,resolution,bucket,series,amount)
      SELECT 'dom_analytics',60000,i*60000,'observed_ms',60000 FROM seq
    `);
    expect(store.prune(start + minute)).toBe(true);
    expect(count()).toBe(3);
    expect(store.prune(start + minute)).toBe(false);
    expect(count()).toBe(2);
  });

  it("counts generation-specific first hits, shares GET goals without duplicating document totals and excludes raw input", () => {
    const { db, store, generation, key, reopen } = setup();
    const counts = {
      [key("/")]: 2, [key("/success")]: 3, [key("/api/signup")]: 4, [key(null)]: 5, "untrusted-key": 75
    };
    store.record(domain, generation, counts, start + 30_000, start);
    store.record(domain, generation, counts, start + 60_000, start);
    const persisted = db.sqlite.prepare("SELECT counters FROM analytics_domains").get() as {counters: string};
    expect(persisted.counters).not.toContain("untrusted-key");
    const reload = reopen();
    expect(reload.settings(domain).generation).toBe(generation);
    const report = reload.report(domain, "24h", start + minute);
    const pages = report.series.filter(s => !s.goal);
    expect(pages.reduce((n, s) => n + s.total, 0)).toBe(10);
    expect(new Set(report.series.map(s => s.key)).size).toBe(report.series.length);
    expect(report.series.find(s => s.goal === "Thank you")).toMatchObject({ total: 3, live: 3, previous: null });
    expect(report.series.find(s => s.goal === "Sign up")).toMatchObject({ total: 4, live: 4 });
    expect(report.series.find(s => s.path === "/pricing")?.values.slice(-2)).toEqual([null, 0]);
    expect(report.coverage).toBeCloseTo(1 / 1440, 7);
    expect(report.comparisonAvailable).toBe(false);
    expect(report.comparisonStart).toBeNull();
    expect(report.series.every(s => s.comparableValues === null && s.previousValues === null)).toBe(true);
    expect(report.buckets).toHaveLength(24);
    expect(reload.report(domain, "7d", start + minute).buckets).toHaveLength(28);
    expect(reload.report(domain, "30d", start + minute).buckets).toHaveLength(30);
  });

  it("rebases on restarts, outages and regressions, ignoring stale or malformed samples", () => {
    const { store, record, generation } = setup();
    record(minute, 5);
    record(minute, 100);
    record(minute / 2, 200);
    record(minute * 2, -10);
    record(minute * 2, 2);
    record(minute * 3, 500, generation, start + 2 * minute);
    record(minute * 4, 501, generation, start + 2 * minute);
    record(2 * 60 * minute, 1000, generation, start + 2 * minute);
    const before = store.report(domain, "24h", start + 120 * minute);
    expect(before.series.find(s => s.goal === "Thank you")?.total).toBe(6);
    expect(before.series.find(s => s.goal === "Thank you")?.values.at(-1)).toBeNull();
    expect(before.series.find(s => s.goal === "Thank you")?.live).toBeNull();
    record(121 * minute, 1002, generation, start + 2 * minute);
    const after = store.report(domain, "24h", start + 121 * minute);
    expect(after.series.find(s => s.goal === "Thank you")?.total).toBe(8);
    expect(after.coverage).toBeCloseTo(3 / 1440, 7);
    expect(after.comparisonAvailable).toBe(false);
    expect(store.report(domain, "24h", start + 123 * minute).series.every(s => s.live === null)).toBe(true);
  });

  it("keeps unchanged pages, starts a new goal from zero and folds removed pages into Other", () => {
    const { store, record, rules, generation, key } = setup();
    store.record(domain, generation, { [key(null)]: 2, [key("/pricing")]: 3, [key("/success")]: 4 }, start + minute, start);
    expect(store.configure(domain, rules).generation).toBe(generation);
    const next = store.configure(domain, {
      enabled: true, pages: ["/success"], goals: [{ name: "Pricing", path: "/pricing", status: 200, method: "GET" }]
    }, start + minute);
    record(2 * minute, 500); // Late scrape with the old generation.
    store.record(domain, next.generation, { [key("/pricing")]: 1, [key("/success")]: 2 }, start + 2 * minute, start);
    const first = store.report(domain, "24h", start + 2 * minute);
    expect(first.series.find(s => s.goal === "Pricing")).toMatchObject({ total: 1, startedAt: start + minute });
    expect(first.series.find(s => s.path === "/pricing" && !s.goal)?.startedAt).toBe(start);
    expect(first.series.find(s => s.path === "/pricing" && !s.goal)?.total).toBe(4);
    expect(first.series.find(s => s.path === "/success" && !s.goal)?.total).toBe(6);
    expect(first.series.find(s => s.goal === "Thank you")).toBeUndefined();
    store.configure(domain, { enabled: true, pages: ["/success"], goals: [] }, start + 2 * minute);
    const remaining = store.report(domain, "24h", start + 2 * minute);
    expect(remaining.series.find(s => s.path === null)?.total).toBe(6);
    expect(remaining.series.some(s => s.path === "/pricing")).toBe(false);
  });

  it("invalidates old scrapes on pause and erase and stops permanently on password protection", () => {
    const { db, store, rules, record } = setup();
    record(minute, 2);
    const paused = store.configure(domain, { ...rules, enabled: false }, start + minute);
    record(2 * minute, 100, paused.generation);
    expect(store.enabledDomains()).toEqual([]);
    const resumed = store.configure(domain, rules, start + 2 * minute);
    record(3 * minute, 4, resumed.generation);
    expect(store.report(domain, "7d", start + 3 * minute).series.find(s => s.goal === "Thank you")?.total).toBe(6);
    store.reset(domain, start + 3 * minute);
    record(4 * minute, 200, resumed.generation);
    const cleared = store.report(domain, "24h", start + 4 * minute);
    expect(cleared.since).toBeNull();
    expect(cleared.series.every(s => s.total === 0)).toBe(true);
    const current = store.settings(domain);
    record(4 * minute, 3, current.generation);
    db.sqlite.prepare("UPDATE domains SET password_protection_enabled=1 WHERE id=?").run(domain);
    expect(() => store.configure(domain, rules)).toThrow();
    db.sqlite.prepare("UPDATE domains SET password_protection_enabled=0 WHERE id=?").run(domain);
    record(5 * minute, 200, current.generation);
    expect(store.settings(domain).enabled).toBe(false);
    expect(store.report(domain, "24h", start + 5 * minute).series.find(s => s.goal === "Thank you")?.total).toBe(3);
    db.deleteDomain(domain);
    expect(db.sqlite.prepare("SELECT 1 FROM analytics_domains").get()).toBeUndefined();
    expect(db.sqlite.prepare("SELECT 1 FROM analytics_buckets").get()).toBeUndefined();
  });

  it("reports only successful production deploys and handles retention independently of active rules", () => {
    const { db, store, record } = setup();
    record(minute, 2);
    for (const [id, status, scope, trigger] of [
      ["rollback", "ready", "production", "rollback"], ["preview", "ready", "preview", "manual"],
      ["failed", "failed", "production", "manual"]
    ]) {
      db.sqlite.prepare(`
        INSERT INTO deployments(id, project_id, status, deployment_scope, trigger, created_at, finished_at)
        VALUES (?, 'prj_analytics', ?, ?, ?, ?, ?)
      `).run(id, status, scope, trigger, new Date(start).toISOString(), new Date(start).toISOString());
    }
    expect(store.report(domain, "7d", start + minute).deployments).toEqual([{ id: "rollback", at: start, rollback: true }]);
    store.prune(start + 3 * day);
    expect(db.sqlite.prepare("SELECT DISTINCT resolution FROM analytics_buckets").all()).toEqual([{ resolution: 60 * minute }]);
    store.prune(start + 91 * day);
    expect(db.sqlite.prepare("SELECT 1 FROM analytics_buckets").get()).toBeUndefined();
    expect(store.enabledDomains().map(d => d.id)).toEqual([domain]);
  });

  it("compares adjacent fully covered windows at the boundaries and rejects comparisons after an outage", () => {
    const { db, record, store } = setup();
    db.sqlite.transaction(() => {
      for (let i = 1; i <= 2880; i++) record(i * minute, i + Math.max(0, i - 1440));
    })();
    const report = store.report(domain, "24h", start + 2 * day);
    expect(report.coverage).toBe(1);
    expect(report.comparisonAvailable).toBe(true);
    expect(report.series.find(s => s.goal === "Thank you")).toMatchObject({ previous: 1440, total: 2880, live: 10 });
    record(2880 * minute + 1, 4327);
    const partial = store.report(domain, "24h", start + 2 * day + 1);
    expect(partial.series.find(s => s.goal === "Thank you")).toMatchObject({
      previous: 1440, comparableTotal: 2880, total: 2885,
      previousValues: Array(24).fill(60), comparableValues: Array(24).fill(120)
    });
    expect(partial.comparisonStart).toBe(start + day);
    expect(partial.buckets[0]).toBe(start + day + minute);
    for (const s of partial.series) {
      expect(s.comparableValues).toHaveLength(partial.buckets.length);
      expect(s.previousValues).toHaveLength(partial.buckets.length);
      expect(s.comparableValues?.reduce((sum, n) => sum + n, 0)).toBe(s.comparableTotal);
      expect(s.previousValues?.reduce((sum, n) => sum + n, 0)).toBe(s.previous);
    }
    record(2883 * minute, 4500);
    const interrupted = store.report(domain, "24h", start + 2883 * minute);
    expect(interrupted.comparisonAvailable).toBe(false);
    expect(interrupted.comparisonStart).toBeNull();
    expect(interrupted.series.every(s => s.comparableValues === null && s.previousValues === null)).toBe(true);
  });

  it("keeps the in-progress hour in the chart but out of the 7-day comparison", () => {
    const { db, store, key, generation } = setup();
    const hour = 60 * minute;
    const end = start + 14 * day;
    const add = db.sqlite.prepare("INSERT INTO analytics_buckets VALUES (?, ?, ?, ?, ?)");
    for (let i = 0; i < 14 * 24; i++) {
      add.run(domain, hour, start + i * hour, "observed_ms", hour);
      add.run(domain, hour, start + i * hour, key("/"), i >= 7 * 24 ? 2 : 1);
    }
    add.run(domain, hour, start + 7 * day - hour, key("/pricing"), 3);
    add.run(domain, hour, start + 7 * day, key("/pricing"), 8);
    db.sqlite.prepare("UPDATE analytics_domains SET sampled_at=?, process_started_at=?").run(end, start);
    store.record(domain, generation, { [key("/")]: 10 }, end + 1, start);
    const report = store.report(domain, "7d", end + 1);
    expect(report.series.find(s => s.path === "/")).toMatchObject({
      previous: 168, comparableTotal: 336, total: 344
    });
    expect(report.comparisonAvailable).toBe(true);
    expect(report.comparisonStart).toBe(start + 7 * day);
    expect(report.coverage).toBe(1);
    expect(report.series.find(s => s.path === "/")).toMatchObject({
      previousValues: Array(28).fill(6), comparableValues: Array(28).fill(12)
    });
    expect(report.series.find(s => s.path === "/pricing")).toMatchObject({
      previousValues: [...Array(27).fill(0), 3], comparableValues: [8, ...Array(27).fill(0)]
    });
    db.sqlite.prepare("DELETE FROM analytics_buckets WHERE series='observed_ms' AND bucket=?").run(start);
    const missing = store.report(domain, "7d", end + 1);
    expect(missing.coverage).toBe(1);
    expect(missing.comparisonAvailable).toBe(false);
    expect(missing.comparisonStart).toBeNull();
    expect(missing.series.every(s => s.comparableValues === null && s.previousValues === null)).toBe(true);
  });
});
