import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { analyticsConfigSchema, analyticsEligible } from "../services/analytics-rules.js";
import { AnalyticsStore } from "../services/analytics-store.js";
import { requireSessionAuth, requireSessionMutationAuth } from "../services/auth.js";
import { reconcileRouting } from "../services/routing.js";

const querySchema = z.strictObject({
  domainId: z.string().min(1).max(128),
  range: z.enum(["24h", "7d", "30d"]).default("7d")
});
const version = z.strictObject({ generation: z.string().max(64) });
const updateSchema = version.extend({ config: analyticsConfigSchema });
type DomainParams = { projectId: string; domainId: string };

export function registerAnalyticsRoutes(app: FastifyInstance, config: AppConfig, db: Database): void {
  const store = new AnalyticsStore(db);
  function checkedDomain({ projectId, domainId }: DomainParams) {
    const domain = db.getDomain(domainId);
    if (!domain || domain.project_id !== projectId || !db.getMutableProject(projectId)) {
      throw notFound("Domain nicht gefunden");
    }
    return domain;
  }

  app.get<{ Params: { projectId: string } }>("/api/projects/:projectId/analytics", {
    preHandler: requireSessionAuth,
    config: { rateLimit: { max: 90, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { domainId, range } = querySchema.parse(request.query);
    return db.sqlite.transaction(() => {
      checkedDomain({ projectId: request.params.projectId, domainId });
      const { generation, ...settings } = store.settings(domainId);
      const now = Date.now();
      return { config: settings, generation, now, report: generation ? store.report(domainId, range, now) : null };
    })();
  });

  // Serialize eligibility, stale-dialog checks and the routing file replacement
  // with writes to the settings. A failed file write rolls back the database.
  const mutate = db.sqlite.transaction((params: DomainParams, generation: string, next?: z.infer<typeof analyticsConfigSchema>) => {
    const domain = checkedDomain(params);
    if (generation !== store.settings(domain.id).generation) {
      throw conflict("Einstellungen wurden zwischenzeitlich geändert", "ANALYTICS_STALE");
    }
    if (next) {
      if (next.enabled && !analyticsEligible(db, domain)) {
        throw conflict("Die Domain ist nicht öffentlich verfügbar", "ANALYTICS_UNAVAILABLE");
      }
      store.configure(domain.id, next);
    } else {
      store.reset(domain.id);
    }
    reconcileRouting(config, db);
    return { ok: true };
  });
  const options = {
    preHandler: requireSessionMutationAuth,
    bodyLimit: 16_384,
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
  };
  const path = "/api/projects/:projectId/domains/:domainId/analytics";
  app.put<{ Params: DomainParams }>(path, options, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const result = updateSchema.safeParse(request.body);
    if (!result.success) throw badRequest("Ungültige Einstellungen für die Webanalyse", "ANALYTICS_INVALID");
    return mutate.immediate(request.params, result.data.generation, result.data.config);
  });
  app.delete<{ Params: DomainParams }>(path + "/data", options, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const { generation } = version.parse(request.body);
    return mutate.immediate(request.params, generation);
  });
}
