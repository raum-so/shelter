import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { normalizeServerUrl, type Credentials } from "@shelter/client/config";
import { createShelterServer } from "./server.js";

interface Session {
  transport: StreamableHTTPServerTransport;
  lastUsed: number;
}

// Single-operator bridge behind a trusted TLS proxy. The downstream bearer is
// independent of the upstream PAT. No user-supplied URL, workspace or cookie.
export function gateway(origin: string, key: string, credentials: Credentials, allowWrites = false) {
  const expected = new URL(normalizeServerUrl(origin));
  if (!/^[\w.-]{32,256}$/.test(key) || key === credentials.token || key.startsWith("shelter_pat_")) {
    throw new Error("Provide an independent high-entropy gateway key.");
  }
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const expectedKey = digest("Bearer " + key);
  const sessions = new Map<string, Session>();
  const http = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (request, response) => {
    const { headers, method, url } = request;
    response.setHeader("cache-control", "no-store");
    const reject = (status: number) => { response.writeHead(status).end(); };
    if (url !== "/mcp") return reject(404);
    if (headers.host !== expected.host || (headers.origin !== undefined && headers.origin !== expected.origin)) return reject(403);
    if (!timingSafeEqual(expectedKey, digest(headers.authorization ?? "")) || request.headersDistinct.authorization?.length !== 1) {
      response.setHeader("www-authenticate", "Bearer");
      return reject(401);
    }
    if (!["POST","GET","DELETE"].includes(method ?? "")) return reject(405);
    const id = headers["mcp-session-id"];
    if (id !== undefined && typeof id !== "string") return reject(400);
    try {
      if (id !== undefined) {
        const session = sessions.get(id);
        if (!session) return reject(404);
        session.lastUsed = Date.now();
        await session.transport.handleRequest(request, response);
        return;
      }
      if (method !== "POST") return reject(400);
      if (sessions.size >= 24) return reject(429);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID, maxRequestBodySize: 64 * 1024,
        onsessioninitialized: sessionId => { sessions.set(sessionId, { transport, lastUsed: Date.now() }); },
        onsessionclosed: sessionId => { sessions.delete(sessionId); }
      });
      const server = createShelterServer({ remote: true, readOnly: !allowWrites, credentials: async () => credentials });
      await server.connect(transport);
      await transport.handleRequest(request, response);
      if (!transport.sessionId) await server.close();
    } catch {
      if (!response.headersSent) reject(400);
      else response.end();
    }
  });
  const timer = setInterval(() => {
    for (const [id, session] of sessions) if (session.lastUsed < Date.now() - 15 * 60_000) {
      sessions.delete(id);
      void session.transport.close();
    }
  }, 60_000).unref();
  http.once("close", () => {
    clearInterval(timer);
    for (const { transport } of sessions.values()) void transport.close();
    sessions.clear();
  });
  return http;
}
