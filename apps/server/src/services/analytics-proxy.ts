import { createHash } from "node:crypto";
import { scheduler, setTimeout as delay } from "node:timers/promises";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { analyticsEligible, analyticsSeries, type AnalyticsSeries, type AnalyticsSettings } from "./analytics-rules.js";
import { AnalyticsStore } from "./analytics-store.js";
import { updatePending } from "./control-plane-updates.js";

const scrapeIntervalMs = 30_000;
const maxScrapeBytes = 16 * 1024 * 1024;
export const analyticsRevisionHeader = "X-Shelter-Analytics-Revision";

// Traefik omits counters until the first hit. A marker on the private
// endpoint distinguishes a quiet site from a stale proxy configuration.
export function analyticsRevision(routers: string[]) {
  return createHash("sha256").update(routers.toSorted().join("\n")).digest("hex");
}

export function analyticsRouters(domainId: string, settings: AnalyticsSettings) {
  // A new generation on pause, rule change or erase ensures an old counter
  // cannot be attributed to the next configuration, even during proxy reload.
  return analyticsSeries(settings).map(series => ({
    name: "analytics-" + createHash("sha256")
      .update(JSON.stringify([domainId, settings.generation, series.key])).digest("hex").slice(0, 32),
    series
  }));
}

export function analyticsRouterRule(series: AnalyticsSeries): string {
  // Paths have already passed analyticsSettingsSchema's literal-only grammar.
  const path = series.path === null
    ? "!PathRegexp(`(?i)^/(api|_shelter|_next|healthz?|readyz?|metrics)(/|$)`)"
    : series.path === "/" ? "Path(`/`)" : `(Path(\`${series.path}\`) || Path(\`${series.path}/\`))`;
  if (series.method === "POST") return `Method(\`POST\`) && ${path}`;
  return [
    "Method(`GET`)", path,
    "Header(`Sec-Fetch-Dest`, `document`)",
    "!HeaderRegexp(`Sec-Purpose`, `(?i)prefetch`)",
    "!HeaderRegexp(`Purpose`, `(?i)prefetch`)"
  ].join(" && ");
}

async function readCounters(response: Response, expected: Map<string, AnalyticsSeries>) {
  if (!response.ok || !response.body || response.headers.get(analyticsRevisionHeader) !== analyticsRevision([...expected.keys()])) {
    await response.body?.cancel();
    throw new Error("Analytics endpoint unavailable");
  }
  const counters = new Map<string, number>();
  let startedAt = 0;
  let bytes = 0;
  let pending = "";
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxScrapeBytes) throw new Error("Analytics response too large");
      const lines = (pending + decoder.decode(value, { stream: true })).split("\n");
      pending = lines.pop()!;
      if (pending.length > 4096) throw new Error("Invalid analytics response");
      for (const line of lines) {
        if (line.startsWith("process_start_time_seconds ")) {
          startedAt = Math.round(Number(line.split(" ")[1]) * 1000);
        }
        if (!line.startsWith("traefik_router_requests_total{")) continue;
        // Only accept the simple labels emitted by Traefik for Shelter routes.
        // Never derive new series, names, or dimensions from the scrape.
        const name = /[{,]router="(analytics-[a-f0-9]{32})@file"/.exec(line)?.[1];
        if (!name) continue;
        const series = expected.get(name);
        if (!series || !line.includes(`method="${series.method}"`) || !line.includes(`code="${series.status}"`)) continue;
        const count = Number(/\} (\S+)$/.exec(line)?.[1]);
        const sum = (counters.get(name) ?? 0) + count;
        if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(sum)) {
          throw new Error("Invalid analytics counter");
        }
        counters.set(name, sum);
      }
    }
  } finally {
    await reader.cancel();
  }
  if (pending || !Number.isSafeInteger(startedAt) || startedAt <= 0) throw new Error("Incomplete analytics response");
  return { counters, startedAt };
}

export async function collectAnalytics(config: AppConfig, database: Database, signal: AbortSignal, request: typeof fetch = fetch) {
  const store = new AnalyticsStore(database);
  const targets = database.sqlite.transaction(() =>
    store.enabledDomains().filter(domain => analyticsEligible(database, domain)).flatMap(domain => {
      const settings = store.settings(domain.id);
      return settings.enabled
        ? [{ domainId: domain.id, generation: settings.generation, routers: analyticsRouters(domain.id, settings) }]
        : [];
    })
  )();
  if (!targets.length) return;
  const expected = new Map(targets.flatMap(target => target.routers.map(({ name, series }) => [name, series] as const)));
  const response = await request("http://traefik:9100/metrics", {
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)])
  });
  const { counters, startedAt } = await readCounters(response, expected);
  const now = Date.now();
  // Keep the worker responsive when many customer domains share one app.
  const batchSize = 32;
  for (let offset = 0; offset < targets.length; offset += batchSize) {
    if (offset > 0) await scheduler.yield();
    if (signal.aborted || updatePending(config)) return;
    for (const { domainId, generation, routers } of targets.slice(offset, offset + batchSize)) {
      const values = Object.fromEntries(routers.map(({ name, series }) => [series.key, counters.get(name) ?? 0]));
      store.record(domainId, generation, values, now, startedAt);
    }
  }
}

export async function runAnalytics(config: AppConfig, database: Database, signal: AbortSignal) {
  let nextPrune = 0;
  while (!signal.aborted) {
    try {
      if (!updatePending(config)) {
        const now = Date.now();
        if (now >= nextPrune) {
          const more = new AnalyticsStore(database).prune(now);
          nextPrune = now + (more ? scrapeIntervalMs : 60 * 60_000);
        }
        await collectAnalytics(config, database, signal);
      }
    } catch {
      // A missed sample becomes a visible gap. Never stop deployments or
      // expose metrics, response bodies or network details in worker logs.
    }
    await delay(scrapeIntervalMs, undefined, { signal, ref: false }).catch(() => {});
  }
}
