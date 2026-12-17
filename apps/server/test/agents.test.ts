import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createShelterServer } from "../../mcp/src/server.js";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { newId } from "../src/lib/security.js";
import { createGitProject } from "../src/routes/projects.js";
import { CloudflareService } from "../src/services/cloudflare.js";
import { SupabaseStore } from "../src/services/supabase-store.js";
import type { AgentScope } from "../src/types/models.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const close of cleanup.splice(0)) await close(); });

async function context() {
  const dir = mkdtempSync(join(tmpdir(), "shelter-agents-"));
  const password = randomBytes(32).toString("base64url");
  const config = loadConfig({
    NODE_ENV: "test", WEB_DIST: join(dir, "web"), DATA_DIR: dir, LOG_LEVEL: "silent",
    ADMIN_EMAIL: "agent@example.org", ADMIN_PASSWORD: password, APP_SECRET: randomBytes(32).toString("hex")
  });
  const db = new Database(config);
  const app = await createApp(config, db);
  cleanup.push(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: config.ADMIN_EMAIL, password } });
  const session = { cookie: login.cookies.map(c => `${c.name}=${c.value}`).join("; "), "x-csrf-token": String(login.json().csrfToken) };
  const make = (name: string) => createGitProject(config, db, { name, repositoryUrl: `https://github.com/example/${name}.git` });
  const { project, deployment } = make("sample");
  const other = make("private");
  const grant = (permissions: AgentScope[], options: Record<string, unknown> = {}) => app.inject({
    method: "POST", url: "/api/settings/api-tokens", headers: session,
    payload: { access: "agent", currentPassword: password, name: "Test agent", permissions, projectIds: [project.id], ...options }
  });
  async function agent(permissions: AgentScope[] = [], options: Record<string, unknown> = {}) {
    const response = await grant(permissions, options);
    expect(response.statusCode).toBe(201);
    return { authorization: `Bearer ${response.json().secret}` };
  }
  function client(headers: Record<string, string>) {
    const get = (url: string) => app.inject({ method: "GET", url, headers });
    const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
    const plan = (action: object) => post("/api/agents/plans", action);
    const execute = (id: string, options: object = {}) => post(`/api/agents/plans/${id}/execute`, { approved: true, ...options });
    const run = async (action: object, options?: object) => {
      const prepared = await plan(action);
      expect(prepared.statusCode).toBe(200);
      return execute(prepared.json().id, options);
    };
    return { get, post, plan, execute, run };
  }
  return { app, config, db, project, deployment, other, session, grant, agent, client };
}

