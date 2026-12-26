import { sample } from "./fixtures/server-sample.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { sustainedCpuHealth } from "../src/routes/server-metrics.js";
import { calculateCpuUsage, parseHumanBytes, parseProcMeminfo } from "../src/services/server-metrics.js";

const temporaryDirectories: string[] = [];

function testDatabase() {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "shelter-metrics-"));
  temporaryDirectories.push(dataDirectory);
  const config = loadConfig({
    NODE_ENV: "test",
    DATA_DIR: dataDirectory,
    WEB_DIST: path.join(dataDirectory, "missing-web"),
    ADMIN_EMAIL: "admin@example.com",
    ADMIN_PASSWORD: "correct horse battery staple",
    APP_SECRET: "m".repeat(64),
    LOG_LEVEL: "silent"
  });
  return { config, database: new Database(config) };
}


afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("server metrics parsing", () => {
  it("parses Docker byte units, proc memory and CPU deltas", () => {
    expect(parseHumanBytes("3.387MiB")).toBe(Math.round(3.387 * 1_048_576));
    expect(parseHumanBytes("57.9kB")).toBe(57_900);
    expect(parseHumanBytes("1 GiB")).toBe(1_073_741_824);
    expect(parseHumanBytes("invalid")).toBe(0);

    const memory = parseProcMeminfo("MemTotal:       3900684 kB\nMemAvailable:   2000000 kB\nSwapTotal:      500000 kB\nSwapFree:       450000 kB\n");
    expect(memory.get("MemTotal")).toBe(3_900_684 * 1_024);
    expect(memory.get("SwapFree")).toBe(450_000 * 1_024);
    expect(calculateCpuUsage({ idle: 50, total: 100 }, { idle: 80, total: 200 })).toBe(70);
    expect(calculateCpuUsage({ idle: 50, total: 100 }, { idle: 50, total: 100 })).toBeNull();
  });

  it("only treats recent contiguous CPU samples as sustained load", () => {
    const now = Date.now();
    const intervalSeconds = 15;
    const contiguous = [
      sample(now, { cpu_usage_percent: 96 }),
      sample(now - 15_000, { cpu_usage_percent: 97 }),
      sample(now - 30_000, { cpu_usage_percent: 98 })
    ];

    expect(sustainedCpuHealth(contiguous, now, intervalSeconds)).toBe("critical");
    expect(sustainedCpuHealth(contiguous.map((entry) => ({ ...entry, cpu_usage_percent: 85 })), now, intervalSeconds)).toBe("warning");
    expect(sustainedCpuHealth(contiguous.map((entry, index) => ({
      ...entry,
      cpu_usage_percent: index === 1 ? 40 : entry.cpu_usage_percent
    })), now, intervalSeconds)).toBe("healthy");

    const stale = contiguous.map((entry) => ({ ...entry, sampled_at: entry.sampled_at - 60_000 }));
    expect(sustainedCpuHealth(stale, now, intervalSeconds)).toBe("unknown");
    expect(sustainedCpuHealth([
      contiguous[0]!,
      contiguous[1]!,
      { ...contiguous[2]!, sampled_at: now - 60_000 }
    ], now, intervalSeconds)).toBe("unknown");
  });
});

