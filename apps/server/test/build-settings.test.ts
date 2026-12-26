import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";

const password = "correct horse battery staple";
const contexts: Array<{ app: Awaited<ReturnType<typeof createApp>>; directory: string }> = [];

async function context(memory = "6g") {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "shelter-build-settings-"));
  const config = loadConfig({ NODE_ENV: "test", DATA_DIR: directory, WEB_DIST: path.join(directory, "missing"),
    ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: password, APP_SECRET: "b".repeat(64), LOG_LEVEL: "silent",
    BUILD_MEMORY: memory, BUILD_MEMORY_SWAP: memory });
  const database = new Database(config);
  const app = await createApp(config, database);
  contexts.push({ app, directory });
  database.setSetting("worker.heartbeat", new Date().toISOString());
  database.setSetting("worker.build-memory", memory);
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@example.com", password } });
  const headers = { cookie: `shelter_session=${login.cookies[0]!.value}`, "x-csrf-token": login.json().csrfToken as string };
  const read = () => app.inject({ url: "/api/settings/builds", headers });
  const save = (memoryLimit: unknown, currentPassword = password) => app.inject({
    method: "PUT", url: "/api/settings/builds", headers, payload: { memoryLimit, currentPassword }
  });
  return { app, database, config, headers, read, save };
}

afterEach(async () => {
  for (const { app, directory } of contexts.splice(0)) {
    await app.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("administrator build memory settings", () => {
  it("persists selections through 6 GB, reports pending application and restores the server default", async () => {
    const c = await context();
    const initial = await c.read();
    expect(initial.statusCode).toBe(200);
    expect(initial.headers["cache-control"]).toBe("no-store");
    expect(initial.json()).toMatchObject({ memoryLimit: null, effectiveMemory: "6g", pending: false,
      availableOptions: ["1g", "2g", "3g", "4g", "5g", "6g"] });
    expect((await c.save("2g")).json()).toMatchObject({ memoryLimit: "2g", effectiveMemory: "2g", appliedMemory: "6g", pending: true });
    expect((await c.read()).json().memoryLimit).toBe("2g");
    // Reopening the real persisted store verifies restart persistence.
    const reopened = new Database(c.config);
    try { expect(reopened.getSetting("system.build-memory")).toBe("2g"); } finally { reopened.close(); }
    expect((await c.save("6g")).json()).toMatchObject({ memoryLimit: "6g", effectiveMemory: "6g" });
    expect((await c.save(null)).json()).toMatchObject({ memoryLimit: null, effectiveMemory: "6g" });
    expect(c.database.getSetting("system.build-memory")).toBeUndefined();
  });

  it("requires browser session, CSRF and current password, and denies personal tokens", async () => {
    const c = await context();
    expect((await c.app.inject({ url: "/api/settings/builds" })).statusCode).toBe(401);
    expect((await c.app.inject({ method: "PUT", url: "/api/settings/builds", headers: { cookie: c.headers.cookie },
      payload: { memoryLimit: "3g", currentPassword: password } })).statusCode).toBe(403);
    expect((await c.save("3g", "wrong")).json().code).toBe("CURRENT_PASSWORD_INVALID");
    const token = await c.app.inject({ method: "POST", url: "/api/settings/api-tokens", headers: c.headers,
      payload: { name: "fixture", access: "write", currentPassword: password } });
    expect(token.statusCode).toBe(201);
    const headers = { authorization: `Bearer ${token.json().secret}` };
    expect((await c.app.inject({ url: "/api/settings/builds", headers })).statusCode).toBe(403);
    expect((await c.app.inject({ method: "PUT", url: "/api/settings/builds", headers,
      payload: { memoryLimit: "3g", currentPassword: password } })).statusCode).toBe(403);
    expect(c.database.getSetting("system.build-memory")).toBeUndefined();
  });

  it.each(["7g", "0g", "6g; touch /tmp/unsafe", 6, "4096m"])("rejects unsupported input %j without changing the saved budget", async (value) => {
    const c = await context();
    expect((await c.save(value)).statusCode).toBe(400);
    expect(c.database.getSetting("system.build-memory")).toBeUndefined();
  });

  it.each(["queued", "preparing", "building", "checking", "switching", "deletion", "offline"])("blocks changes while %s", async (reason) => {
    const c = await context();
    if (reason === "offline") c.database.setSetting("worker.heartbeat", "2000-01-01T00:00:00Z");
    else {
      c.database.sqlite.prepare("INSERT INTO projects (id,name,slug,source_type,created_at,updated_at) VALUES ('p','p','p','git','now','now')").run();
      if (reason === "deletion") c.database.sqlite.prepare("INSERT INTO project_deletions (project_id,status,requested_at,updated_at) VALUES ('p','running','now','now')").run();
      else c.database.sqlite.prepare("INSERT INTO deployments (id,project_id,status,created_at) VALUES ('d','p',?,'now')").run(reason);
    }
    const response = await c.save("3g");
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe(reason === "offline" ? "BUILD_WORKER_OFFLINE" : "BUILD_PROJECTS_BUSY");
    expect(c.database.getSetting("system.build-memory")).toBeUndefined();
  });

  it.each(["768m", "2g", "8g"])("preserves the %s operator default and never exceeds its ceiling", async (memory) => {
    const c = await context(memory);
    const initial = (await c.read()).json();
    expect(initial.effectiveMemory).toBe(memory);
    expect(initial.pending).toBe(false);
    expect(initial.availableOptions).toEqual(memory === "768m" ? [] : memory === "2g" ? ["1g", "2g"] : ["1g", "2g", "3g", "4g", "5g", "6g"]);
    if (memory !== "8g") expect((await c.save("6g")).json().code).toBe("BUILD_MEMORY_EXCEEDS_BUDGET");
    c.database.setSetting("system.build-memory", memory === "8g" ? "7g" : "6g");
    expect((await c.read()).json()).toMatchObject({ memoryLimit: null, effectiveMemory: memory });
  });
});
