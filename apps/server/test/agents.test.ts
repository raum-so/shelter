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
import { authorizeDeletion } from "../src/services/agent-worker.js";
import { ProjectDeletionWorker } from "../src/services/project-deletion.js";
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
    const { app, config, db, session, project, other } = await context();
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
      const { tools } = await mcp.listTools();
      expect(tools.map(tool => tool.name)).toContain("shelter_project_card");
      expect((await call("project_card", { target: project.id })).structuredContent).toMatchObject({ code: "LOGIN_REQUIRED" });
      expect((await call("connect", { origin })).structuredContent).toMatchObject({ serverUrl: origin, pending: true });
      expect(typeof authorizationUrl).toBe("string");
      const authorize = await fetch(authorizationUrl!, { redirect: "manual" });
      expect(authorize.status).toBe(302);
      const settings = new URL(authorize.headers.get("location")!, origin);
      const approval = await app.inject({ method: "POST", url: "/api/settings/api-tokens", headers: session,
        payload: { name: "Codex", access: "agent", currentPassword: config.ADMIN_PASSWORD,
          projectIds: [project.id], allInstances: true, oauthRequest: settings.searchParams.get("request") }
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
      expect((await call("project_card", { target: project.id })).structuredContent)
        .toMatchObject({ projectCard: { deployments: [{ status: "queued" }] } });
      expect((await call("project_card", { target: other.project.id })).structuredContent).toMatchObject({ code: "INSUFFICIENT_SCOPE" });
      expect((await call("list_supabase")).structuredContent).toEqual({ instances: [],limited:false,truncated:false });
      const store = new SupabaseStore(db);
      const id = newId("sb");
      const now = new Date().toISOString();
      store.create({ id, name: "Future DB", version: "test", api_hostname: "api.example.org",
        studio_hostname: "studio.example.org", settings_json: "{}", encrypted_secrets: "", generation: newId("gen"),
        status: "stopped", database_port: null, error: null, created_at: now, updated_at: now });
      expect((await call("list_supabase")).structuredContent).toMatchObject({ instances: [{ id, name: "Future DB" }] });
      const detail = async () => (await call("get_supabase", { instanceId: id })).structuredContent;
      expect(await detail()).toMatchObject({ id, storage: null, schedule: null });
      db.setSetting("supabase.backup.missed." + id, now);
      expect(await detail()).toMatchObject({ schedule: { missedAt: now, nextAt: null } });
      store.update(id, { status: "error", error: "SUPABASE_DATA_MISSING" });
      const backup = { id: newId("sbb"), instance_id: id, version: "older", generation: newId("gen"),
        status: "ready", encrypted_secrets: "", size_bytes: 50, sha256: null, created_at: now };
      store.addBackup(backup);
      expect(await detail()).toMatchObject({
        storage: { issue: "missing", nextStep: "check_storage", compatibleBackups: 0 },
        backups: [{ compatible: false }],
      });
      store.addBackup({ ...backup, id: newId("sbb"), version: "test" });
      store.update(id, { status: "error", error: "SUPABASE_DATA_UNVERIFIED" });
      expect(await detail()).toMatchObject({
        storage: { issue: "unverified", nextStep: "review_backups", compatibleBackups: 1 },
        backups: expect.arrayContaining([expect.objectContaining({ compatible: true })]),
      });
      store.update(id, { error: "UNTRUSTED_OUTPUT" });
      const safe = await detail();
      expect(safe).toMatchObject({ storage: null });
      expect(JSON.stringify(safe)).not.toContain("UNTRUSTED_OUTPUT");
      store.update(id, { status: "running", error: null });
      store.finish(store.claim()!, "SUPABASE_DATA_MISSING");
      expect(await detail()).toMatchObject({ status: "running", storage: { issue: "missing" } });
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

  it("tracks cleanup until the project is gone and preserves each deletion attempt",async()=>{
    const {db,client,agent,project}=await context();
    const owner=client(await agent(["agent:delete"]));
    const peer=client(await agent(["agent:delete"]));
    const remove=async()=>{
      const res=await owner.run({kind:"delete",projectId:project.id},{confirmation:project.name});
      expect(res.statusCode).toBe(200);
      return res.json().statusPath;
    };
    const first=await remove();
    expect((await peer.get(first)).statusCode).toBe(404);
    expect((await owner.get(first)).json()).toMatchObject({progress:{phase:"queued",attempt:0}});
    db.claimNextProjectDeletion();
    expect((await owner.get(first)).json()).toMatchObject({progress:{phase:"running",attempt:1}});
    db.failProjectDeletion(project.id,"private Docker failure");
    const failed=await owner.get(first);
    expect(failed.json()).toMatchObject({progress:{phase:"failed",state:"finished",errorCode:"PROJECT_DELETION_FAILED"}});
    expect(failed.body).not.toContain("private Docker");
    const second=await remove();
    expect(second).not.toEqual(first);
    db.claimNextProjectDeletion();
    authorizeDeletion(db,project.id);
    db.requeueRunningProjectDeletions();
    db.claimNextProjectDeletion();
    db.deleteProject(project.id);
    expect((await owner.get(second)).json()).toMatchObject({progress:{phase:"deleted",state:"finished",attempt:2}});
    expect((await owner.get(first)).json().progress.phase).toBe("failed");
    expect((await peer.get(second)).statusCode).toBe(404);
  });

  it("blocks cleanup after delegation is revoked while a project deletion is queued",async()=>{
    const {db,client,agent,project,config}=await context();
    const owner=client(await agent(["agent:delete"]));
    const res=await owner.run({kind:"delete",projectId:project.id},{confirmation:project.name});
    expect(res.statusCode).toBe(200);
    db.sqlite.prepare("DELETE FROM api_tokens WHERE id=(SELECT token_id FROM agent_deletions WHERE project_id=?)").run(project.id);
    const command=vi.fn().mockRejectedValue(new Error("no Docker calls allowed"));
    expect(await new ProjectDeletionWorker(config,db,command).processNext()).toBe(true);
    expect(command).not.toHaveBeenCalled();
    expect(db.getProjectForDeletion(project.id)).toBeDefined();
    expect(db.getProjectDeletion(project.id)?.status).toBe("failed");
  });

  it("limits managed services to explicit instances, even for deployment and database operators", async () => {
    const { db, agent, client, project, other } = await context();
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
    const insert = db.sqlite.prepare(`INSERT INTO supabase_connections
      (project_id,instance_id,url_variable,key_variable,status,expected_hash,created_at,updated_at)
      VALUES (?,?,'TEST_URL','TEST_KEY','pending','unused',?,?)`);
    for (const id of [project.id, other.project.id]) insert.run(id, instanceId, now, now);
    const detail = await operator.get("/api/agents/supabase/" + instanceId);
    expect(detail.json().connections).toEqual([{ projectId: project.id, projectName: project.name,
      status: "pending", nextStep: "wait", checkedAt: null }]);
    expect(detail.body).not.toContain(other.project.id);
    expect(detail.body).not.toMatch(/encrypted_secrets|TEST_KEY|TEST_URL/);
    db.sqlite.prepare("DELETE FROM supabase_connections WHERE instance_id=?").run(instanceId);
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

  it("binds a manually copied backup to a separate grant, one destination and one archive", async () => {
    const {db,client,agent,grant,config}=await context();
    const {SupabaseBackupPolicy}=await import("../src/services/supabase-backup-policy.js");
    const {SupabaseWorker}=await import("../src/services/supabase-worker.js");
    const store=new SupabaseStore(db), instanceId=newId("sb"), backupId=newId("sbb"), generation=newId("gen");
    const now=new Date().toISOString();
    store.create({id:instanceId,name:"Example",version:"test",api_hostname:"api.example.org",
      studio_hostname:"studio.example.org",settings_json:"{}",encrypted_secrets:"",generation,
      status:"running",database_port:null,error:null,created_at:now,updated_at:now});
    store.finish(store.claim()!);
    store.addBackup({id:backupId,instance_id:instanceId,version:"test",generation,status:"ready",
      encrypted_secrets:"",size_bytes:123,sha256:"a".repeat(64),created_at:now});
    const action={kind:"supabase-copy", instanceId,backupId};
    const options={instanceIds:[instanceId]};
    expect((await grant(["agent:backup-copy"],options)).statusCode).toBe(400);
    const limited=client(await agent(["agent:supabase","agent:restore"],options));
    expect((await limited.plan(action)).statusCode).toBe(403);
    const outside=client(await agent(["agent:supabase","agent:backup-copy"]));
    expect((await outside.plan(action)).statusCode).toBe(403);
    const operator=client(await agent(["agent:supabase","agent:backup-copy"],options));
    expect((await operator.plan(action)).json().code).toBe("BACKUP_DESTINATION_REQUIRED");
    const policy=new SupabaseBackupPolicy(config,db);
    const save=(bucket:string)=>policy.set(instanceId,{
      enabled:false,hourUtc:2,verifyWeekly:false,destination:"s3",
      s3:{endpoint:"https://storage.example.invalid",region:"eu-central-1",bucket,accessKeyId:randomBytes(12).toString("hex"),secretAccessKey:randomBytes(24).toString("hex")},
    });
    const cold = {kind:"supabase-backup",instanceId};
    const local = await limited.plan(cold);
    expect(local.statusCode).toBe(200);
    save("first-storage");
    expect([403,409]).toContain((await limited.execute(local.json().id)).statusCode);
    expect((await limited.plan(cold)).statusCode).toBe(403);
    const auto=await operator.plan(cold);
    expect(auto.json().target.storageTarget).toBe("storage.example.invalid/first-storage");
    const plan=await operator.plan(action);
    expect(plan.json().target).toMatchObject({storageTarget:"storage.example.invalid/first-storage",backupCreatedAt:now});
    expect(plan.body).not.toMatch(/accesskey|secretkey|encrypted_destination/i);
    save("other-storage");
    expect((await operator.execute(auto.json().id)).statusCode).toBe(409);
    expect((await operator.execute(plan.json().id)).statusCode).toBe(409);
    const before=await operator.plan(action);
    db.sqlite.prepare("UPDATE supabase_backups SET sha256=? WHERE id=?").run("b".repeat(64),backupId);
    expect((await operator.execute(before.json().id)).statusCode).toBe(409);
    const copy=vi.spyOn(SupabaseBackupPolicy.prototype,"upload").mockResolvedValue();
    const worker=new SupabaseWorker(config,db,async()=>({stdout:"",stderr:"",exitCode:0}));
    const accepted=await operator.run(action);
    const queued=accepted.json().result.jobId;
    expect(queued).toMatch(/^sbj_/);
    db.sqlite.prepare("DELETE FROM api_tokens WHERE id=(SELECT token_id FROM agent_worker_grants WHERE operation_id=?)").run(queued);
    await worker.processNext();
    expect(copy).not.toHaveBeenCalled();
    expect(store.get(instanceId).status).toBe("running");
    expect(store.jobs(instanceId).find(job=>job.id===queued)?.status).toBe("failed");
    const recovered=client(await agent(["agent:supabase","agent:backup-copy"],options));
    const retry=await recovered.run(action);
    await worker.processNext();
    expect(copy).toHaveBeenCalledWith(instanceId,backupId,"b".repeat(64),policy.reviewDestination(instanceId).storageRevision);
    expect((await recovered.get("/api/agents/plans/"+retry.json().id)).json().progress.phase).toBe("ready");
  });
  it("rechecks a database grant after approval and before stopping production",async()=>{
    const {db,client,agent,config}=await context();
    const {SupabaseWorker}=await import("../src/services/supabase-worker.js");
    const {SupabaseRuntime}=await import("../src/services/supabase-runtime.js");
    const store=new SupabaseStore(db), instanceId=newId("sb");
    const now=new Date().toISOString();
    store.create({id:instanceId,name:"Example",version:"test",api_hostname:"api.example.org",
      studio_hostname:"studio.example.org",settings_json:"{}",encrypted_secrets:"",generation:newId("gen"),
      status:"running",database_port:null,error:null,created_at:now,updated_at:now});
    store.finish(store.claim()!);
    const operator=client(await agent(["agent:supabase"],{instanceIds:[instanceId]}));
    const accepted=await operator.run({kind:"supabase-backup",instanceId});
    expect(accepted.json().state).toBe("accepted");
    const job=accepted.json().result.jobId;
    expect((await operator.get(accepted.json().statusPath)).json()).toMatchObject({
      progress:{jobId:job,phase:"queued",step:"queued",attempt:0,waitMs:expect.any(Number),lastProgressAt:expect.any(String)}
    });
    const stop=vi.spyOn(SupabaseRuntime.prototype,"stop").mockResolvedValue(undefined);
    db.sqlite.prepare("DELETE FROM agent_instances WHERE instance_id=?").run(instanceId);
    const worker=new SupabaseWorker(config,db,async()=>({stdout:"",stderr:"",exitCode:0}));
    await worker.processNext();
    expect(stop).not.toHaveBeenCalled();
    expect(store.get(instanceId).status).toBe("running");
    expect(store.jobs(instanceId).find(j=>j.id===job)).toMatchObject({status:"failed",error:"INSUFFICIENT_SCOPE"});
    expect(store.backups(instanceId)).toHaveLength(0);
    expect((await operator.get(accepted.json().statusPath)).statusCode).toBe(403);
  });
  it("rejects a deployment if settings or token access change after the queue receipt",async()=>{
    const {db,client,agent,project,deployment}=await context();
    const {authorizeDeployment}=await import("../src/services/agent-worker.js");
    db.updateDeployment(deployment.id,{status:"ready"});
    db.updateProject(project.id,{active_deployment_id:deployment.id});
    const operator=client(await agent(["agent:deploy"]));
    const accepted=await operator.run({kind:"deploy",projectId:project.id});
    const job=accepted.json().result.deploymentId;
    expect(()=>authorizeDeployment(db,job)).not.toThrow();
    db.updateProject(project.id,{memory_limit:"6g"});
    expect(()=>authorizeDeployment(db,job)).toThrow("settings changed");
    db.sqlite.prepare("DELETE FROM api_tokens WHERE id=(SELECT token_id FROM agent_worker_grants WHERE operation_id=?)").run(job);
    expect(()=>authorizeDeployment(db,job)).toThrow("Access changed");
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
    const { plan, run, get } = client(await agent(["agent:preview"], { projectIds: [project.id, other.project.id] }));
    expect((await plan({ kind: "deploy", projectId: project.id })).statusCode).toBe(403);
    const close = { kind: "preview-close", projectId: project.id, previewId: preview.id };
    expect((await plan({ ...close, projectId: other.project.id })).statusCode).toBe(404);
    const receipt=(await run(close)).json();
    expect(receipt.result.status).toBe("closing");
    expect((await get(receipt.statusPath)).json().progress.phase).toBe("closing");
    db.postponePullRequestPreviewCleanup(preview.id,"private provider reply");
    const postponed=await get(receipt.statusPath);
    expect(postponed.body).not.toContain("private provider reply");
    expect(postponed.json().progress).toMatchObject({state:"waiting",step:"retrying"});
    db.closePullRequestPreview(preview.id);
    expect((await get(receipt.statusPath)).json().progress.phase).toBe("closed");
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
    expect(spec.paths["/api/agents/models"].get.security).toEqual([{bearerAuth:[]}]);
    for(const action of ["inspect","connection-preview","predict","actions","cancel"]){
      const route=spec.paths["/api/models/"+action].post;
      expect(route.security).toEqual([{sessionCookie:[]}]);
      expect(route.requestBody.content["application/json"].schema.additionalProperties).toBe(false);
    }
    expect(spec.paths["/api/supabase/{id}/connections/{projectId}/cancel"].post.security).toEqual([{sessionCookie:[]}]);
    for (const route of [spec.paths["/api/agents/plans/{id}"].get,spec.paths["/api/agents/plans/{id}/execute"].post])
      expect(route.responses[200].content["application/json"].schema.$ref).toBe("#/components/schemas/AgentOutcome");
    expect(spec.components.schemas.AgentOutcome.properties.progress).toBeDefined();
    const options = spec.components.schemas.AgentAction.oneOf;
    expect(options).toHaveLength(35);
    expect(JSON.stringify(options)).toContain('"supabase-copy"');
    for (const { properties, additionalProperties } of options) {
      expect(additionalProperties).toBe(false);
      for (const key of ["method","path","value","approved","confirmation"]) expect(properties[key]).toBeUndefined();
    }
  });
});

describe("complete agent workflows",()=>{
  it("binds reviewed local files to an approved upload and verifies the archive on the worker",async()=>{
    const {agent,client,db,project}=await context();
    const {localManifest}=await import("../src/lib/local-publish.js");
    const {verifyLocalArchive}=await import("../src/services/agent-upload.js");
    const {appendFileSync}=await import("node:fs");
    const files=[{path:"index.html",data:Buffer.from("<p>App</p>").toString("base64")}];
    const action={kind:"upload-create",name:"Site",...localManifest(files)};
    const weak=client(await agent(["agent:create","agent:deploy"]));
    expect((await weak.plan(action)).statusCode).toBe(403);
    const api=client(await agent(["agent:create","agent:deploy","agent:upload"]));
    expect((await api.plan({kind:"upload-publish",projectId:project.id,...localManifest(files)})).statusCode).toBe(400);
    const mismatch=await api.run(action,{files:[{...files[0],data:Buffer.from("other").toString("base64")}]});
    expect(mismatch.statusCode).toBe(409);
    const response=await api.run(action,{files});
    expect(response.statusCode).toBe(200);
    const {projectId,deploymentId}=response.json().result;
    const archive=db.getProject(projectId)!.source_archive!;
    const deployment=db.getDeployment(deploymentId)!;
    await verifyLocalArchive(db,deployment,archive);
    expect((await api.get("/api/projects/"+projectId)).statusCode).toBe(200);
    appendFileSync(archive,"modified");
    await expect(verifyLocalArchive(db,deployment,archive)).rejects.toThrow("changed");
    expect(JSON.stringify(db.sqlite.prepare("SELECT action_json,result_json FROM agent_requests").all())).not.toContain(files[0]!.data);
  });
  it("makes a primary switch only against the reviewed mapping and excludes non-aggregate analytics",async()=>{
    const {db,client,agent,project,other,deployment}=await context();
    const [a,b]=[newId("dom"),newId("dom")] as const;
    for(const [id,hostname] of [[a,"app.example.org"],[b,"www.example.org"]] as const){
      db.createDomain({id,hostname,project_id:project.id,status:"active",error:null,zone_id:"zone",dns_record_id:"record",created_at:new Date().toISOString()});
    }
    const api=client(await agent(["agent:domains","agent:analytics"]));
    const input={kind:"domain-primary",projectId:project.id,domainId:b,redirectPrevious:true};
    const plan=(await api.plan(input)).json();
    db.sqlite.prepare("INSERT INTO project_primary_domains VALUES(?,?)").run(project.id,a);
    expect((await api.execute(plan.id)).json().code).toBe("PLAN_CHANGED");
    const next=await api.plan(input);
    expect(next.json().target).toMatchObject({previousHostname:"app.example.org",forwardedHostnames:"app.example.org",hostname:"www.example.org"});
    expect((await api.execute(next.json().id)).statusCode).toBe(200);
    expect(db.getDomain(a)?.redirect_to_domain_id).toBe(b);
    const url=`/api/agents/projects/${project.id}/traffic?domainId=${b}`;
    expect((await client(await agent()).get(url)).statusCode).toBe(403);
    expect((await api.get(url.replace(b,newId("dom")))).statusCode).toBe(404);
    expect((await api.get(url)).json().enabled).toBe(false);
    db.updateDeployment(deployment.id,{status:"ready",internal_port:3000,runtime_kind:"node"});
    db.updateProject(project.id,{active_deployment_id:deployment.id});
    const {AnalyticsStore}=await import("../src/services/analytics-store.js");
    const store=new AnalyticsStore(db);
    store.configure(b,{enabled:true,pages:["/private"],goals:[]});
    const traffic=await api.get(url);
    expect(traffic.json()).toMatchObject({enabled:true,domainId:b,previous:null,comparable:null});
    expect(traffic.body).not.toMatch(/private|series|visitor|referrer|paths/);
    const incident=await api.get(`/api/agents/projects/${project.id}/diagnosis`);
    expect(incident.json()).toMatchObject({primary:"www.example.org",currentDeploymentId:deployment.id,runtimeAllowed:false});
    expect((await api.get(`/api/agents/projects/${other.project.id}/diagnosis`)).statusCode).toBe(403);
  });
});

it("follows a real approved MCP database delivery through the project deployment and connection probe",async()=>{
  const {db,client,agent,app,config,project,deployment}=await context();
  const {SupabaseConnections}=await import("../src/services/supabase-connections.js");
  const {createSupabaseSecrets}=await import("../src/services/supabase-template.js");
  const {encryptString}=await import("../src/lib/security.js");
  const store=new SupabaseStore(db);
  const instanceId=newId("sb");
  const now=new Date().toISOString();
  const siteUrl="https://app.example.org";
  store.create({id:instanceId,name:"User database",status:"queued",version:"test",api_hostname:"api.example.org",
    studio_hostname:"studio.example.org",settings_json:JSON.stringify({siteUrl,redirectUrls:[]}),
    encrypted_secrets:encryptString(JSON.stringify(createSupabaseSecrets()),config.APP_SECRET),generation:newId("gen"),
    database_port:null,error:null,created_at:now,updated_at:now});
  store.finish(store.claim()!);
  store.update(instanceId,{status:"running"});
  db.updateDeployment(deployment.id,{status:"cancelled"});
  const args={projectId:project.id,instanceId,siteUrl};
  const action={kind:"supabase-publish",...args};
  const weak=client(await agent(["agent:environment","agent:supabase"],{instanceIds:[instanceId]}));
  expect((await weak.plan(action)).statusCode).toBe(403);
  const headers=await agent(["agent:environment","agent:supabase","agent:deploy"],{instanceIds:[instanceId]});
  const origin=await app.listen({host:"127.0.0.1",port:0});
  const plugin=createShelterServer({credentials:async()=>({serverUrl:origin,token:headers.authorization.slice(7)})});
  const mcp=new Client({name:"test",version:"1"},{capabilities:{elicitation:{form:{}}}});
  const {ElicitRequestSchema}=await import("@modelcontextprotocol/sdk/types.js");
  const requests:string[]=[];
  mcp.setRequestHandler(ElicitRequestSchema,async({params})=>{
    requests.push(params.message);return {action:"accept",content:{approve:true}};
  });
  const [a,b]=InMemoryTransport.createLinkedPair();
  await Promise.all([plugin.connect(a),mcp.connect(b)]);
  try{
    const call=async(name:string,args:Record<string,unknown>)=>(await mcp.callTool({name:"shelter_"+name,arguments:args})).structuredContent as Record<string,unknown>;
    const submitted=await call("publish_with_supabase",args);
    expect(submitted).toMatchObject({state:"accepted",result:{projectId:project.id,instanceId}});
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("SUPABASE_ANON_KEY");
    expect(requests[0]).not.toMatch(/connectionState|appState|serviceState/);
    const databaseStep = async (nextStep: string) => {
      expect(await call("get_supabase",{instanceId})).toMatchObject({
        connections: [{ projectId: project.id, nextStep }],
      });
    };
    await databaseStep("deploying");
    const planId=submitted.id;
    expect(await call("get_action",{planId})).toMatchObject({progress:{phase:"deploying",step:"queued",attempt:0}});
    const links=new SupabaseConnections(config,db);
    const dep=links.get(project.id)!.delivery!.deploymentId!;
    db.updateDeployment(dep,{status:"ready",runtime_container:"fixture"});
    db.updateProject(project.id,{active_deployment_id:dep});
    links.reconcile();
    expect(await call("get_action",{planId})).toMatchObject({progress:{phase:"checking",step:expect.any(String)}});
    await databaseStep("checking");
    const job=store.claim()!;
    links.recordCheck(project.id,dep,true,links.checkRevision(instanceId,project.id));
    store.finish(job);
    links.reconcile();
    expect(await call("wait_for_action",{planId})).toMatchObject({finished:true,progress:{phase:"verified"}});
    await databaseStep("verified");
    db.createDomain({ id: newId("dom"), project_id: project.id, hostname: "sign-in.example.org",
      zone_id: null, dns_record_id: null, status: "active", error: null, created_at: new Date().toISOString() });
    await databaseStep("review_address");
    expect(requests).toHaveLength(1);
    db.sqlite.prepare("DELETE FROM agent_instances WHERE instance_id=?").run(instanceId);
    expect((await client(headers).get("/api/agents/plans/"+planId)).statusCode).toBe(403);
  }finally{await mcp.close();await plugin.close()}
});

describe("managed model grants and receipts",()=>{
  it("uses a real MCP client for a scoped inspection, approval, activation receipt and separate invocation",async()=>{
    const {app,agent,db,config,client,session}=await context();
    const {capacity,fakeRuntime,fixtureMetadata,repository}=await import("./fixtures/inference.js");
    const {ModelWorker}=await import("../src/services/inference-worker.js");
    const {startPlayground}=await import("../src/services/inference-playground.js");
    const runtime=fakeRuntime();
    const worker=new ModelWorker(config,db,runtime);
    expect((await client(session).get("/api/models")).json().playgroundAvailable).toBe(false);
    const socket=await startPlayground(config,db,runtime);
    capacity(db);
    const origin=await app.listen({host:"127.0.0.1",port:0});
    const base=fetch;
    const spy=vi.spyOn(globalThis,"fetch").mockImplementation((input,init)=>
      String(input).startsWith("https://huggingface.co/api/models/")?Promise.resolve(Response.json(fixtureMetadata())):base(input,init));
    const headers=await agent(["agent:model-read","agent:model-provision","agent:model-invoke"],{projectIds:[]});
    const plugin=createShelterServer({credentials:async()=>({serverUrl:origin,token:headers.authorization.slice(7)})});
    const mcp=new Client({name:"test",version:"1"},{capabilities:{elicitation:{form:{}}}});
    const {ElicitRequestSchema}=await import("@modelcontextprotocol/sdk/types.js");
    const prompts:string[]=[];
    mcp.setRequestHandler(ElicitRequestSchema,async({params})=>{
      prompts.push(params.message);return {action:"accept",content:{approve:true}};
    });
    const [a,b]=InMemoryTransport.createLinkedPair();
    await Promise.all([plugin.connect(a),mcp.connect(b)]);
    try{
      const names=(await mcp.listTools()).tools.map(t=>t.name);
      expect(names).toContain("shelter_inspect_model");
      expect(names).not.toContain("shelter_connect_model");
      expect(names).not.toContain("shelter_delete_model");
      const call=async(name:string,args:Record<string,unknown>={})=>(await mcp.callTool({name:"shelter_"+name,arguments:args})).structuredContent as Record<string,unknown>;
      const check=await call("inspect_model",{repository});
      expect(check).toMatchObject({capacity:{fits:true,availableMemory:null,serverBusy:null},model:{repository}});
      const submitted=await call("create_model",{reviewId:check.reviewId});
      expect(submitted).toMatchObject({state:"accepted",result:{status:"requested"}});
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("model.Q4_K_M.gguf");
      const {modelId} = submitted.result as {modelId:string};
      const planId=String(submitted.id);
      expect((await client(headers).execute(planId)).statusCode).toBe(409);
      expect(await call("get_action",{planId})).toMatchObject({progress:{phase:"requested",step:"requested",attempt:0}});
      await worker.processNext();
      expect(await call("wait_for_action",{planId})).toMatchObject({finished:true,progress:{phase:"completed",attempt:1,state:"finished"}});
      expect(await call("list_models")).toMatchObject({models:[{id:modelId,state:"ready"}]});
      const weak=client(await agent(["agent:model-read"],{modelIds:[modelId]}));
      expect((await weak.plan({kind:"model-test",modelId})).statusCode).toBe(403);
      const projectOnly=client(await agent(["agent:deploy"]));
      expect((await projectOnly.get("/api/agents/models")).statusCode).toBe(403);
      expect((await projectOnly.get("/api/models")).statusCode).toBe(403);
      const invoke=await call("test_model",{modelId});
      expect(invoke).toMatchObject({state:"accepted"});
      expect(prompts).toHaveLength(2);
      await worker.processNext();
      expect(runtime.probe).toHaveBeenCalledTimes(2);
      db.sqlite.prepare("UPDATE inference_models SET checked_at=NULL WHERE id=?").run(modelId);
      const panel=(await client(session).get("/api/models")).json();
      expect(panel.playgroundAvailable).toBe(true);
      expect(panel.models[0].checkedAt).toBeNull();
      const revision=panel.models[0].revision;
      const prediction={modelId,revision,input:{text:"test prompt for the private socket"}};
      expect((await client(headers).post("/api/models/predict",prediction)).statusCode).toBe(403);
      expect((await client({cookie:session.cookie}).post("/api/models/predict",prediction)).statusCode).toBe(403);
      expect((await client(session).post("/api/models/predict",prediction)).json()).toMatchObject({output:{text:"short reply"}});
      const refreshed=(await client(session).get("/api/models")).json().models[0];
      expect(refreshed.checkedAt).toBeTruthy();
      expect(refreshed.testedAt).toBe(panel.models[0].testedAt);
      expect((await client(session).post("/api/models/predict",{...prediction,revision:1})).statusCode).toBe(409);
      expect((await client(session).post("/api/models/predict",{...prediction,input:{text:"x",callback:"https://example.org"}})).statusCode).toBe(400);
      for(const table of ["inference_models","inference_jobs","security_events","agent_requests"]){
        const raw=JSON.stringify(db.sqlite.prepare("SELECT * FROM "+table).all());
        expect(raw.includes(prediction.input.text)||raw.includes("short reply")).toBe(false);
      }
    }finally{spy.mockRestore();socket.close();await mcp.close();await plugin.close();}
  },20_000);

  it("rejects review theft, missing model grants, stale revisions and revoked queued operations",async()=>{
    const {agent,client,db,config,session}=await context();
    const {capacity,fakeRuntime,query,repository}=await import("./fixtures/inference.js");
    const {ModelStore}=await import("../src/services/inference-store.js");
    const {ModelWorker}=await import("../src/services/inference-worker.js");
    capacity(db);
    const api=new ModelStore(config,db),runtime=fakeRuntime(),worker=new ModelWorker(config,db,runtime);
    const scopes:AgentScope[]=["agent:model-read","agent:model-provision","agent:model-delete"];
    const first=client(await agent(scopes)),second=client(await agent(scopes));
    const tokenId=(await first.get("/api/api-tokens/current")).json().authentication.token.id;
    const review=await api.inspect(tokenId,{repository},query());
    const create={kind:"model-create",reviewId:review.reviewId};
    expect((await second.plan(create)).statusCode).toBe(409);
    const result=(await first.run(create)).json();
    const {modelId}=result.result;
    expect((await second.get("/api/agents/models")).json().models).toHaveLength(0);
    expect((await second.plan({kind:"model-stop",modelId})).statusCode).toBe(403);
    db.sqlite.prepare("UPDATE api_tokens SET revoked_at=? WHERE id=?").run(new Date().toISOString(),tokenId);
    await worker.processNext();
    expect(api.job(result.result.jobId).error_code).toBe("ACCESS_EXPIRED");
    expect(runtime.start).not.toHaveBeenCalled();
    const approved=client(await agent(scopes,{modelIds:[modelId]}));
    const deletePlan=(await approved.plan({kind:"model-delete",modelId})).json();
    expect((await approved.execute(deletePlan.id)).statusCode).toBe(400);
    expect((await client(session).post("/api/models/actions",{action:{kind:"model-start",modelId},revision:99})).statusCode).toBe(409);
    await approved.run({kind:"model-start",modelId});await worker.processNext();
    expect((await approved.execute(deletePlan.id,{confirmation:repository})).statusCode).toBe(409);
    const deleted=(await approved.run({kind:"model-delete",modelId},{confirmation:repository})).json();
    await worker.processNext();
    expect((await approved.get(deleted.statusPath)).json()).toMatchObject({progress:{phase:"completed"}});
  });
});

it.each(["approved","revoked","cancelled","changed"] as const)(
  "applies only the approved primary sign-in URL at worker time (%s)",async outcome=>{
    const {db,client,agent,config,project,deployment}=await context();
    const {SupabaseConnections}=await import("../src/services/supabase-connections.js");
    const {authorizeDatabaseJob}=await import("../src/services/agent-worker.js");
    const {createSupabaseSecrets}=await import("../src/services/supabase-template.js");
    const {encryptString}=await import("../src/lib/security.js");
    const store=new SupabaseStore(db), instanceId=newId("sb");
    const now=new Date().toISOString();
    const hostname="app.example.org",siteUrl="https://"+hostname;
    db.createDomain({id:newId("dom"),hostname,project_id:project.id,status:"active",error:null,zone_id:"zone",dns_record_id:"record",created_at:now});
    db.updateDeployment(deployment.id,{status:"cancelled"});
    const settings={siteUrl:"https://first.example.org",redirectUrls:["https://second.example.org"]};
    store.create({id:instanceId,name:"User database",status:"queued",version:"test",api_hostname:"api.example.org",
      studio_hostname:"studio.example.org",settings_json:JSON.stringify(settings),
      encrypted_secrets:encryptString(JSON.stringify(createSupabaseSecrets()),config.APP_SECRET),generation:newId("gen"),
      database_port:null,error:null,created_at:now,updated_at:now});
    store.finish(store.claim()!);
    store.update(instanceId,{status:"running"});
    const action={kind:"supabase-publish",instanceId,projectId:project.id,siteUrl};
    const options={instanceIds:[instanceId]};
    const weak=client(await agent(["agent:environment","agent:supabase","agent:deploy"],options));
    expect((await weak.plan(action)).statusCode).toBe(403);
    const api=client(await agent(["agent:environment","agent:supabase","agent:deploy","agent:domains"],options));
    expect((await api.plan({...action,siteUrl:"https://other.example.org"})).statusCode).toBe(409);
    const accepted=await api.run(action);
    expect(accepted.json().state).toBe("accepted");
    const job=store.claim()!;
    const links=new SupabaseConnections(config,db);
    const start=()=>authorizeDatabaseJob(db,job,links,true);
    authorizeDatabaseJob(db,job,links);
    expect(JSON.parse(store.get(instanceId).settings_json)).toEqual(settings);
    if(outcome==="revoked")db.sqlite.prepare("DELETE FROM agent_instances WHERE instance_id=?").run(instanceId);
    if(outcome==="cancelled")links.deliveries.cancel(project.id,instanceId,accepted.json().result.operationId);
    if(outcome==="changed")db.sqlite.prepare("UPDATE domains SET hostname=? WHERE project_id=?").run("replaced.example.org",project.id);
    if(outcome!=="approved"){
      expect(start).toThrow();
      expect(JSON.parse(store.get(instanceId).settings_json)).toEqual(settings);
      expect(db.listEnvironment(project.id)).toHaveLength(0);
      return;
    }
    start();start();
    expect(JSON.parse(store.get(instanceId).settings_json)).toMatchObject({
      redirectUrls:[...settings.redirectUrls,siteUrl],authSettingsJobId:job.id,authSettingsPending:true,
    });
    store.finish(job);
    links.reconcile();
    expect(links.get(project.id)?.delivery?.phase).toBe("deploying");
  },
);
