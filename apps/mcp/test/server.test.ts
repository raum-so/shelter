import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createShelterServer } from "../src/server.js";
import * as secret from "../src/secret.js";
import { cleanText, result, ToolError } from "../src/security.js";
import { readResponse } from "@shelter/client/response";
import { pairDevice } from "@shelter/client/device";

const origin = "https://panel.example.org";
const projectId = "prj_" + "1".repeat(32);
const deploymentId = "dep_" + "2".repeat(32);
const id = "plan_" + "3".repeat(32);
const approve: ElicitResult = { action: "accept", content: { approve: true } };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function session(initial: string[], options: { noForm?: boolean; readOnly?: boolean; remote?: boolean } = {}) {
  const credential = randomBytes(32).toString("base64url");
  const plan: { action?: object; target: Record<string, string>; change?: object } = { target: { project: "Site" } };
  const state = { scopes: initial, features:undefined as string[]|undefined, answer: approve, fail: false, outcomeId: id };
  const prompts: string[] = [];
  const decisions: Array<{ approved: boolean; confirmation?: string; value?: string }> = [];
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.origin !== origin || new Headers(init.headers).get("authorization") !== "Bearer " + credential ||
      init.redirect !== "error") throw new Error();
    const path = url.pathname;
    paths.push(path + url.search);
    const body = JSON.parse(String(init.body ?? "{}"));
    if (path === "/api/api-tokens/current") {
      return Response.json({ authentication: { type: "api_token", token: { scopes: state.scopes, features:state.features,projectIds: [projectId] } },
        user: { private: credential } });
    }
    if (path === "/api/agents/plans") {
      plan.action = body;
      return Response.json({ id, action: { ...body, ...plan.change }, target: plan.target,
        expiresAt: new Date(Date.now() + 300_000).toISOString() });
    }
    if (path === "/api/agents/plans/" + id + "/execute") {
      decisions.push(body);
      if (state.fail) throw new Error(credential);
      return Response.json({ id: state.outcomeId, state: "accepted", result: { deploymentId, status: "queued", private: credential } });
    }
    if (path === "/api/agents/plans/" + id) {
      return Response.json({ id, state: "accepted", result: { deploymentId, status: "ready", other: "hidden" } });
    }
    const deployment = { id: deploymentId, projectId, status: "failed", failureKind: "build", private: "hidden" };
    const older = { ...deployment, id: "dep_old", status: "ready", failureKind: null, commitSha: "1".repeat(40) };
    const project = { domains: [{ id: "domain-1", hostname: "app.example.org", status: "active" }],
      deployments: [deployment, older], id: projectId, name: "Site", status: "ready", currentDeployment: deployment,
      activeDeploymentId: "dep_old", environmentKeys: ["UPSTREAM"], requiredEnvironmentKeys: ["SERVICE"], secretExtras: "hidden" };
    if (path === "/api/projects") return Response.json({ projects: [project] });
    if (path === "/api/projects/" + projectId) return Response.json({ project });
    if (path === "/api/deployments/" + deploymentId) return Response.json({ deployment });
    if (path === "/api/healthz") return Response.json({ status: "ok", worker: "online" });
    if (path.endsWith("/logs")) return Response.json({ status: "failed", logs: [
      { id: 5, stream: "stderr", message: "Authorization: Bearer " + credential },
      { id: 6, stream: "stderr", message: "\u001b[31mfailed\u001b[0m", trace: "hidden" },
      { id: 7, stream: "stderr", message: credential }
    ] });
    return Response.json({ error: "internal " + credential, code: "NOT_AVAILABLE" }, { status: 403 });
  });
  const server = createShelterServer({ credentials: async () => ({ token: credential, serverUrl: origin }),
    readOnly: !!options.readOnly, remote: !!options.remote });
  const client = new Client({ name: "test", version: "1" },
    { capabilities: options.noForm ? {} : { elicitation: { form: {} } } });
  if (!options.noForm) client.setRequestHandler(ElicitRequestSchema, async request => {
    prompts.push(request.params.message);
    return state.answer;
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  cleanup.push(async () => { await client.close(); await server.close(); });
  const list = async () => (await client.listTools()).tools.map(tool => tool.name.slice("shelter_".length));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name: "shelter_" + name, arguments: args });
    expect(JSON.stringify(reply).includes(credential)).toBe(false);
    return reply.structuredContent;
  };
  return { list, call, paths, plan, decisions, prompts, state };
}

