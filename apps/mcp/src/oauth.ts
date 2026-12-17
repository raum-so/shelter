import { execFile } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { z } from "zod";
import { readResponse } from "@shelter/client/response";
import { ToolError } from "./security.js";

const clientId = "shelter-codex";
const path = "/shelter/callback";
const tokenSchema = z.object({
  token_type: z.literal("Bearer"),
  access_token: z.string().regex(/^shelter_pat_v1_[A-Za-z0-9_-]{43}$/)
});
export type OpenAuthorization = (url: string) => Promise<void>;

export const openAuthorization: OpenAuthorization = async url => {
  const command = process.platform === "darwin" ? "/usr/bin/open"
    : process.platform === "linux" ? "/usr/bin/xdg-open" : undefined;
  if (!command) throw new ToolError("BROWSER_UNAVAILABLE", "Open Shelter from a supported macOS or Linux desktop.");
  try {
    await promisify(execFile)(command, [url], { timeout: 5000, windowsHide: true });
  } catch {
    throw new ToolError("BROWSER_UNAVAILABLE", "Could not open your browser. Check the desktop session and try again.");
  }
};

export async function beginAuthorization(
  serverUrl: string,
  save: (token: string) => Promise<void>,
  onComplete: (state: "connected" | "failed" | "expired") => void,
  open: OpenAuthorization
) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const abort = new AbortController();
  let callbackOrigin: string;
  let redirect: string;
  let processing = false;
  let finished = false;
  const server = createServer({ headersTimeout: 5000, requestTimeout: 5000 }, async (request, response) => {
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    response.setHeader("referrer-policy", "no-referrer");
    const reject = (status: number, message: string) => { response.writeHead(status).end(message); };
    if (request.method !== "GET" || request.headers.host !== new URL(callbackOrigin).host || !request.url?.startsWith(path + "?")) {
      return reject(404, "Unknown callback.");
    }
    const query = new URL(request.url, callbackOrigin).searchParams;
    const returnedState = query.get("state");
    const code = query.get("code");
    if (processing || finished || !code || !/^[A-Za-z0-9_-]{43}$/.test(code) ||
      !returnedState || !/^[A-Za-z0-9_-]{43}$/.test(returnedState) ||
      query.getAll("state").length !== 1 || query.getAll("code").length !== 1 ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(returnedState))) {
      return reject(400, "Invalid or expired callback. Return to Codex.");
    }
    processing = true;
    try {
      const token = await fetch(serverUrl + "/api/agents/oauth/token", {
        method: "POST", redirect: "error", signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
        body: new URLSearchParams({ client_id: clientId, grant_type: "authorization_code",
          redirect_uri: redirect, code, code_verifier: verifier })
      });
      if (!token.ok) { await token.body?.cancel(); throw new Error(); }
      const { access_token } = tokenSchema.parse(JSON.parse(await readResponse(token, 4096)));
      abort.signal.throwIfAborted();
      await save(access_token);
      response.end("Shelter is connected. You can return to Codex.\nShelter ist verbunden. Du kannst zu Codex zurückkehren.");
      finish("connected");
    } catch {
      reject(400, "Could not finish connecting. Return to Codex and try again.");
      finish("failed");
    }
  });
  const timer = setTimeout(() => finish("expired"), 600_000).unref();

  function finish(result: "connected" | "failed" | "expired") {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    abort.abort();
    server.close();
    onComplete(result);
  }

  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    server.unref();
    callbackOrigin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    redirect = callbackOrigin + path;
    const url = new URL(serverUrl + "/api/agents/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: clientId, response_type: "code", redirect_uri: redirect,
      state, code_challenge: challenge, code_challenge_method: "S256"
    }).toString();
    await open(url.href);
  } catch (error) {
    finish("failed");
    throw error;
  }
  return () => finish("expired");
}