describe("least-privilege agent grants", () => {
  it("connects MCP without an elicitation form and covers databases added later", async () => {
    const { app, config, db, session, project } = await context();
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    vi.stubEnv("XDG_CONFIG_HOME", config.DATA_DIR);
    vi.stubEnv("PLUGIN_ROOT", config.DATA_DIR);
    vi.stubEnv("SHELTER_URL", undefined);
    vi.stubEnv("SHELTER_TOKEN", undefined);
    let authorizationUrl: string | undefined;
    const plugin = createShelterServer({ openAuthorization: async url => { authorizationUrl = url; } });
    const mcp = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([plugin.connect(a), mcp.connect(b)]);
    try {
      const call = (name: string, args: Record<string, unknown> = {}) =>
        mcp.callTool({ name: "shelter_" + name, arguments: args });
      expect((await call("connect", { origin })).structuredContent).toMatchObject({ serverUrl: origin, pending: true });
      expect(typeof authorizationUrl).toBe("string");
      const authorize = await fetch(authorizationUrl!, { redirect: "manual" });
      expect(authorize.status).toBe(302);
      const settings = new URL(authorize.headers.get("location")!, origin);
      const approval = await app.inject({ method: "POST", url: "/api/settings/api-tokens", headers: session,
        payload: { name: "Codex", access: "agent", currentPassword: config.ADMIN_PASSWORD,
          allInstances: true, oauthRequest: settings.searchParams.get("request") }
      });
      expect(approval.statusCode).toBe(201);
      const callback = new URL(approval.json().oauthCallback);
      const incorrect = new URL(callback);
      incorrect.searchParams.set("state", randomBytes(32).toString("base64url"));
      expect((await fetch(incorrect)).status).toBe(400);
      expect((await call("whoami")).structuredContent).toMatchObject({ pending: true });
      const browser = await fetch(callback);
      expect(browser.status).toBe(200);
      expect(await browser.text()).toContain("Shelter is connected");
      const identity = await call("whoami");
      expect(identity.structuredContent).toMatchObject({ serverUrl: origin, allInstances: true, allProjects: false });
      expect(JSON.stringify(identity).includes("shelter_pat_v1_")).toBe(false);
      expect((await call("get_project", { projectId: project.id })).structuredContent).toMatchObject({ code: "INSUFFICIENT_SCOPE" });
      expect((await call("list_supabase")).structuredContent).toEqual({ instances: [] });
      const store = new SupabaseStore(db);
      const id = newId("sb");
      const now = new Date().toISOString();
      store.create({ id, name: "Future DB", version: "test", api_hostname: "api.example.org",
        studio_hostname: "studio.example.org", settings_json: "{}", encrypted_secrets: "", generation: newId("gen"),
        status: "stopped", database_port: null, error: null, created_at: now, updated_at: now });
      expect((await call("list_supabase")).structuredContent).toMatchObject({ instances: [{ id, name: "Future DB" }] });
      expect((await call("get_supabase", { instanceId: id })).structuredContent).toMatchObject({ id });
    } finally { await mcp.close(); await plugin.close(); }
  });
  it("authorizes Codex once using PKCE and covers future resources only when explicitly granted", async () => {
    const { app, config, db, project, other, session, grant, client } = await context();
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(32).toString("base64url");
    const redirect = "http://127.0.0.1:60401/shelter/callback";
    const query = new URLSearchParams({
      client_id: "shelter-codex", redirect_uri: redirect, response_type: "code", state,
      code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url")
    });
    const authorization = () => app.inject({ method: "GET", url: "/api/agents/oauth/authorize?" + query.toString() });
    query.set("redirect_uri", "https://example.org/shelter/callback");
    expect((await authorization()).statusCode).toBe(400);
    query.set("redirect_uri", redirect);
    const start = await authorization();
    expect(start.statusCode).toBe(302);
    const settings = new URL(start.headers.location!, "https://shelter.example.org");
    expect(settings.pathname).toBe("/settings/api");
    expect(settings.searchParams.get("agent")).toBe("oauth");
    const oauthRequest = settings.searchParams.get("request");
    expect((await app.inject({ method: "POST", url: "/api/settings/api-tokens", headers: { cookie: session.cookie },
      payload: { oauthRequest, access: "agent", allProjects: true } })).statusCode).toBe(403);
    expect((await grant([], { oauthRequest, allProjects: true })).statusCode).toBe(400);
    const approved = await grant(["agent:deploy"], { projectIds: [], oauthRequest, allProjects: true });
    expect(approved.statusCode).toBe(201);
    expect(approved.json().secret).toBeUndefined();
    const callback = new URL(approved.json().oauthCallback);
    expect(callback.origin).toBe(new URL(redirect).origin);
    expect(callback.searchParams.get("state") === state).toBe(true);
    expect((await grant([], { projectIds: [], oauthRequest, allProjects: true })).statusCode).toBe(400);
    const form = new URLSearchParams({
      code: callback.searchParams.get("code")!, client_id: "shelter-codex", redirect_uri: redirect,
      grant_type: "authorization_code", code_verifier: randomBytes(32).toString("base64url")
    });
    const exchange = () => app.inject({ method: "POST", url: "/api/agents/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" }, payload: form.toString() });
    expect((await exchange()).json().error).toBe("invalid_grant");
    form.set("redirect_uri", "http://127.0.0.1:60402/shelter/callback");
    form.set("code_verifier", verifier);
    expect((await exchange()).json().error).toBe("invalid_grant");
    form.set("redirect_uri", redirect);
    const exchanged = await exchange();
    expect(exchanged.statusCode).toBe(200);
    const bearer = { authorization: "Bearer " + exchanged.json().access_token };
    expect((await exchange()).json().error).toBe("invalid_grant");
    const api = client(bearer);
    expect((await api.get("/api/projects/" + project.id)).statusCode).toBe(200);
    expect((await api.get("/api/projects/" + other.project.id)).statusCode).toBe(200);
    const later = createGitProject(config, db, { name: "Later", repositoryUrl: "https://github.com/example/later.git" });
    expect((await api.get("/api/projects/" + later.project.id)).statusCode).toBe(200);
    const deploy = await api.plan({ kind: "deploy", projectId: later.project.id });
    expect(deploy.statusCode).toBe(200);
    expect((await api.get("/api/agents/supabase")).json().instances).toEqual([]);
    const revoked = await app.inject({ method: "DELETE", url: "/api/settings/api-tokens/" + approved.json().apiToken.id, headers: session });
    expect(revoked.statusCode).toBe(204);
    expect((await api.get("/api/projects")).statusCode).toBe(401);
  });

  it("isolates catalogs, deployment history, logs, previews, diagnostics and the legacy token surface", async () => {
    const { db, agent, client, project, other, deployment, session } = await context();
    const { get, plan, post } = client(await agent());
    const catalog = await get("/api/projects");
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().projects.map((p: { id: string }) => p.id)).toEqual([project.id]);
    expect(catalog.headers["cache-control"]).toBe("no-store");
    expect((await get("/api/api-tokens/current")).json().authentication.token.projectIds).toEqual([project.id]);
    for (const path of ["/api/projects/" + project.id, "/api/projects/" + project.id + "/previews",
      "/api/deployments/" + deployment.id, "/api/deployments/" + deployment.id + "/logs"]) {
      expect((await get(path)).statusCode, path).toBe(200);
    }
    for (const path of ["/api/projects/" + other.project.id, "/api/projects/" + other.project.id + "/previews",
      "/api/deployments/" + other.deployment.id, "/api/deployments/" + other.deployment.id + "/logs",
      "/api/overview", "/api/settings/api-tokens", "/api/supabase", "/api/agents/host", "/api/server/metrics",
      `/api/agents/projects/${project.id}/runtime`, `/api/projects/${project.id}/preview`]) {
      expect((await get(path)).statusCode, path).toBe(403);
    }
    expect((await post("/api/projects/analyze", { files: [{ path: "package.json", content: "{}" }] })).statusCode).toBe(200);
    expect((await post("/api/projects/analyze", { files: [{ path: ".env", content: "" }] })).statusCode).toBe(400);
    expect((await plan({ kind: "deploy", projectId: project.id })).statusCode).toBe(403);
    expect((await client(session).plan({ kind: "deploy", projectId: project.id })).statusCode).toBe(403);
    db.sqlite.prepare("DELETE FROM agent_projects").run();
    expect((await get("/api/projects")).json().projects).toEqual([]);
  });

  it("binds plans to a token and snapshot, rejects drift, consumes once, and distinguishes cancellation from rollback", async () => {
    const { agent, client, db, project, other, deployment } = await context();
    const { plan, post, execute, run, get } = client(await agent(["agent:deploy","agent:cancel","agent:rollback"]));
    const second = client(await agent(["agent:deploy","agent:cancel"]));
    expect((await post(`/api/projects/${project.id}/deploy`, {})).statusCode).toBe(403);
    expect((await post(`/api/supabase/${newId("sb")}/actions`, { action: "backup" })).statusCode).toBe(403);
    expect((await plan({ kind: "deploy", projectId: other.project.id })).statusCode).toBe(403);
    expect((await plan({ kind: "rollback", projectId: project.id, deploymentId: other.deployment.id })).statusCode).toBe(404);
    const cancel = { kind: "cancel", projectId: project.id, deploymentId: deployment.id };
    const pending = (await plan(cancel)).json();
    expect((await second.execute(pending.id)).statusCode).toBe(404);
    expect((await second.get("/api/agents/plans/" + pending.id)).statusCode).toBe(404);
    expect((await execute(pending.id, { approved: false })).json().state).toBe("rejected");
    expect((await execute(pending.id)).statusCode).toBe(409);
    expect(db.getDeployment(deployment.id)?.status).toBe("queued");
    expect((await run(cancel)).json().result.status).toBe("cancelled");
    const deploy = { kind: "deploy", projectId: project.id };
    const stale = (await plan(deploy)).json();
    db.updateProject(project.id, { repository_branch: "release" });
    expect((await execute(stale.id)).json().code).toBe("PLAN_CHANGED");
    const current = (await plan(deploy)).json();
    expect(current.target.branch).toBe("release");
    const results = await Promise.all([execute(current.id), execute(current.id)]);
    expect(results.map(response => response.statusCode).sort()).toEqual([200,409]);
    const accepted = (await get("/api/agents/plans/" + current.id)).json();
    expect(accepted.state).toBe("accepted");
    expect(db.listDeployments(project.id)).toHaveLength(2);
    const id = accepted.result.deploymentId;
    db.updateDeployment(id, { status: "ready", internal_port: 3000, image_tag: "local:test" });
    const rollback = await run({ kind: "rollback", projectId: project.id, deploymentId: id });
    expect(db.getDeployment(rollback.json().result.deploymentId)?.source_ref).toBe("rollback:" + id);
    expect(db.sqlite.prepare("SELECT 1 FROM security_events WHERE event LIKE 'agent tok_% rollback' AND resource_id=?").get(project.id)).toBeTruthy();
  });

  it("redacts deployment and runtime output, preserves other variables, and keeps preview secrets separate", async () => {
    const { db, agent, client, project, deployment, other } = await context();
    const { get, plan, run } = client(await agent(["agent:runtime","agent:environment","agent:preview","agent:host"]));
    db.updateDeployment(deployment.id, { status: "ready" });
    db.updateProject(project.id, { active_deployment_id: deployment.id });
    const secret = randomBytes(14).toString("hex");
    const action = { kind: "environment", projectId: project.id, key: "SERVICE_REF", target: "production" };
    expect((await plan({ ...action, value: secret })).statusCode).toBe(400);
    for (const change of [action, { ...action, key: "SECOND" }, { ...action, target: "preview" }]) {
      const result = await run(change, { value: secret });
      expect(result.statusCode).toBe(200);
      expect(result.body.includes(secret)).toBe(false);
    }
    expect(db.listEnvironment(project.id).map(entry => entry.key)).toEqual(["SECOND","SERVICE_REF"]);
    expect(db.listPreviewEnvironment(project.id)).toHaveLength(1);
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM agent_requests").all()).includes(secret)).toBe(false);
    db.addLog(deployment.id, "stdout", "first");
    db.addLog(deployment.id, "stdout", "Exposed: " + secret);
    db.addLog(deployment.id, "stdout", "Authorization: Bearer " + secret);
    const logs = (await get(`/api/deployments/${deployment.id}/logs?limit=2`)).json().logs;
    expect(logs.map((row: { message: string }) => row.message)).toEqual(["Exposed: [REDACTED]", "[REDACTED]"]);
    const part = randomBytes(10).toString("hex");
    expect((await run(action, { value: part + "\t" + part })).statusCode).toBe(200);
    db.addLog(deployment.id, "stdout", part + "\t" + part);
    expect((await get(`/api/deployments/${deployment.id}/logs?limit=1`)).json().logs[0].message === "[REDACTED]").toBe(true);
    expect((await get(`/api/deployments/${deployment.id}/logs?limit=101`)).statusCode).toBe(400);
    expect((await get(`/api/agents/projects/${project.id}/runtime`)).json().deploymentId).toBe(deployment.id);
    expect((await get(`/api/agents/projects/${other.project.id}/runtime`)).statusCode).toBe(403);
    expect((await get("/api/agents/host")).json()).toEqual({ sample: null });
    expect((await get("/api/server/metrics")).statusCode).toBe(403);
  });

  it("pairs once, requires browser CSRF, never stores pairing secrets, and observes revocation", async () => {
    const { app, db, grant, client, session, project } = await context();
    const { post } = client({});
    const start = (await post("/api/agents/devices", {})).json();
    const exchange = () => post("/api/agents/devices/exchange", { device: start.device });
    expect((await exchange()).json().pending).toBe(true);
    const stored = JSON.stringify(db.sqlite.prepare("SELECT * FROM agent_devices").all());
    expect(stored.includes(start.code) || stored.includes(start.device)).toBe(false);
    expect((await client({ cookie: session.cookie }).post("/api/settings/api-tokens", {})).statusCode).toBe(403);
    const created = await grant(["agent:deploy"], { deviceCode: start.code });
    expect(created.statusCode).toBe(201);
    expect(created.json().secret).toBeUndefined();
    expect((await grant([], { deviceCode: start.code })).statusCode).toBe(400);
    const { token } = (await exchange()).json();
    expect((await exchange()).statusCode).toBe(400);
    const connected = client({ authorization: `Bearer ${token}` });
    const prepared = (await connected.plan({ kind: "deploy", projectId: project.id })).json();
    expect(prepared.id).toBeTruthy();
    db.sqlite.prepare("UPDATE agent_requests SET expires_at=?").run(new Date(0).toISOString());
    expect((await connected.execute(prepared.id)).statusCode).toBe(409);
    await app.inject({ method: "DELETE", url: "/api/settings/api-tokens/" + created.json().apiToken.id, headers: session });
    expect((await connected.get("/api/projects")).statusCode).toBe(401);
  });

  it("checks creation, approval, project ownership and the separate delete permission", async () => {
    const { db, agent, client, grant, project } = await context();
    expect((await grant(["agent:create"], { projectIds: [] })).statusCode).toBe(400);
    const { run, plan, get } = client(await agent(["agent:create","agent:deploy"], { projectIds: [] }));
    const create = { kind: "create", name: "New site", repositoryUrl: "https://github.com/example/site.git", branch: "main" };
    expect((await plan({ ...create, repositoryUrl: "file:///tmp/site" })).statusCode).toBe(400);
    const result = (await run(create)).json().result;
    expect(db.getProject(result.projectId)?.name).toBe("New site");
    expect((await get("/api/projects")).json().projects[0].id).toBe(result.projectId);
    expect((await plan({ kind: "delete", projectId: result.projectId })).statusCode).toBe(403);
    const owner = client(await agent(["agent:delete"]));
    expect((await owner.run({ kind: "delete", projectId: project.id }, { confirmation: "wrong" })).json().code).toBe("CONFIRMATION_REQUIRED");
    expect(db.getMutableProject(project.id)).toBeDefined();
  });

  it("limits managed services to explicit instances, even for deployment and database operators", async () => {
    const { db, agent, client } = await context();
    const store = new SupabaseStore(db);
    const instanceId = newId("sb");
    const now = new Date().toISOString();
    store.create({ id: instanceId, name: "Sample DB", version: "test", api_hostname: "api.example.org",
      studio_hostname: "studio.example.org", settings_json: "{}", encrypted_secrets: "", generation: newId("gen"),
      status: "stopped", database_port: null, error: null, created_at: now, updated_at: now });
    db.sqlite.prepare("UPDATE supabase_jobs SET status='ready'").run();
    const operator = client(await agent(["agent:supabase"], { instanceIds: [instanceId] }));
    const backup = { kind: "supabase-backup", instanceId };
    expect((await client(await agent(["agent:supabase"])).plan(backup)).statusCode).toBe(403);
    expect((await operator.get("/api/agents/supabase")).json().instances).toHaveLength(1);
    expect((await operator.get("/api/agents/supabase/" + instanceId)).body).not.toContain("encrypted_secrets");
    expect((await operator.plan({ kind: "supabase-restore", instanceId, backupId: newId("sbb") })).statusCode).toBe(403);
    expect((await operator.run(backup)).json().result.status).toBe("queued");
    expect(store.jobs(instanceId)[0]?.action).toBe("backup");
    store.finish(store.jobs(instanceId)[0]!);
    const backupId = newId("sbb");
    store.addBackup({ id: backupId, instance_id: instanceId, version: "test", generation: newId("gen"), status: "ready",
      encrypted_secrets: "", size_bytes: 50, sha256: null, created_at: now });
    const admin = client(await agent(["agent:supabase","agent:restore"], { instanceIds: [instanceId] }));
    const restore = { kind: "supabase-restore", instanceId, backupId };
    expect((await admin.plan({ ...restore, backupId: newId("sbb") })).json().code).toBe("INVALID_BACKUP");
    expect((await admin.run(restore, { confirmation: "Wrong DB" })).json().code).toBe("CONFIRMATION_REQUIRED");
    expect((await admin.run(restore, { confirmation: "Sample DB" })).json().result.status).toBe("queued");
    expect(store.jobs(instanceId)[0]?.backup_id).toBe(backupId);
  });

  it("checks project ownership and binds removal to a single exact hostname", async () => {
    const { db, agent, client, project, other } = await context();
    const id = newId("dom");
    db.createDomain({ id, project_id: project.id, hostname: "app.example.org", zone_id: null, dns_record_id: null,
      status: "error", error: null, created_at: new Date().toISOString() });
    const domain = { kind: "domain-remove", projectId: project.id, domainId: id };
    const observer = client(await agent());
    const route = `/api/agents/projects/${project.id}/domains`;
    expect((await observer.get(route)).json().domains[0].hostname).toBe("app.example.org");
    expect((await observer.get(`/api/agents/projects/${other.project.id}/domains`)).statusCode).toBe(403);
    expect((await observer.plan(domain)).statusCode).toBe(403);
    const { plan, execute, run } = client(await agent(["agent:domains"], { projectIds: [project.id, other.project.id] }));
    expect((await plan({ ...domain, projectId: other.project.id })).statusCode).toBe(404);
    expect((await plan({ kind: "domain-add", projectId: project.id, hostname: "https://app.example.org", connection: "external" })).statusCode).toBe(400);
    expect((await plan({ kind: "domain-add", projectId: project.id, hostname: "site.example.org", connection: "external",
      zoneId: "a".repeat(32) })).statusCode).toBe(400);
    expect((await run({ ...domain, kind: "domain-verify" })).statusCode).toBe(404);
    const preview = (await plan(domain)).json();
    expect(preview.target.typeToConfirm).toBe("app.example.org");
    expect((await execute(preview.id, { confirmation: "example.org" })).json().code).toBe("CONFIRMATION_REQUIRED");
    expect(db.getDomain(id)).toBeDefined();
    // No provider is connected. Keep the binding until an ownership-checked removal succeeds.
    expect((await execute(preview.id, { confirmation: "app.example.org" })).statusCode).toBeGreaterThanOrEqual(400);
    expect(db.getDomain(id)?.status).toBe("error");
    const remove = vi.spyOn(CloudflareService.prototype, "deleteDnsRecord").mockResolvedValueOnce();
    expect((await run(domain, { confirmation: "app.example.org" })).json().state).toBe("accepted");
    expect(remove).toHaveBeenCalledWith(null, null, "app.example.org");
    expect(db.getDomain(id)).toBeUndefined();
  });

  it("keeps preview cancellation, variables and settings separate from production permissions", async () => {
    const { db, agent, client, project, other } = await context();
    db.updateProject(project.id, { preview_deployments_enabled: 1 });
    const { preview } = db.queuePullRequestPreview({
      projectId: project.id, pullRequestNumber: 8, headSha: "a".repeat(40), headRef: "feature", baseRef: "main",
      repositoryId: "1", repositoryFullName: "example/site", deliveryId: newId("delivery"),
      hostname: "pr-8.example.org", expiresAt: new Date(Date.now() + 3600000).toISOString(),
      commitMessage: null, commitAuthor: null, commitUrl: null
    });
    const production = client(await agent(["agent:cancel","agent:environment","agent:rollback"]));
    const cancel = { kind: "cancel", projectId: project.id, deploymentId: preview.deployment_id };
    expect((await production.plan(cancel)).statusCode).toBe(403);
    expect((await production.plan({ ...cancel, kind: "rollback" })).json().code).toBe("INVALID_ROLLBACK");
    expect((await production.plan({ kind: "environment", projectId: project.id, target: "preview", key: "TEST" })).statusCode).toBe(403);
    const { plan, run } = client(await agent(["agent:preview"], { projectIds: [project.id, other.project.id] }));
    expect((await plan({ kind: "deploy", projectId: project.id })).statusCode).toBe(403);
    const close = { kind: "preview-close", projectId: project.id, previewId: preview.id };
    expect((await plan({ ...close, projectId: other.project.id })).statusCode).toBe(404);
    expect((await run(close)).json().result.status).toBe("closing");
    const settings = { kind: "preview-settings", projectId: project.id, enabled: false };
    expect((await plan({ ...settings, enabled: true })).statusCode).toBe(400);
    expect((await run(settings)).json().result.enabled).toBe(false);
    expect(db.getProject(project.id)?.preview_deployments_enabled).toBe(0);
  });

  it("expires device requests, rejects mixed token grants and supports safe additive upgrades", async () => {
    const { config, db, agent, client, grant, project } = await context();
    const publicClient = client({});
    const start = (await publicClient.post("/api/agents/devices", {})).json();
    db.sqlite.prepare("UPDATE agent_devices SET expires_at=?").run(new Date(0).toISOString());
    expect((await publicClient.post("/api/agents/devices/exchange", { device: start.device })).json().code).toBe("DEVICE_EXPIRED");
    expect((await grant([], { deviceCode: start.code })).json().code).toBe("INVALID_DEVICE_CODE");
    expect((await grant(["agent:restore"])).statusCode).toBe(400);
    expect((await grant([], { access: "write" })).statusCode).toBe(400);
    expect((await grant([], { projectIds: [newId("prj")] })).statusCode).toBe(400);
    const { get } = client(await agent());
    const second = new Database(config);
    try {
      expect(second.sqlite.pragma("foreign_key_check")).toEqual([]);
      expect(second.getProject(project.id)?.id).toBe(project.id);
      expect((await get("/api/projects")).json().projects).toHaveLength(1);
    } finally { second.close(); }
    db.sqlite.prepare("UPDATE api_tokens SET scopes_json=?").run(JSON.stringify(["agent:read","projects:read"]));
    expect((await get("/api/projects")).statusCode).toBe(401);
  });

  it("describes every typed plan, unlike a generic method/path or secret-bearing action", async () => {
    const { app } = await context();
    const spec = (await app.inject({ method: "GET", url: "/api/openapi.json" })).json();
    expect(spec.paths["/api/agents/devices"].post.security).toEqual([]);
    expect(spec.paths["/api/agents/plans/{id}/execute"].post.security).toEqual([{ bearerAuth: [] }]);
    const options = spec.components.schemas.AgentAction.oneOf;
    expect(options).toHaveLength(17);
    for (const { properties, additionalProperties } of options) {
      expect(additionalProperties).toBe(false);
      for (const key of ["method","path","value","approved","confirmation"]) expect(properties[key]).toBeUndefined();
    }
  });
});
