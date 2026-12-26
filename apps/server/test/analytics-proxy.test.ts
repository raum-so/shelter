import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { analyticsRouters, collectAnalytics } from "../src/services/analytics-proxy.js";
import { AnalyticsStore } from "../src/services/analytics-store.js";
import { reconcileRouting } from "../src/services/routing.js";
import { seedAnalytics } from "./fixtures/analytics.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) close();
});

interface Router {
  rule: string;
  priority?: number;
  service: string;
  entryPoints: string[];
  middlewares: string[];
  observability?: { metrics: boolean };
}

function context() {
  const config = loadConfig({
    NODE_ENV: "test", DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "shelter-proxy-")),
    ADMIN_EMAIL: "admin@example.org", WORKER_CONTROL_IP: "10.40.0.5"
  });
  const database = new Database(config);
  cleanup.push(() => {
    database.close();
    fs.rmSync(config.DATA_DIR, { recursive: true, force: true });
  });
  const settings = seedAnalytics(database);
  const routing = () => {
    reconcileRouting(config, database);
    return parse(fs.readFileSync(config.traefikConfigPath, "utf8")).http;
  };
  const routes = (): Record<string, Router> => routing().routers;
  const headers = (): Record<string, string> => routing().middlewares["analytics-revision"].headers.customResponseHeaders;
  return { config, database, settings, routes, headers, store: new AnalyticsStore(database) };
}

