import { randomBytes } from "node:crypto";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, expect, it } from "vitest";
import { gateway } from "../src/http.js";

const servers: Server[] = [];
const token = randomBytes(32).toString("base64url");
const key = randomBytes(32).toString("base64url");
const host = "gateway.example.org";

async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  for (const server of servers.splice(0).reverse()) {
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

it("requires a separate gateway credential and refuses insecure public origins", () => {
  const credentials = { token, serverUrl: "https://panel.example.org" };
  expect(() => gateway("https://" + host, token, credentials)).toThrow("independent");
  expect(() => gateway("https://" + host, "short", credentials)).toThrow("independent");
  expect(() => gateway("http://" + host, key, credentials)).toThrow("HTTPS");
});

it.each([false, true])("guards every request and keeps secrets and workspace tools local (writes %s)", async writes => {
  let upstream = 0;
  const projectId = "prj_" + "1".repeat(32);
  const planId = "plan_" + "2".repeat(32);
  const decisions: boolean[] = [];
  const panel = await listen(createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer " + token) { res.writeHead(401).end(); return; }
    upstream++;
    res.setHeader("content-type", "application/json");
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      if (req.url === "/api/agents/plans") {
        res.end(JSON.stringify({ id: planId, action: JSON.parse(body), target: { project: "Site" },
          expiresAt: new Date(Date.now() + 300_000).toISOString() }));
        return;
      }
      if (req.url === "/api/agents/plans/" + planId + "/execute") {
        const { approved } = JSON.parse(body);
        decisions.push(approved);
        res.end(JSON.stringify({ id: planId, state: approved ? "accepted" : "rejected" }));
        return;
      }
      res.writeHead(404).end();
      return;
    }
    res.end(JSON.stringify({ authentication: { type: "api_token", token: { scopes: ["agent:read","agent:deploy","agent:environment"] } } }));
  }));
  const port = await listen(gateway("https://" + host, key, { serverUrl: "http://127.0.0.1:" + panel, token }, writes));
  // Simulate the trusted proxy preserving the public Host.
  const proxy = await listen(createServer((req, res) => {
    const forward = request({ host: "127.0.0.1", port, method: req.method, path: req.url,
      headers: { ...req.headers, host } }, response => {
      res.writeHead(response.statusCode!, response.headers);
      response.pipe(res);
    });
    forward.on("error", () => res.destroy());
    res.on("close", () => forward.destroy());
    req.pipe(forward);
  }));
  const url = "http://127.0.0.1:" + proxy + "/mcp";
  const headers = { authorization: "Bearer " + key };
  expect((await fetch("http://127.0.0.1:" + port + "/mcp", { headers })).status).toBe(403);
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url + "?token=bad", { headers })).status).toBe(404);
  expect((await fetch(url, { headers: { ...headers, origin: "https://other.example.org" } })).status).toBe(403);
  expect((await fetch(url, { headers: { ...headers, "mcp-session-id": "unknown" } })).status).toBe(404);
  expect(upstream).toBe(0);
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } });
  const client = new Client({ name: "test", version: "1" }, { capabilities: { elicitation: { form: {} } } });
  let accept = false;
  const prompts: string[] = [];
  client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
    prompts.push(params.message);
    return accept ? { action: "accept", content: { approve: true } } : { action: "decline" };
  });
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map(row => row.name);
    expect(tools).toContain("shelter_list_projects");
    expect(tools.includes("shelter_deploy")).toBe(writes);
    for (const name of ["connect","set_environment","use_workspace","link_project","analyze_project"]) {
      expect(tools).not.toContain("shelter_" + name);
    }
    const deploy = async () => (await client.callTool({ name: "shelter_deploy", arguments: { projectId } })).structuredContent;
    if (writes) {
      expect(await deploy()).toMatchObject({ code: "NOT_CONFIRMED" });
      accept = true;
      expect(await deploy()).toEqual({ id: planId, state: "accepted" });
      expect(decisions).toEqual([false, true]);
      expect(prompts).toHaveLength(2);
      expect(prompts.every(message => message.includes(projectId) && !message.includes(token) && !message.includes(key))).toBe(true);
    } else {
      expect(await deploy()).toMatchObject({ code: "TOOL_UNAVAILABLE" });
      expect(decisions).toEqual([]);
      expect(prompts).toEqual([]);
    }
    const sessionId = transport.sessionId!;
    expect((await fetch(url, { headers: { "mcp-session-id": sessionId } })).status).toBe(401);
    await transport.terminateSession();
    expect((await fetch(url, { headers: { ...headers, "mcp-session-id": sessionId } })).status).toBe(404);
    expect(upstream).toBe(writes ? 7 : 1);
  } finally { await client.close(); }
});