describe("Shelter MCP protocol", () => {
  it("supports older read-only installations and distinguishes the live release from a failed latest build", async () => {
    const { call, list, paths } = await session(["projects:read"]);
    const tools = await list();
    expect(tools).toContain("get_build_logs");
    for (const name of ["deploy", "list_domains", "get_runtime", "get_action", "list_supabase"]) expect(tools).not.toContain(name);
    expect(await call("overview")).toMatchObject({ total: 1, active: 1, lastBuildFailed: [{ id: projectId, name: "Site" }] });
    expect(await call("wait_for_deployment", { deploymentId })).toMatchObject({
      terminal: true, activeDeploymentId: "dep_old", servingProduction: false
    });
    const logs = await call("get_build_logs", { deploymentId, limit: 2, after: 4 });
    expect(logs).toEqual({ status: "failed", untrusted: true, legacyFirstPage: true, nextAfter: 6,
      logs: [{ id: 5, stream: "stderr", message: "[REDACTED]" }, { id: 6, stream: "stderr", message: "failed" }] });
    expect(paths.at(-1)).toMatch(/logs\?after=4$/);
    expect(await call("check_environment", { projectId, keys: ["UPSTREAM","API"] })).toMatchObject({ missing: ["SERVICE","API"] });
    expect(JSON.stringify(await call("get_project", { projectId }))).not.toContain("hidden");
  });

  it("resolves an exact hostname and keeps an older active release outside the history limit", async () => {
    const { call, paths } = await session(["agent:read"]);
    const output = await call("project_card", { target: "APP.example.org", limit: 1 });
    expect(output).toMatchObject({ projectCard: {
      hostname: "app.example.org", active: { id: "dep_old", status: "ready" },
      latest: { id: deploymentId, failureKind: "build" }, deployments: [{ id: deploymentId }]
    } });
    expect(JSON.stringify(output)).not.toContain("hidden");
    expect(await call("project_card", { target: "https://app.example.org" })).toMatchObject({ code: "INVALID_DATA" });
    expect(await call("project_card", { target: "other.example.org" })).toMatchObject({ code: "PROJECT_NOT_FOUND" });
    expect(paths.at(-1)).toBe("/api/projects");
  });

  it("rejects broad and mixed tokens, filters capabilities and checks again after discovery", async () => {
    const { call, list, state, paths } = await session(["agent:read","agent:deploy"]);
    expect(await list()).toContain("deploy");
    state.scopes = ["agent:read"];
    expect(await call("deploy", { projectId })).toMatchObject({ code: "INSUFFICIENT_SCOPE" });
    expect(paths).not.toContain("/api/agents/plans");
    for (const scopes of [["projects:read","deployments:write"], ["agent:read","projects:read"], ["agent:deploy"], []]) {
      state.scopes = scopes;
      expect(await list()).toEqual(["whoami"]);
      expect(await call("whoami")).toMatchObject({ code: "UNSAFE_TOKEN" });
    }
  });

  it.each([{ noForm: true }, { readOnly: true }])("requires interactive forms and writable mode %s", async options => {
    const { call, list, prompts } = await session(["agent:read","agent:deploy"], options);
    expect(await list()).not.toContain("deploy");
    expect(await call("deploy", { projectId })).toMatchObject({ code: "TOOL_UNAVAILABLE" });
    expect(prompts).toEqual([]);
  });

  it("validates arguments, never takes an approval from the model and rejects a different server plan", async () => {
    const { call, paths, decisions, prompts, plan } = await session(["agent:read","agent:deploy"]);
    expect(await call("deploy", { projectId, approved: true })).toMatchObject({ code: "INVALID_DATA" });
    expect(await call("get_deployment", { deploymentId: "../admin" })).toMatchObject({ code: "INVALID_DATA" });
    expect(await call("get_build_logs", { deploymentId, limit: 500 })).toMatchObject({ code: "INVALID_DATA" });
    expect(paths.every(path => path === "/api/api-tokens/current")).toBe(true);
    plan.change = { projectId: "prj_unexpected" };
    expect(await call("deploy", { projectId })).toMatchObject({ code: "PLAN_MISMATCH" });
    expect(prompts).toEqual([]);
    expect(decisions).toEqual([]);
  });

  it("refuses extra actions, misleading targets, absent typed checks and unsafe labels before displaying a form", async () => {
    const { call, decisions, prompts, plan, state } = await session(["agent:read","agent:deploy","agent:delete"]);
    plan.change = { branch: "unexpected" };
    expect(await call("deploy", { projectId })).toMatchObject({ code: "PLAN_MISMATCH" });
    delete plan.change;
    for (const target of [{ projectId: "prj_other" }, { project: "Site\nbranch = other" }, { typeToConfirm: "Site" }]) {
      plan.target = target;
      expect(await call("deploy", { projectId })).toMatchObject({ code: "PLAN_MISMATCH" });
    }
    for (const typeToConfirm of [undefined, "", "Other"]) {
      plan.target = typeToConfirm === undefined ? { project: "Site" } : { project: "Site", typeToConfirm };
      expect(await call("delete_project", { projectId })).toMatchObject({ code: "PLAN_MISMATCH" });
    }
    expect(prompts).toEqual([]);
    expect(decisions).toEqual([]);
    plan.target = { project: "Site" };
    state.outcomeId = "plan_" + "4".repeat(32);
    expect(await call("deploy", { projectId })).toMatchObject({ code: "CHECK_ACTION", planId: id });
    expect(decisions).toHaveLength(1);
  });

  it("binds the form to the actual origin, action and exact target, respects a decline and recovers after timeout", async () => {
    const { call, decisions, prompts, state, plan } = await session(["agent:read","agent:deploy","agent:delete"]);
    state.answer = { action: "decline" };
    expect(await call("deploy", { projectId })).toMatchObject({ code: "NOT_CONFIRMED" });
    expect(prompts[0]).toContain(origin);
    expect(prompts[0]).toContain(projectId);
    expect(prompts[0]).toContain("Project · Site");
    expect(prompts[0]).toContain("Project ID · "+projectId);
    expect(prompts[0]!.indexOf("Project · Site")).toBeLessThan(prompts[0]!.indexOf(projectId));
    plan.target.typeToConfirm = "Site";
    state.answer = { action: "accept", content: { target: "Site2" } };
    expect(await call("delete_project", { projectId })).toMatchObject({ code: "NOT_CONFIRMED" });
    state.answer = { action: "accept", content: { target: "Site" } };
    expect(await call("delete_project", { projectId })).toMatchObject({ state: "accepted" });
    expect(decisions).toEqual([{ approved: false }, { approved: false }, { approved: true, confirmation: "Site" }]);
    state.answer = approve;
    delete plan.target.typeToConfirm;
    state.fail = true;
    expect(await call("deploy", { projectId })).toMatchObject({ code: "CHECK_ACTION", planId: id });
    expect(await call("get_action", { planId: id })).toEqual({ id, state: "accepted", result: { deploymentId, status: "ready" } });
    expect(decisions).toHaveLength(4);
  });

  it("hands off environment values only on execute, outside tool arguments, plans, prompts and results", async () => {
    const { call, decisions, prompts, plan } = await session(["agent:read","agent:environment"]);
    const value = randomBytes(16).toString("base64url");
    vi.stubEnv("SHELTER_MCP_VALUE_SERVICE", value);
    const args = { projectId, key: "SERVICE", target: "production" };
    expect(await call("set_environment", { ...args, value })).toMatchObject({ code: "INVALID_DATA" });
    const response = await call("set_environment", args);
    expect(JSON.stringify({ prompts, plan, response }).includes(value)).toBe(false);
    expect(decisions.length === 1 && decisions[0]?.value === value).toBe(true);
  });

  it("opens a hidden value prompt only after approval and rejects cancelled input", async () => {
    const { call, decisions, prompts, plan, state } = await session(["agent:read","agent:environment"]);
    const value = randomBytes(24).toString("base64url");
    vi.stubEnv("SHELTER_MCP_VALUE_SERVICE", undefined);
    const prompt = vi.spyOn(secret, "readValue")
      .mockRejectedValueOnce(new ToolError("NOT_CONFIRMED", "Local value entry cancelled."))
      .mockResolvedValue(value);
    const args = { projectId, key: "SERVICE", target: "production" };
    state.answer = { action: "cancel" };
    expect(await call("set_environment", args)).toMatchObject({ code: "NOT_CONFIRMED" });
    expect(prompt).not.toHaveBeenCalled();
    state.answer = approve;
    expect(await call("set_environment", args)).toMatchObject({ code: "NOT_CONFIRMED" });
    expect(decisions).toEqual([{ approved: false }, { approved: false }]);
    const response = await call("set_environment", args);
    expect(JSON.stringify({ prompts, plan, response }).includes(value)).toBe(false);
    expect(prompt).toHaveBeenCalledWith(origin, args, expect.any(AbortSignal));
    expect(decisions.length === 3 && decisions[2]?.value === value).toBe(true);
  });

  it("limits both network input and tool output, strips controls and suppresses common secret formats", async () => {
    await expect(readResponse(new Response("12345"), 4)).rejects.toThrow("size limit");
    expect(() => result({ data: Array(200).fill("a ".repeat(600)) })).toThrow("safe size");
    const random = randomBytes(12).toString("hex");
    for (const line of ["https://service:" + random + "@example.org", "cookie=" + random,
      "ghp_" + random, "API_KEY=" + random, "bearer " + random]) expect(cleanText(line)).toBe("[REDACTED]");
    expect(cleanText("\u001b[33mwarning\u001b[0m\u202E\n")).toBe("warning  ");
  });

  it("pairs with a trusted origin without forwarding other credentials and stops immediately on decline", async () => {
    const folder = await mkdtemp(join(tmpdir(), "shelter-client-"));
    cleanup.push(() => rm(folder, { recursive: true, force: true }));
    vi.stubEnv("XDG_CONFIG_HOME", folder);
    const device = randomBytes(32).toString("base64url");
    const code = randomBytes(5).toString("hex").toUpperCase();
    const token = "shelter_pat_v1_" + randomBytes(32).toString("base64url");
    let exchanges = 0;
    const post: typeof fetch = async (path, init) => {
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBeNull();
      if (path === origin + "/api/agents/devices") return Response.json({ device, code });
      if (path === origin + "/api/agents/devices/exchange" && JSON.parse(String(init?.body)).device === device) {
        exchanges++;
        return Response.json({ pending: false, token });
      }
      throw new Error("Unexpected request");
    };
    await expect(pairDevice(origin, async () => false, post)).rejects.toThrow("cancelled");
    expect(exchanges).toBe(0);
    const paired = await pairDevice(origin, async info =>
      info.code === code && info.verificationUrl === origin + "/settings/api?agent=pair", post);
    expect(paired === token).toBe(true);
    expect(exchanges).toBe(1);
    await expect(pairDevice("https://x.example.org/api", async () => true, post)).rejects.toThrow("path");
  });
});

