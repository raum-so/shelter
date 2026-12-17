import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest } from "../lib/errors.js";
import { API_TOKEN_PREFIX, hashApiToken, hashToken, newId, randomToken } from "../lib/security.js";

const clientId = "shelter-codex";
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const redirectUri = z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/shelter\/callback$/)
  .refine(value => { try { return Boolean(new URL(value).port); } catch { return false; } });
const callbackFields = { client_id: z.literal(clientId), redirect_uri: redirectUri };
export const agentAuthorizationQuery = z.strictObject({
  ...callbackFields, response_type: z.literal("code"), state: opaque,
  code_challenge: opaque, code_challenge_method: z.literal("S256")
});
export const agentAuthorizationExchange = z.strictObject({
  ...callbackFields, grant_type: z.literal("authorization_code"), code: opaque,
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/)
});

type RequestRow = {
  id: string; redirect_uri: string; state: string; challenge: string;
  expires_at: string; token_id: string | null;
};

function mintBearer(config: AppConfig, code: string) {
  return API_TOKEN_PREFIX + createHmac("sha256", config.APP_SECRET).update("shelter-agent-oauth\0" + code).digest("base64url");
}

export function claimAgentAuthorization(config: AppConfig, db: Database, id: string, tokenId: string) {
  const grant = db.sqlite.prepare("SELECT * FROM agent_oauth_requests WHERE id=? AND token_id IS NULL AND expires_at>?")
    .get(id, new Date().toISOString()) as RequestRow | undefined;
  if (!grant) throw badRequest("Connection request expired or already used.", "INVALID_AGENT_AUTHORIZATION");
  const code = randomToken();
  const token = mintBearer(config, code);
  const callback = new URL(redirectUri.parse(grant.redirect_uri));
  callback.searchParams.set("code", code);
  callback.searchParams.set("state", grant.state);
  return {
    hash: hashApiToken(token), hint: token.slice(-4), callback: callback.href,
    bind: () => db.sqlite.prepare("UPDATE agent_oauth_requests SET token_id=?,code_hash=?,expires_at=? WHERE id=?")
      .run(tokenId, hashToken(code), new Date(Date.now() + 60_000).toISOString(), id)
  };
}

export function registerAgentOAuth(app: FastifyInstance, config: AppConfig, db: Database) {
  app.get("/api/agents/oauth/authorize", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, (request, reply) => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    const input = agentAuthorizationQuery.parse(request.query);
    const id = newId("oauth");
    db.sqlite.transaction(() => {
      db.sqlite.prepare("DELETE FROM agent_oauth_requests WHERE expires_at<=?").run(new Date().toISOString());
      const count = db.sqlite.prepare("SELECT COUNT(*) FROM agent_oauth_requests").pluck().get() as number;
      if (count >= 200) throw badRequest("Too many pending agent connections.", "AGENT_AUTHORIZATION_LIMIT");
      db.sqlite.prepare("INSERT INTO agent_oauth_requests (id,redirect_uri,state,challenge,expires_at) VALUES (?,?,?,?,?)")
        .run(id, input.redirect_uri, input.state, input.code_challenge, new Date(Date.now() + 600_000).toISOString());
    }).immediate();
    return reply.redirect("/settings/api?agent=oauth&request=" + id);
  });

  app.post("/api/agents/oauth/token", { bodyLimit: 1024, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, (request, reply) => {
    reply.header("cache-control", "no-store").header("pragma", "no-cache");
    const parsed = agentAuthorizationExchange.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    const data = parsed.data;
    const token = db.sqlite.transaction(() => {
      const row = db.sqlite.prepare("SELECT * FROM agent_oauth_requests WHERE code_hash=? AND expires_at>?")
        .get(hashToken(data.code), new Date().toISOString()) as RequestRow | undefined;
      const challenge = createHash("sha256").update(data.code_verifier).digest("base64url");
      if (!row?.token_id || row.redirect_uri !== data.redirect_uri ||
        !timingSafeEqual(Buffer.from(row.challenge), Buffer.from(challenge))) return undefined;
      const bearer = mintBearer(config, data.code);
      if (db.getApiTokenByHash(hashApiToken(bearer))?.id !== row.token_id) return undefined;
      db.sqlite.prepare("DELETE FROM agent_oauth_requests WHERE id=?").run(row.id);
      return bearer;
    }).immediate();
    if (!token) return reply.code(400).send({ error: "invalid_grant" });
    return { access_token: token, token_type: "Bearer" };
  });
}
