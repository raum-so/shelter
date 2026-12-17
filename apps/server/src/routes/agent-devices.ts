import { readFile } from "node:fs/promises";
import { requireSessionAuth } from "../services/auth.js";
import { createHmac, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest, conflict } from "../lib/errors.js";
import { API_TOKEN_PREFIX, hashApiToken, hashToken, randomToken } from "../lib/security.js";

// The public pairing code can only select a device. Exchanging a grant needs
// the independent 256-bit proof. Neither proof nor bearer is stored in SQLite.
function bearer(config: AppConfig, device: string) {
  return API_TOKEN_PREFIX + createHmac("sha256", config.APP_SECRET)
    .update("shelter:agent-device:v1\0").update(device).digest("base64url");
}

export function claimDevice(db: Database, code: string, tokenId: string) {
  const grant = db.sqlite.prepare(`SELECT bearer_hash, hint FROM agent_devices
    WHERE code_hash=? AND expires_at>? AND token_id IS NULL`)
    .get(hashToken(code), new Date().toISOString()) as { bearer_hash: string; hint: string } | undefined;
  if (!grant) throw badRequest("Pairing code expired or invalid.", "INVALID_DEVICE_CODE");
  return {
    hash: grant.bearer_hash, hint: grant.hint,
    bind: () => db.sqlite.prepare("UPDATE agent_devices SET token_id=? WHERE code_hash=?").run(tokenId, hashToken(code))
  };
}

export function registerDeviceRoutes(app: FastifyInstance, config: AppConfig, db: Database) {
  app.get("/api/settings/agents/plugin", { preHandler: requireSessionAuth }, async (_request, reply) => {
    const zip = await readFile(new URL("../../dist/shelter-codex.zip", import.meta.url)).catch(() => undefined);
    if (!zip) return reply.code(404).send({ code: "PLUGIN_UNAVAILABLE", error: "Build the Shelter distribution first." });
    return reply.type("application/zip").header("cache-control", "no-store")
      .header("content-disposition", 'attachment; filename="shelter-codex.zip"').send(zip);
  });

  app.post("/api/agents/devices", {
    bodyLimit: 256, config: { rateLimit: { max: 5, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    z.object({}).strict().parse(request.body);
    const device = randomToken();
    const code = randomBytes(5).toString("hex").toUpperCase();
    const token = bearer(config, device);
    db.sqlite.transaction(() => {
      db.sqlite.prepare("DELETE FROM agent_devices WHERE expires_at<=?").run(new Date().toISOString());
      const count = db.sqlite.prepare("SELECT COUNT(*) FROM agent_devices").pluck().get() as number;
      if (count >= 200) throw conflict("Too many pending pairing attempts.", "DEVICE_LIMIT");
      db.sqlite.prepare(`INSERT INTO agent_devices(device_hash,code_hash,bearer_hash,hint,expires_at)
        VALUES(?,?,?,?,?)`).run(hashToken(device), hashToken(code), hashApiToken(token), token.slice(-4),
          new Date(Date.now() + 600_000).toISOString());
    }).immediate();
    return { device, code, expiresIn: 600, interval: 3 };
  });

  app.post("/api/agents/devices/exchange", {
    bodyLimit: 256, config: { rateLimit: { max: 120, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { device } = z.object({ device: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict().parse(request.body);
    return db.sqlite.transaction(() => {
      const row = db.sqlite.prepare("SELECT token_id FROM agent_devices WHERE device_hash=? AND expires_at>?")
        .get(hashToken(device), new Date().toISOString()) as { token_id: string | null } | undefined;
      if (!row) throw badRequest("Pairing expired or invalid.", "DEVICE_EXPIRED");
      if (!row.token_id) return { pending: true };
      const token = bearer(config, device);
      if (db.getApiTokenByHash(hashApiToken(token))?.id !== row.token_id) {
        throw badRequest("Grant is no longer available.", "DEVICE_EXPIRED");
      }
      db.sqlite.prepare("DELETE FROM agent_devices WHERE device_hash=?").run(hashToken(device));
      return { pending: false, token };
    }).immediate();
  });
}