describe("server metrics persistence", () => {
  it("downsamples history and enforces age and row retention", () => {
    const { database } = testDatabase();
    try {
      const now = Date.now();
      for (let index = 0; index < 240; index += 1) {
        database.insertServerMetricSample(sample(now - (239 - index) * 15_000, {
          cpu_usage_percent: index % 100
        }));
      }

      expect(database.latestServerMetricSample()?.sampled_at).toBe(now);
      expect(database.listRecentServerMetricSamples(3)).toHaveLength(3);
      const history = database.listServerMetricHistory(now - 60 * 60_000, now, 180);
      expect(history.length).toBeLessThanOrEqual(180);
      expect(history[0]?.sampled_at).toBeLessThanOrEqual(history.at(-1)?.sampled_at ?? 0);

      database.pruneServerMetricSamples(now - 10 * 60_000, 20);
      const remaining = database.sqlite.prepare("SELECT COUNT(*) AS count FROM server_metric_samples").get() as { count: number };
      expect(remaining.count).toBe(20);
    } finally {
      database.close();
    }
  });

  it("counts terminal deployments with indexed finished-at and created-at fallback ranges", () => {
    const { database } = testDatabase();
    try {
      const now = Date.now();
      const recent = new Date(now - 60 * 60_000).toISOString();
      const old = new Date(now - 25 * 60 * 60_000).toISOString();
      database.sqlite.prepare(`
        INSERT INTO projects (
          id, name, slug, source_type, root_directory, build_type, dockerfile_path,
          port, healthcheck_path, memory_limit, cpu_limit, created_at, updated_at
        ) VALUES ('prj_metrics', 'Metrics', 'metrics', 'git', '.', 'auto', 'Dockerfile',
          3000, '/', '1g', '1.0', @recent, @recent)
      `).run({ recent });
      const insert = database.sqlite.prepare(`
        INSERT INTO deployments (id, project_id, status, finished_at, created_at)
        VALUES (@id, 'prj_metrics', @status, @finished_at, @created_at)
      `);
      insert.run({ id: "dep_ready_finished_recent", status: "ready", finished_at: recent, created_at: old });
      insert.run({ id: "dep_ready_fallback_recent", status: "ready", finished_at: null, created_at: recent });
      insert.run({ id: "dep_ready_finished_old", status: "ready", finished_at: old, created_at: recent });
      insert.run({ id: "dep_failed_finished_recent", status: "failed", finished_at: recent, created_at: old });
      insert.run({ id: "dep_failed_fallback_old", status: "failed", finished_at: null, created_at: old });

      const counts = database.serverActivityCounts(now);
      expect(counts.deployments_ready_last_24_hours).toBe(2);
      expect(counts.deployments_failed_last_24_hours).toBe(1);

      const indexes = database.sqlite.prepare(`
        SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'deployments'
      `).all() as Array<{ name: string }>;
      expect(indexes.map((index) => index.name)).toContain("deployments_terminal_activity_idx");

      const finishedPlans = database.sqlite.prepare(`
        EXPLAIN QUERY PLAN
        SELECT status FROM deployments
        WHERE status IN ('ready','failed') AND finished_at >= ?
      `).all(recent) as Array<{ detail: string }>;
      const fallbackPlans = database.sqlite.prepare(`
        EXPLAIN QUERY PLAN
        SELECT status FROM deployments
        WHERE status IN ('ready','failed') AND finished_at IS NULL AND created_at >= ?
      `).all(recent) as Array<{ detail: string }>;
      expect(finishedPlans.some((plan) => plan.detail.includes("deployments_terminal_activity_idx"))).toBe(true);
      expect(fallbackPlans.some((plan) => plan.detail.includes("deployments_terminal_activity_idx"))).toBe(true);
    } finally {
      database.close();
    }
  });
});

