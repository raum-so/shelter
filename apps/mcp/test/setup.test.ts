import { randomBytes } from "node:crypto";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { readConfig, writeConfig } from "@shelter/client/config";
import { afterEach, expect, it, vi } from "vitest";
import { createShelterServer } from "../src/server.js";
import { agentPaths, ToolError } from "../src/security.js";
import * as secret from "../src/secret.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("keeps a native token login out of MCP and resets workspace consent on a new login", async () => {
  const root = await mkdtemp(join(tmpdir(), "shelter-native-"));
  vi.stubEnv("XDG_CONFIG_HOME", root);
  vi.stubEnv("PLUGIN_ROOT", root);
  vi.stubEnv("SHELTER_URL", undefined);
  vi.stubEnv("SHELTER_TOKEN", undefined);
  const tokens = new Map([
    ["https://first.example.org", "shelter_pat_v1_" + randomBytes(32).toString("base64url")],
    ["https://second.example.org", "shelter_pat_v1_" + randomBytes(32).toString("base64url")]
  ]);
  let origin = "https://first.example.org";
  const prompt = vi.spyOn(secret, "readAgentToken").mockImplementation(async url => tokens.get(url)!);
  const forms: string[] = [];
  let wrongDestination = false;
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (!tokens.has(url.origin) || new Headers(init.headers).get("authorization") !== "Bearer " + tokens.get(url.origin)) {
      wrongDestination = true;
      throw new Error();
    }
    if (url.pathname === "/api/api-tokens/current") {
      return Response.json({ authentication: { type: "api_token", token: { scopes: ["agent:read"] } } });
    }
    if (url.pathname === "/api/projects/analyze") return Response.json({ analysis: { applications: [] } });
    throw new Error("Unexpected path");
  });
  const server = createShelterServer();
  const client = new Client({ name: "test", version: "1" }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler(ElicitRequestSchema, async request => {
    forms.push(JSON.stringify(request.params));
    if (request.params.mode !== "url" && "origin" in request.params.requestedSchema.properties) {
      return { action: "accept", content: { origin, useToken: true } };
    }
    return { action: "accept", content: { approve: true } };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await client.callTool({ name: "shelter_" + name, arguments: args });
    for (const token of tokens.values()) expect(JSON.stringify({ reply, forms }).includes(token)).toBe(false);
    return reply.structuredContent;
  };
  try {
    await writeFile(join(root, "index.html"), "");
    await Promise.all([server.connect(a), client.connect(b)]);
    expect(await call("connect", { origin, token: "unexpected" })).toMatchObject({ code: "INVALID_DATA" });
    expect(prompt).not.toHaveBeenCalled();
    expect(await call("connect")).toMatchObject({ serverUrl: origin, scopes: ["agent:read"] });
    expect((await readConfig(agentPaths()))?.token === tokens.get(origin)).toBe(true);
    expect(await readConfig()).toBeNull();
    if (process.platform !== "win32") expect((await stat(agentPaths().file)).mode & 0o777).toBe(0o600);
    expect(await call("analyze_project")).toMatchObject({ code: "NO_WORKSPACE" });
    expect(await call("use_workspace", { path: root })).toMatchObject({ selected: true });
    expect(await call("analyze_project")).toMatchObject({ manifestCount: 1 });
    prompt.mockRejectedValueOnce(new ToolError("NOT_CONFIRMED", "Cancelled."));
    expect(await call("connect")).toMatchObject({ code: "NOT_CONFIRMED" });
    expect((await readConfig(agentPaths()))?.token === tokens.get(origin)).toBe(true);
    origin = "https://second.example.org";
    expect(await call("connect")).toMatchObject({ serverUrl: origin });
    expect(await call("analyze_project")).toMatchObject({ code: "NO_WORKSPACE" });
    expect(wrongDestination).toBe(false);
    expect(await call("disconnect")).toEqual({ removed: true });
    expect(await readConfig(agentPaths())).toBeNull();
  } finally {
    await client.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("blocks use of a previous login while browser authorization is pending", async () => {
  const root = await mkdtemp(join(tmpdir(), "shelter-switch-"));
  vi.stubEnv("XDG_CONFIG_HOME", root);
  vi.stubEnv("SHELTER_URL", undefined);
  vi.stubEnv("SHELTER_TOKEN", undefined);
  const old = "https://first.example.org";
  const origin = "https://next.example.org";
  const token = "shelter_pat_v1_" + randomBytes(32).toString("base64url");
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: URL) => {
    calls.push(url.origin);
    return Response.json({ authentication: { type: "api_token", token: { scopes: ["agent:read"] } } });
  });
  const server = createShelterServer({ openAuthorization: async () => {} });
  const client = new Client({ name: "test", version: "1" }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler(ElicitRequestSchema, async () => ({ action: "accept", content: { approve: true } }));
  const refreshed = vi.fn();
  client.setNotificationHandler(ToolListChangedNotificationSchema, refreshed);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name: "shelter_" + name, arguments: args })).structuredContent;
  try {
    await writeConfig({ serverUrl: old, token }, agentPaths());
    await Promise.all([server.connect(a), client.connect(b)]);
    expect(await call("whoami")).toMatchObject({ serverUrl: old });
    const online = globalThis.fetch;
    vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
    const offline = await client.listTools();
    expect(offline.tools.map(tool => tool.name).sort()).toEqual(["shelter_connect", "shelter_disconnect", "shelter_whoami"]);
    vi.stubGlobal("fetch", online);
    expect(await call("whoami")).toMatchObject({ serverUrl: old });
    await vi.waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
    const available = (await client.listTools()).tools.map(tool => tool.name);
    expect(available).toContain("shelter_list_projects");
    expect(available).not.toContain("shelter_deploy");
    calls.length = 0;
    expect(await call("connect", { origin })).toMatchObject({ pending: true, serverUrl: origin });
    expect(await call("whoami")).toMatchObject({ pending: true, serverUrl: origin });
    const pending = await client.listTools();
    expect(pending.tools.map(tool => tool.name).sort()).toEqual(["shelter_connect", "shelter_disconnect", "shelter_whoami"]);
    expect(await call("list_projects")).toMatchObject({ code: "LOGIN_PENDING" });
    expect(await call("deploy", { projectId: "prj_" + "1".repeat(32) })).toMatchObject({ code: "LOGIN_PENDING" });
    expect(calls).toEqual([]);
    expect(await call("disconnect")).toEqual({ removed: true });
    expect(await readConfig(agentPaths())).toBeNull();
  } finally {
    await client.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

it("ties folder and upload consent to the current grant and drops stale approvals", async () => {
  const root = await mkdtemp(join(tmpdir(), "shelter-consent-"));
  vi.stubEnv("PLUGIN_ROOT", root);
  const serverUrl = "https://panel.example.org";
  let token = randomBytes(32).toString("base64url");
  let onConfirm = () => {};
  const decisions: boolean[] = [];
  const projectId = "prj_" + "1".repeat(32);
  const id = "plan_" + "2".repeat(32);
  const rotate = () => { token = randomBytes(32).toString("base64url"); };
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname === "/api/api-tokens/current") {
      const scopes = ["agent:read", "agent:deploy", "agent:environment", "agent:upload"];
      return Response.json({ authentication: { type: "api_token", token: { scopes, features: ["local-publish"] } } });
    }
    const body = JSON.parse(String(init.body ?? "{}"));
    if (url.pathname === "/api/agents/plans") {
      return Response.json({ id, action: body, target: { project: "Site" },
        expiresAt: new Date(Date.now() + 300_000).toISOString() });
    }
    if (url.pathname === "/api/agents/plans/" + id + "/execute") {
      decisions.push(body.approved);
      return Response.json({});
    }
    throw new Error("Unexpected request");
  });
  const server = createShelterServer({ credentials: async () => ({ token, serverUrl }) });
  const client = new Client({ name: "test", version: "1" }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler(ElicitRequestSchema, async () => {
    onConfirm();
    return { action: "accept", content: { approve: true } };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name: "shelter_" + name, arguments: args })).structuredContent;
  try {
    await writeFile(join(root, "index.html"), "<main>example</main>");
    await Promise.all([server.connect(a), client.connect(b)]);
    expect(await call("use_workspace", { path: root })).toMatchObject({ selected: true });
    const preview = await call("preview_local_upload") as { manifest: string };
    expect(preview.manifest).toHaveLength(43);
    rotate();
    const publish = () => call("publish_local_project", { projectId, manifest: preview.manifest });
    expect(await publish()).toMatchObject({ code: "NO_WORKSPACE" });
    expect(await call("use_workspace", { path: root })).toMatchObject({ selected: true });
    expect(await publish()).toMatchObject({ code: "REVIEW_REQUIRED" });
    onConfirm = rotate;
    expect(await call("deploy", { projectId })).toMatchObject({ code: "LOGIN_CHANGED" });
    onConfirm = () => {};
    vi.spyOn(secret, "readValue").mockImplementation(async () => {
      rotate();
      return randomBytes(32).toString("base64url");
    });
    expect(await call("set_environment", { projectId, key: "SAMPLE", target: "production" }))
      .toMatchObject({ code: "LOGIN_CHANGED" });
    expect(decisions).toEqual([false, false]);
  } finally {
    await client.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
