import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { claimAgentAuthorization } from "./agent-oauth.js";
import type { Database } from "../lib/database.js";
import { agentScopes } from "../types/models.js";
import { agentResources, isAgent } from "../services/agent-access.js";
import { claimDevice } from "./agent-devices.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { hashApiToken, issueApiToken, newId, verifyPassword } from "../lib/security.js";
import {
  requireScopedAuth,
  requireSessionAuth,
  requireSessionMutationAuth,
  sessionAuthentication
} from "../services/auth.js";
import type { ApiTokenMetadataRow, ApiTokenRow, ApiTokenScope } from "../types/models.js";

const CreateApiTokenSchema = z.object({
  name: z.string().trim().min(2).max(80),
  access: z.enum(["read", "write", "domains", "agent"]).default("write"),
  projectIds: z.array(z.string().regex(/^prj_[a-f0-9]{32}$/)).max(50).optional(),
  modelIds: z.array(z.string().regex(/^mdl_[a-f0-9]{32}$/)).max(50).optional(),
  instanceIds: z.array(z.string().regex(/^sb_[a-f0-9]{32}$/)).max(50).optional(),
  allProjects: z.boolean().optional(),
  allInstances: z.boolean().optional(),
  permissions: z.array(z.enum(agentScopes)).max(agentScopes.length).optional(),
  oauthRequest: z.string().regex(/^oauth_[a-f0-9]{32}$/).optional(),
  deviceCode: z.string().trim().toUpperCase().regex(/^[A-F0-9]{10}$/).optional(),
  projectId: z.string().min(1).max(128).optional(),
  expiresInDays: z.number().int().min(1).max(365).default(90),
  currentPassword: z.string().min(1).max(1024)
}).strict();

const ApiTokenParamsSchema = z.object({
  id: z.string().regex(/^tok_[a-f0-9]{32}$/)
}).strict();

function scopesForAccess(access: "read" | "write" | "domains"): ApiTokenScope[] {
  if (access === "domains") return ["domains:write"];
  return access === "write"
    ? ["projects:read", "projects:write", "deployments:write", "uploads:write", "domains:write", "environment:write"]
    : ["projects:read"];
}

function parsedScopes(row: ApiTokenRow | ApiTokenMetadataRow): ApiTokenScope[] {
  return JSON.parse(row.scopes_json) as ApiTokenScope[];
}

function presentApiToken(database: Database, row: ApiTokenRow | ApiTokenMetadataRow) {
  return {
    id: row.id,
    name: row.name,
    projectId: row.project_id ?? null,
    displayHint: `shelter_pat_v1_••••${row.token_hint}`,
    scopes: parsedScopes(row),
    ...(parsedScopes(row).includes("agent:read") ? agentResources(database, row.id) : {}),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at
  };
}

function preventCaching(reply: FastifyReply): void {
  reply.header("cache-control", "no-store");
  reply.header("pragma", "no-cache");
}