describe("GET /api/server/metrics", () => {
  it("is session-only, returns collecting during warm-up and bounds history to 180 points", async () => {
    const { config, database } = testDatabase();
    const app = await createApp(config, database);
    try {
      const anonymous = await app.inject({ method: "GET", url: "/api/server/metrics?range=1h" });
      expect(anonymous.statusCode).toBe(401);

      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { email: "admin@example.com", password: "correct horse battery staple" }
      });
      const cookie = login.cookies.find((entry) => entry.name === "shelter_session");
      expect(cookie).toBeDefined();
      const headers = { cookie: `${cookie?.name ?? "shelter_session"}=${cookie?.value ?? ""}` };

      const apiToken = await app.inject({
        method: "POST",
        url: "/api/settings/api-tokens",
        headers: {
          ...headers,
          "x-csrf-token": login.json().csrfToken as string,
          origin: "http://localhost:7080",
          host: "localhost:7080"
        },
        payload: {
          name: "Metrics isolation",
          access: "read",
          expiresInDays: 1,
          currentPassword: "correct horse battery staple"
        }
      });
      expect(apiToken.statusCode).toBe(201);
      const tokenRejected = await app.inject({
        method: "GET",
        url: "/api/server/metrics?range=1h",
        headers: { authorization: `Bearer ${apiToken.json().secret as string}` }
      });
      expect(tokenRejected.statusCode).toBe(403);
      expect(tokenRejected.json().code).toBe("SESSION_REQUIRED");
      const projectResourcesRejected = await app.inject({ url: "/api/projects/not-a-project/resources", headers: { authorization: `Bearer ${apiToken.json().secret as string}` } });
      expect(projectResourcesRejected.statusCode).toBe(403);
      expect(projectResourcesRejected.json().code).toBe("SESSION_REQUIRED");

      const warmup = await app.inject({ method: "GET", url: "/api/server/metrics?range=1h", headers });
      expect(warmup.statusCode).toBe(200);
      expect(warmup.headers["cache-control"]).toBe("no-store");
      expect(warmup.json()).toMatchObject({
        status: "collecting",
        sampledAt: null,
        intervalSeconds: 15,
        range: "1h",
        current: null,
        history: []
      });

      const now = Date.now();
      database.setSetting("worker.heartbeat", new Date(now).toISOString());
      for (let index = 0; index < 240; index += 1) {
        database.insertServerMetricSample(sample(now - (239 - index) * 15_000));
      }
      const response = await app.inject({ method: "GET", url: "/api/server/metrics?range=1h", headers });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      const payload = response.json();
      expect(payload.status).toBe("healthy");
      expect(payload.current).toMatchObject({
        host: { name: "raum-hosting", architecture: "x86_64" },
        cpu: { usagePercent: 20, logicalCores: 2 },
        runtime: {
          dockerAvailable: true,
          dockerVersion: "29.6.1",
          services: { api: "online", worker: "online", traefik: "online", cloudflared: "not_configured" }
        }
      });
      expect(payload.activity).toEqual({
        projects: 0,
        liveProjects: 0,
        domains: 0,
        deployments: { queued: 0, active: 0, readyLast24Hours: 0, failedLast24Hours: 0 }
      });
      expect(payload.health.map((item: { id: string }) => item.id)).toEqual([
        "collector", "worker", "docker", "cpu", "memory", "storage", "traefik", "cloudflared"
      ]);
      expect(payload.history.length).toBeLessThanOrEqual(180);

      for (const heartbeat of ["invalid", new Date(now + 600_000).toISOString(), new Date(now - 90_000).toISOString()]) {
        database.setSetting("worker.heartbeat", heartbeat);
        const offline = await app.inject({ method: "GET", url: "/api/server/metrics", headers });
        expect(offline.json().status).not.toBe("healthy");
        expect(offline.json().operations.connected).toBe(false);
        const health = await app.inject({ method: "GET", url: "/api/healthz" });
        expect(health.json().worker).toBe("offline");
      }

      const invalid = await app.inject({ method: "GET", url: "/api/server/metrics?range=7d", headers });
      expect(invalid.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});


describe("project resource capacity", () => {
  it("calculates project budgets from host measurements and other limits, and bounds increases by physical capacity", async () => {
    const { config, database } = testDatabase();
    const app = await createApp(config, database);
    try {
      const now = new Date().toISOString();
      for (const [id, memory, cpu] of [["target", "2g", "1"], ["other", "4g", "3"]]) {
        database.sqlite.prepare("INSERT INTO projects (id,name,slug,source_type,memory_limit,cpu_limit,created_at,updated_at) VALUES (?,?,?,'git',?,?,?,?)").run(id, id, id, memory, cpu, now, now);
      }
      const url = "/api/projects/target/resources";
      expect((await app.inject({ url })).statusCode).toBe(401);
      const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@example.com", password: "correct horse battery staple" } });
      const headers = { cookie: `shelter_session=${login.cookies[0]!.value}`, "x-csrf-token": login.json().csrfToken as string };
      expect((await app.inject({ url, headers })).json()).toEqual({ sampledAt: null, capacity: null });
      database.insertServerMetricSample(sample(Date.now(), { memory_total_bytes: 128 * 1024 ** 3, memory_available_bytes: 124 * 1024 ** 3, memory_used_bytes: 4 * 1024 ** 3, application_memory_used_bytes: 3.5 * 1024 ** 3, cpu_logical_cores: 96 }));
      const response = await app.inject({ url, headers });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json().capacity).toMatchObject({
        memory: { totalBytes: 128 * 1024 ** 3, availableBytes: 124 * 1024 ** 3, otherProjectLimitsBytes: 4 * 1024 ** 3, systemHeadroomBytes: 1024 ** 3, maximumBytes: 123 * 1024 ** 3 },
        cpu: { totalCores: 96, otherProjectLimitsCores: 3, maximumCores: 93 }
      });
      const patch = (payload: object) => app.inject({ method: "PATCH", url: "/api/projects/target", headers, payload });
      expect((await patch({ memoryLimit: "100g", cpuLimit: "80" })).statusCode).toBe(200);
      expect(database.getProject("target")).toMatchObject({ memory_limit: "100g", cpu_limit: "80" });
      for (const payload of [{ memoryLimit: "129g" }, { cpuLimit: "97" }]) {
        const rejected = await patch(payload);
        expect(rejected.statusCode).toBe(400);
        expect(rejected.json().code).toBe("PROJECT_RESOURCE_CAPACITY_EXCEEDED");
      }
      expect(database.getProject("target")).toMatchObject({ memory_limit: "100g", cpu_limit: "80" });
      // A downsized host must still allow operators to retain or reduce old limits.
      database.insertServerMetricSample(sample(Date.now(), { memory_total_bytes: 32 * 1024 ** 3, cpu_logical_cores: 16 }));
      expect((await patch({ memoryLimit: "100g", cpuLimit: "80" })).statusCode).toBe(200);
      expect((await patch({ memoryLimit: "16g", cpuLimit: "8" })).statusCode).toBe(200);
      database.sqlite.prepare("DELETE FROM server_metric_samples").run();
      database.insertServerMetricSample(sample(Date.now() - 120_000));
      expect((await app.inject({ url, headers })).json()).toEqual({ sampledAt: null, capacity: null });
      const stale = await patch({ memoryLimit: "100g" });
      expect(stale.statusCode).toBe(400);
      expect(stale.json().code).toBe("PROJECT_RESOURCE_CAPACITY_UNAVAILABLE");
    } finally { await app.close(); }
  });
});

describe("CPU inference admission", () => {
  it("requires a fresh worker, enough headroom and an available Docker engine", async () => {
    const { assertInferenceCapacity } = await import("../src/services/inference-capacity.js");
    const { config, database } = testDatabase();
    try {
      const check = () => assertInferenceCapacity(config, database);
      expect(check).toThrow();
      database.setSetting("worker.heartbeat", new Date().toISOString());
      const now = Date.now();
      database.insertServerMetricSample(sample(now - 120_000, { memory_available_bytes: 8 * 1024 ** 3 }));
      expect(check).toThrow();
      database.insertServerMetricSample(sample(now - 3000));
      expect(check).toThrow(/capacity/);
      database.insertServerMetricSample(sample(now - 2000, { memory_available_bytes: 8 * 1024 ** 3, docker_available: 0 }));
      expect(check).toThrow(/measurements/);
      database.insertServerMetricSample(sample(now - 1000, { memory_available_bytes: 8 * 1024 ** 3, memory_total_bytes: 12 * 1024 ** 3 }));
      expect(check).not.toThrow();
    } finally { database.close(); }
  });
});

it("creates an inference upload with explicit limits only after the server is ready", async () => {
  const { config, database } = testDatabase();
  const app = await createApp(config, database);
  try {
    const { zipSync, strToU8 } = await import("fflate");
    const archive = Buffer.from(zipSync({ Dockerfile: strToU8("FROM scratch") }));
    const login = await app.inject({ method: "POST", url: "/api/auth/login",
      payload: { email: config.ADMIN_EMAIL, password: config.ADMIN_PASSWORD } });
    const headers = { cookie: login.cookies.map(c => c.name + "=" + c.value).join("; "), "x-csrf-token": String(login.json().csrfToken) };
    const upload = await app.inject({ method: "POST", url: "/api/uploads", headers, payload: { filename: "model.zip", size: archive.length } });
    const uploadId = upload.json().uploadId;
    await app.inject({ method: "PUT", url: `/api/uploads/${uploadId}/chunks/0`,
      headers: { ...headers, "content-type": "application/octet-stream" }, payload: archive });
    await app.inject({ method: "POST", url: `/api/uploads/${uploadId}/complete`, headers });
    const create = (buildType: string) => app.inject({ method: "POST", url: "/api/projects/upload", headers,
      payload: { name: "Classifier", uploadId, buildType, runtimeProfile: "inference-cpu" } });
    expect((await create("node")).statusCode).toBe(400);
    expect((await create("dockerfile")).json().code).toBe("INFERENCE_METRICS_UNAVAILABLE");
    database.setSetting("worker.heartbeat", new Date().toISOString());
    database.insertServerMetricSample(sample(Date.now(), { memory_available_bytes: 8 * 1024 ** 3, memory_total_bytes: 12 * 1024 ** 3 }));
    const result = await create("dockerfile");
    expect(result.statusCode).toBe(201);
    expect(database.getProject(result.json().project.id)).toMatchObject({ memory_limit: "4g", cpu_limit: "2" });
  } finally { await app.close(); }
});