describe("Web analytics routing", () => {
  it("serializes API and worker snapshots before reading and through file publication", () => {
    const { config, database, store, headers } = context();
    const worker = new Database(config);
    worker.sqlite.pragma("busy_timeout = 0");
    const snapshot = vi.spyOn(worker, "listRoutableProjects");
    try {
      const before = headers();
      const after = database.sqlite.transaction(() => {
        store.reset("dom_analytics");
        const published = headers();
        // WAL readers can still see the previous generation until commit.
        // The worker must acquire a write lock before reading or publishing it.
        expect(() => reconcileRouting(config, worker)).toThrow(/database is locked/);
        expect(snapshot).not.toHaveBeenCalled();
        return published;
      }).immediate();
      expect(after).not.toEqual(before);
      const rename = fs.renameSync;
      vi.spyOn(fs, "renameSync").mockImplementationOnce((source, target) => {
        expect(worker.sqlite.inTransaction).toBe(true);
        rename(source, target);
      });
      reconcileRouting(config, worker);
      expect(snapshot).toHaveBeenCalledOnce();
      expect(parse(fs.readFileSync(config.traefikConfigPath, "utf8")).http.middlewares["analytics-revision"]
        .headers.customResponseHeaders).toEqual(after);
    } finally {
      worker.close();
    }
  });

  it("uses a private worker-only metrics endpoint, defaults other traffic off and discards local access logs", () => {
    const { routes } = context();
    const compose = parse(fs.readFileSync(new URL("../../../compose.yaml", import.meta.url), "utf8"), { merge: true });
    const { api, worker, traefik } = compose.services;
    expect(traefik.ports).toBeUndefined();
    expect(traefik.command).toEqual(expect.arrayContaining([
      "--metrics.prometheus.manualrouting=true", "--metrics.prometheus.addrouterslabels=true",
      "--metrics.prometheus.addentrypointslabels=false", "--metrics.prometheus.addserviceslabels=false",
      "--entrypoints.analytics.address=${TRAEFIK_CONTROL_IP:-10.253.253.3}:9100",
      "--entrypoints.web.observability.metrics=false", "--accesslog.filepath=/dev/null",
      "--entrypoints.traefik.address=:8080", "--entrypoints.traefik.observability.accesslogs=false",
      "--accesslog.fields.defaultmode=drop", "--accesslog.fields.headers.defaultmode=drop",
      "--entrypoints.web.observability.accesslogs=false", "--entrypoints.analytics.observability.accesslogs=false",
      "--accesslog.otlp.http.endpoint=http://${WORKER_CONTROL_IP:-10.253.253.5}:4318/v1/logs"
    ]));
    expect(api.environment.WORKER_CONTROL_IP).toBe(worker.networks.control.ipv4_address);
    expect(worker.environment.WORKER_CONTROL_IP).toBe(worker.networks.control.ipv4_address);
    const routers = Object.values(routes());
    expect(routers.filter(r => r.entryPoints.includes("analytics"))).toEqual([{
      rule: "ClientIP(`10.40.0.5/32`) && Method(`GET`) && Path(`/metrics`)",
      entryPoints: ["analytics"], middlewares: ["analytics-revision"], service: "prometheus@internal"
    }]);
    expect(routers.filter(r => r.entryPoints.includes("web")).map(r => r.service)).not.toContain("prometheus@internal");
  });

  it("counts each document through one rule and preserves external HTTPS and noindex on every matching route", () => {
    const { database, routes, store, settings } = context();
    database.sqlite.exec(`
      UPDATE domains SET seo_indexing = 0;
      INSERT INTO external_domains (domain_id, zone_id, cname_target, verification_token, phase)
      VALUES ('dom_analytics', 'zone', 'panel.example', 'test', 'active');
      INSERT INTO domains (id, project_id, hostname, status, created_at)
      VALUES ('dom_disabled', 'prj_analytics', 'unmeasured.example', 'active', datetime('now'));
    `);
    store.configure("dom_analytics", { enabled: true, pages: ["/success"], goals: settings.goals });
    const all = routes();
    const measured = Object.entries(all).filter(([, router]) => router.observability?.metrics);
    expect(measured).toHaveLength(3);
    const canonical = all["prj-analytics-dom-analytics"]!;
    expect(canonical.middlewares).toEqual(["external-https", "noindex-prj-analytics-dom-analytics", "secure-headers", "compress"]);
    for (const [name, router] of measured) {
      expect(name).toMatch(/^analytics-[a-f0-9]{32}$/);
      expect(router.entryPoints).toEqual(["web"]);
      expect(router.service).toBe(canonical.service);
      expect(router.middlewares).toEqual(canonical.middlewares);
      expect(router.rule.startsWith("Host(`studio.example`) && ")).toBe(true);
    }
    const rules = measured.map(([, r]) => r);
    const page = rules.find(r => r.rule.includes("Path(`/success`)"))!;
    expect(page.rule).toContain("(Path(`/success`) || Path(`/success/`))");
    expect(page.rule).toContain("Header(`Sec-Fetch-Dest`, `document`)");
    expect(page.rule).toContain("!HeaderRegexp(`Sec-Purpose`, `(?i)prefetch`)");
    const other = rules.find(r => r.rule.includes("!PathRegexp"))!;
    expect(other.rule).toContain("api|_shelter|_next|healthz?|readyz?|metrics");
    expect(page.priority).toBeGreaterThan(other.priority!);
    expect(rules.find(r => r.rule.includes("Method(`POST`)"))?.rule)
      .toBe("Host(`studio.example`) && Method(`POST`) && (Path(`/api/signup`) || Path(`/api/signup/`))");
  });

  it.each([
    "UPDATE domains SET password_protection_enabled=1",
    "UPDATE domains SET status='pending'",
    "UPDATE deployments SET runtime_kind='files'",
    "INSERT INTO project_deletions VALUES ('prj_analytics', 'failed', NULL, datetime('now'), datetime('now'))"
  ])("excludes unmeasurable projects and never scrapes when none remain (%s)", async sql => {
    const { config, database, routes } = context();
    database.sqlite.exec(sql);
    expect(Object.keys(routes()).some(key => key.startsWith("analytics-"))).toBe(false);
    const request = vi.fn<typeof fetch>();
    await collectAnalytics(config, database, new AbortController().signal, request);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("Web analytics worker", () => {
  it("maps allowlisted totals by generation, method and status, including zero and split samples", async () => {
    const { config, database, settings, store, headers } = context();
    const targets = analyticsRouters("dom_analytics", settings);
    const signup = targets.find(r => r.series.method === "POST")!;
    const goal = targets.find(r => r.series.path === "/success")!;
    const values = Object.fromEntries(targets.map(r => [r.series.key, 0]));
    values[signup.series.key] = 4;
    values[goal.series.key] = 11;
    const metric = (router: string, method: string, code: number, count: number, protocol = "http") =>
      `traefik_router_requests_total{code="${code}",method="${method}",protocol="${protocol}",router="${router}@file",service="prj-analytics@file"} ${count}\n`;
    const body = [
      "process_start_time_seconds 1.79706124628e+09\n",
      metric(signup.name, "POST", 201, 4), metric(signup.name, "POST", 400, 6), metric(signup.name, "GET", 201, 8),
      metric(goal.name, "GET", 200, 8), metric(goal.name, "GET", 200, 3, "https"), metric(goal.name, "GET", 302, 2),
      metric("panel", "GET", 200, 1)
    ].join("");
    const active = headers();
    const request = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(body.slice(0, 100)));
        controller.enqueue(Buffer.from(body.slice(100)));
        controller.close();
      }
    }), { headers: active }));
    const record = vi.spyOn(AnalyticsStore.prototype, "record");
    const signal = new AbortController().signal;
    await collectAnalytics(config, database, signal, request);
    expect(request).toHaveBeenCalledWith("http://traefik:9100/metrics", { redirect: "error", signal: expect.any(AbortSignal) });
    expect(record).toHaveBeenCalledWith("dom_analytics", settings.generation, values, expect.any(Number), 1797061246280);
    store.reset("dom_analytics");
    await expect(collectAnalytics(config, database, signal, request)).rejects.toThrow();
    expect(store.report("dom_analytics", "24h", Date.now()).lastSampleAt).toBeNull();
    expect(record).toHaveBeenCalledOnce();
    await collectAnalytics(config, database, signal,
      async () => new Response("process_start_time_seconds 1.79706124628e+09\n", { headers: headers() }));
    expect(record).toHaveBeenLastCalledWith("dom_analytics", store.settings("dom_analytics").generation,
      Object.fromEntries(targets.map(r => [r.series.key, 0])), expect.any(Number), 1797061246280);
  });

  it("never records partial, invalid, oversized or aborted scrapes as a zero-traffic period", async () => {
    const { config, database, settings, headers } = context();
    const init = { headers: headers() };
    const record = vi.spyOn(AnalyticsStore.prototype, "record");
    const controller = new AbortController();
    const name = analyticsRouters("dom_analytics", settings)[0]!.name;
    const valid = "process_start_time_seconds 1750000000\n";
    const block = Buffer.from(("#" + " ".repeat(1022) + "\n").repeat(64));
    let remaining = 257;
    const oversized = new Response(new ReadableStream({
      start(controller) { controller.enqueue(Buffer.from(valid)); },
      pull(controller) {
        controller.enqueue(block);
        if (--remaining === 0) controller.close();
      }
    }), init);
    for (const response of [
      new Response(valid, { ...init, status: 503 }), new Response(valid), new Response("", init),
      new Response(valid + "unfinished", init), new Response(valid + "a".repeat(4097), init), oversized,
      new Response(valid + `traefik_router_requests_total{code="200",method="GET",router="${name}@file"} NaN\n`, init)
    ]) {
      await expect(collectAnalytics(config, database, controller.signal, async () => response)).rejects.toThrow();
    }
    await collectAnalytics(config, database, controller.signal, async () => {
      controller.abort();
      return new Response(valid, init);
    });
    expect(record).not.toHaveBeenCalled();
  });

  it("checks the updater again between batches and skips the remaining domains", async () => {
    const { config, database, store, headers } = context();
    const insert = database.sqlite.prepare(`
      INSERT INTO domains (id, project_id, hostname, status, created_at)
      VALUES (?, 'prj_analytics', ?, 'active', datetime('now'))
    `);
    for (let i = 0; i < 32; i++) {
      insert.run("d" + i, "app" + i + ".example");
      store.configure("d" + i, { enabled: true, pages: [], goals: [] });
    }
    const record = vi.spyOn(AnalyticsStore.prototype, "record").mockImplementationOnce(() => {
      fs.mkdirSync(config.UPDATE_REQUESTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(config.UPDATE_REQUESTS_DIR, "request.json"), JSON.stringify({
        id: "c".repeat(32), tag: "v1.0.0", fromVersion: "0.8.2"
      }));
    });
    await collectAnalytics(config, database, new AbortController().signal,
      async () => new Response("process_start_time_seconds 1750000000\n", { headers: headers() }));
    expect(record).toHaveBeenCalledTimes(32);
  });
});