export function registerApiTokenRoutes(app: FastifyInstance, database: Database, config: AppConfig): void {
  app.get("/api/settings/api-tokens", { preHandler: requireSessionAuth }, async (request, reply) => {
    const authentication = sessionAuthentication(request);
    preventCaching(reply);
    return { apiTokens: database.listApiTokens(authentication.user.id).map(row => presentApiToken(database, row)) };
  });

  app.post<{ Body: unknown }>("/api/settings/api-tokens", {
    preHandler: requireSessionMutationAuth,
    config: { rateLimit: { max: 5, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    const authentication = sessionAuthentication(request);
    const input = CreateApiTokenSchema.parse(request.body);
    if (!await verifyPassword(input.currentPassword, authentication.user.password_hash)) {
      throw badRequest("Das aktuelle Passwort ist nicht korrekt", "CURRENT_PASSWORD_INVALID");
    }
    if (input.access === "domains" && (!input.projectId || !database.getMutableProject(input.projectId))) {
      throw badRequest("Choose an existing project for this domain token", "PROJECT_REQUIRED");
    }
    if (input.access !== "domains" && input.projectId) throw badRequest("Project restriction requires domain access", "VALIDATION");
    const isAgentToken = input.access === "agent";
    if (!isAgentToken && (input.permissions || input.projectIds || input.instanceIds || input.modelIds || input.deviceCode || input.oauthRequest || input.allProjects !== undefined || input.allInstances !== undefined)) {
      throw badRequest("Select agent access for agent permissions.", "VALIDATION");
    }
    if (input.deviceCode && input.oauthRequest) throw badRequest("Choose a single authorization method.", "VALIDATION");
    const projects = new Set(input.projectIds);
    const instances = new Set(input.instanceIds);
    const models = new Set(input.modelIds);
    const scopes: ApiTokenScope[] = input.access === "agent"
      ? [...new Set<ApiTokenScope>(["agent:read", ...(input.permissions ?? [])])]
      : scopesForAccess(input.access);
    if ((input.allProjects && projects.size) || (input.allInstances && instances.size)) {
      throw badRequest("Choose either all resources or a list of IDs for each resource type.", "VALIDATION");
    }
    if (isAgentToken && !input.allProjects && !input.allInstances && !projects.size && !instances.size && !scopes.includes("agent:model-provision") && !models.size && !scopes.includes("agent:create") && !scopes.includes("agent:host")) {
      throw badRequest("Choose a project or instance.", "PROJECT_REQUIRED");
    }
    if (scopes.includes("agent:create") && !scopes.includes("agent:deploy")) {
      throw badRequest("Project creation includes the first deployment.", "VALIDATION");
    }
    if ((models.size || scopes.some(s=>s.startsWith("agent:model-"))) && !scopes.includes("agent:model-read"))
      throw badRequest("Choose model read access first.", "VALIDATION");
    if (scopes.includes("agent:model-bind") && !scopes.includes("agent:deploy"))
      throw badRequest("Connecting a model updates the app.", "VALIDATION");
    if ((scopes.includes("agent:restore") || scopes.includes("agent:backup-copy")) && !scopes.includes("agent:supabase")) {
      throw badRequest("Database backup operations require database access.", "VALIDATION");
    }
    const result = database.sqlite.transaction(() => {
      if (!database.getSession(authentication.sessionTokenHash)
        || database.findUserById(authentication.user.id)?.password_hash !== authentication.user.password_hash) {
        throw conflict("Sign in again.", "AUTH_STATE_CHANGED");
      }
      if ([...models].some(id=>!database.sqlite.prepare("SELECT 1 FROM inference_models WHERE id=?").get(id))
        || [...projects].some(id => !database.getMutableProject(id))
        || [...instances].some(id => !database.sqlite.prepare("SELECT 1 FROM supabase_instances WHERE id=?").get(id))) {
        throw badRequest("Choose available resources.", "PROJECT_REQUIRED");
      }
      const tokenId = newId("tok");
      const device = input.deviceCode ? claimDevice(database, input.deviceCode, tokenId) : undefined;
      const oauth = input.oauthRequest ? claimAgentAuthorization(config, database, input.oauthRequest, tokenId) : undefined;
      const issued = issueApiToken();
      const now = new Date();
      const row: ApiTokenRow = {
        id: tokenId,
        user_id: authentication.user.id,
        project_id: input.access === "domains" ? input.projectId! : null,
        name: input.name,
        token_hash: oauth?.hash ?? device?.hash ?? hashApiToken(issued.token),
        token_hint: oauth?.hint ?? device?.hint ?? issued.hint,
        scopes_json: JSON.stringify(scopes),
        expires_at: new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60_000).toISOString(),
        last_used_at: null,
        revoked_at: null,
        created_at: now.toISOString(),
        updated_at: now.toISOString()
      };
      database.createApiToken(row);
      if (input.allProjects || input.allInstances) {
        database.sqlite.prepare("INSERT INTO agent_resource_policies(token_id,all_projects,all_instances) VALUES(?,?,?)")
          .run(row.id, Number(Boolean(input.allProjects)), Number(Boolean(input.allInstances)));
      }
      for (const id of projects) database.sqlite.prepare("INSERT INTO agent_projects VALUES(?,?)").run(row.id, id);
      for (const id of models) database.sqlite.prepare("INSERT INTO agent_models VALUES(?,?)").run(row.id,id);
      for (const id of instances) database.sqlite.prepare("INSERT INTO agent_instances VALUES(?,?)").run(row.id, id);
      device?.bind();
      oauth?.bind();
      return { apiToken: presentApiToken(database, row), ...(oauth ? { oauthCallback: oauth.callback } : device ? {} : { secret: issued.token }) };
    }).immediate();
    preventCaching(reply);
    return reply.code(201).send(result);
  });

  app.delete<{ Params: unknown }>("/api/settings/api-tokens/:id", {
    preHandler: requireSessionMutationAuth
  }, async (request, reply) => {
    const authentication = sessionAuthentication(request);
    const { id } = ApiTokenParamsSchema.parse(request.params);
    if (!database.revokeApiToken(id, authentication.user.id)) {
      throw notFound("API-Token nicht gefunden", "API_TOKEN_NOT_FOUND");
    }
    preventCaching(reply);
    return reply.code(204).send();
  });

  app.get("/api/api-tokens/current", { preHandler: async (request, reply) => {
    if (!isAgent(request)) await requireScopedAuth("projects:read")(request, reply);
  } }, async (request, reply) => {
    preventCaching(reply);
    if (request.auth?.kind === "apiToken") {
      return {
        authentication: {
          type: "api_token",
          token: {
            id: request.auth.apiTokenId,
            name: request.auth.apiTokenName,
            scopes: request.auth.scopes,
            ...(isAgent(request) ? {
              ...agentResources(database, request.auth.apiTokenId),
              features: ["diagnostics", "analytics", "supabase-workflows", "supabase-copy", "primary-domain", "local-publish", "models"]
            } : {})
          }
        },
        user: { id: request.auth.user.id, email: request.auth.user.email }
      };
    }
    return {
      authentication: { type: "session" },
      user: request.auth ? { id: request.auth.user.id, email: request.auth.user.email } : null
    };
  });
}
