import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { analyticsConfigSchema, analyticsSeries } from "../src/services/analytics-rules.js";
import { seedAnalytics } from "./fixtures/analytics.js";

const goal = { name: "Signup", method: "GET", path: "/success", status: 200 };
const settings = { enabled: true, pages: ["/success/"], goals: [goal] };

describe("Analytics rules", () => {
  it("uses one document counter per canonical page and an independent action counter", () => {
    const rules = analyticsConfigSchema.parse({
      ...settings, goals: [goal, { ...goal, name: "Create", method: "POST", status: 201 }]
    });
    expect(rules.pages).toEqual(["/success"]);
    expect(analyticsSeries(rules).map(({ path, method, goal }) => [path, method, goal])).toEqual([
      [null, "GET", null], ["/success", "GET", "Signup"], ["/success", "POST", "Create"]
    ]);
  });

  it.each(["", "//", "/a//b", "/_shelter/login", "/API/foo", "/_next", "/healthz",
    "/ready", "/metrics", "/success?value=1", "/x#fragment", "/..", "/a%20b", "/:id", "/a\n", "/a|b",
    "/a(", "https://example.org", "/a\\b", "/a" + "b".repeat(120)])("rejects unsafe page %j", path => {
    expect(analyticsConfigSchema.safeParse({ ...settings, pages: [path] }).success).toBe(false);
  });

  it("reserves internal paths for all methods, bounds cardinality and rejects ambiguous goals", () => {
    for (const change of [
      { goals: [{ ...goal, status: 301 }] },
      { goals: [{ ...goal, method: "POST", path: "/_shelter/access" }] },
      { goals: [goal, { ...goal, path: "/other", name: " signup " }] },
      { goals: [goal, { ...goal, name: "Other", path: "/success/" }] },
      { goals: [{ ...goal, method: "DELETE" }] },
      { pages: ["/test", "/test/"] },
      { pages: Array.from({ length: 13 }, (_, i) => "/" + i) },
      { raw: true }
    ]) expect(analyticsConfigSchema.safeParse({ ...settings, ...change }).success).toBe(false);
  });
});

it("scopes reports, editing and reset to a current domain and administrator session", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shelter-goals-"));
  const secret = randomUUID();
  const config = loadConfig({
    NODE_ENV: "test", LOG_LEVEL: "silent", DATA_DIR: temp, WEB_DIST: path.join(temp, "web"),
    ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: secret
  });
  const database = new Database(config);
  const initial = seedAnalytics(database);
  const app = await createApp(config, database);
  const prefix = "/api/projects/prj_analytics";
  const get = prefix + "/analytics?domainId=dom_analytics";
  const edit = prefix + "/domains/dom_analytics/analytics";
  const payload = { generation: initial.generation, config: settings };
  try {
    expect((await app.inject({ url: get })).statusCode).toBe(401);
    const login = await app.inject({
      method: "POST", url: "/api/auth/login", payload: { email: config.ADMIN_EMAIL, password: secret }
    });
    const session = login.cookies.find(c => c.name === "shelter_session")!;
    const cookie = session.name + "=" + session.value;
    const headers = { cookie, "x-csrf-token": String(login.json().csrfToken) };
    const token = await app.inject({
      method: "POST", url: "/api/settings/api-tokens", headers,
      payload: { name: "Analytics privacy", access: "write", expiresInDays: 1, currentPassword: secret }
    });
    expect(token.statusCode).toBe(201);
    const apiHeaders = { authorization: "Bearer " + token.json().secret };
    expect((await app.inject({ url: get, headers: apiHeaders })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: edit, headers: apiHeaders, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: edit, headers: { cookie }, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: edit + "/data", headers: { cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: edit, headers: { ...headers, origin: "https://other.example" }, payload })).statusCode).toBe(403);
    expect((await app.inject({ url: get.replace("prj_analytics", "prj_other"), headers })).statusCode).toBe(404);
    expect((await app.inject({ method: "PUT", url: edit.replace("prj_analytics", "prj_other"), headers, payload })).statusCode).toBe(404);
    expect((await app.inject({ url: get + "&range=1y", headers })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: edit, headers, payload: { ...payload, config: { ...settings, pages: ["//"] } } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: edit, headers, payload })).statusCode).toBe(200);
    const read = await app.inject({ url: get + "&range=24h", headers });
    expect(read.statusCode).toBe(200);
    expect(read.headers["cache-control"]).toBe("no-store");
    expect(read.json().config).toEqual({ ...settings, pages: ["/success"] });
    const generation = read.json().generation;
    expect(generation).not.toBe(initial.generation);
    expect((await app.inject({ method: "PUT", url: edit, headers, payload })).statusCode).toBe(409);
    expect((await app.inject({ method: "DELETE", url: edit + "/data", headers, payload: { generation } })).statusCode).toBe(200);
    const current = (await app.inject({ url: get, headers })).json();
    expect(current.generation).not.toBe(generation);
    expect(current.report.lastSampleAt).toBeNull();

    const routingPath = config.traefikConfigPath;
    config.traefikConfigPath = path.join(routingPath, "invalid-path");
    const pause = { generation: current.generation, config: { ...settings, enabled: false } };
    expect((await app.inject({ method: "PUT", url: edit, headers, payload: pause })).statusCode).toBe(500);
    config.traefikConfigPath = routingPath;
    expect((await app.inject({ url: get, headers })).json().config.enabled).toBe(true);
    database.sqlite.exec("UPDATE deployments SET runtime_kind = 'files'");
    expect((await app.inject({ method: "PUT", url: edit, headers, payload: { ...payload, generation: current.generation } })).statusCode).toBe(409);
    expect((await app.inject({ method: "PUT", url: edit, headers, payload: pause })).statusCode).toBe(200);
  } finally {
    await app.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
