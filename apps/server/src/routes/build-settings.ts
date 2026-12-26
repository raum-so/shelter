import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest, conflict } from "../lib/errors.js";
import { verifyPassword } from "../lib/security.js";
import { requireSessionAuth, requireSessionMutationAuth, sessionAuthentication } from "../services/auth.js";
import { BUILD_MEMORY_OPTIONS, BUILD_MEMORY_SETTING, buildResourceState } from "../services/build-resources.js";

export function registerBuildSettingsRoutes(app: FastifyInstance, config: AppConfig, database: Database): void {
  app.get("/api/settings/builds", { preHandler: requireSessionAuth }, async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return buildResourceState(config, database);
  });
  app.put<{ Body: unknown }>("/api/settings/builds", {
    preHandler: requireSessionMutationAuth, config: { rateLimit: { max: 5, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    const input = z.object({
      memoryLimit: z.enum(BUILD_MEMORY_OPTIONS).nullable(), currentPassword: z.string().min(1).max(1024)
    }).strict().parse(request.body);
    if (!await verifyPassword(input.currentPassword, sessionAuthentication(request).user.password_hash)) {
      throw badRequest("The current password is incorrect.", "CURRENT_PASSWORD_INVALID");
    }
    database.sqlite.transaction(() => {
      const state = buildResourceState(config, database);
      if (input.memoryLimit && !state.availableOptions.includes(input.memoryLimit)) {
        throw badRequest("This build memory limit exceeds the operator budget.", "BUILD_MEMORY_EXCEEDS_BUDGET");
      }
      if (!state.workerOnline) throw conflict("The worker must be online.", "BUILD_WORKER_OFFLINE");
      if (state.busy) throw conflict("Wait for deployments and project deletions to finish.", "BUILD_PROJECTS_BUSY");
      if (input.memoryLimit) database.setSetting(BUILD_MEMORY_SETTING, input.memoryLimit);
      else database.deleteSetting(BUILD_MEMORY_SETTING);
    }).immediate();
    reply.header("cache-control", "no-store");
    return buildResourceState(config, database);
  });
}