it("requires a reviewed storage target and a separate external backup copy permission", async () => {
  const { call, list, state, plan, prompts, decisions } = await session(["agent:read","agent:supabase","agent:restore"]);
  const tool="copy_supabase_backup";
  const args={instanceId:"sb_"+"1".repeat(32),backupId:"sbb_"+"2".repeat(32)};
  state.features=["supabase-workflows","supabase-copy"];
  expect(await list()).not.toContain(tool);
  state.features=["supabase-workflows"];
  state.scopes.push("agent:backup-copy");
  expect(await list()).not.toContain(tool);
  state.features.push("supabase-copy");
  expect(await list()).toContain(tool);
  expect(await call(tool,args)).toMatchObject({code:"PLAN_MISMATCH"});
  expect(prompts).toEqual([]);
  plan.target={ instance:"Example DB",storageTarget:"storage.example.invalid/archive",backupCreatedAt:"2026-01-03T15:00:00Z",storageRevision:"1".repeat(64) };
  // Long opaque values still trip the client's secret filter. Reviewed
  // state uses the same bounded revision representation as app changes.
  expect(await call(tool,args)).toMatchObject({code:"PLAN_MISMATCH"});
  expect(prompts).toEqual([]);
  plan.target.storageRevision=Buffer.from("1".repeat(64),"hex").toString("base64url");
  expect(await call(tool,args)).toMatchObject({state:"accepted"});
  expect(prompts[0]).toContain("storage.example.invalid/archive");
  expect(prompts[0]).toContain("2026-01-03");
  expect(prompts[0]).not.toContain(plan.target.storageRevision);
  expect(decisions).toEqual([{approved:true}]);
});

it("only exposes new operations with both server capabilities and matching grants",async()=>{
  const {call,list,state,decisions} = await session(["agent:read","agent:supabase","agent:deploy","agent:environment","agent:domains","agent:analytics"]);
  expect(await list()).not.toContain("publish_with_supabase");
  state.features=["diagnostics","supabase-workflows","primary-domain","analytics"];
  expect(await list()).toEqual(expect.arrayContaining(["publish_with_supabase","test_supabase_connection","verify_supabase_backup","diagnose_project","set_primary_domain","get_traffic"]));
  const args={projectId,instanceId:"sb_"+"a".repeat(32),siteUrl:"https://site.example.org"};
  expect(await call("publish_with_supabase",args)).toMatchObject({state:"accepted"});
  state.scopes=["agent:read","agent:supabase"];
  expect(await call("publish_with_supabase",args)).toMatchObject({code:"INSUFFICIENT_SCOPE"});
  expect(await list()).not.toContain("get_traffic");
  expect(decisions).toHaveLength(1);
});
