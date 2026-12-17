import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest, conflict, HttpError, notFound } from "../lib/errors.js";
import { agentOnly } from "../services/agent-access.js";
import { claimPlan, decisionSchema, planStatus, preparePlan, type AgentAction } from "../services/agent-plans.js";
import type { CloudflareService } from "../services/cloudflare.js";
import type { ExternalDomains } from "../services/external-domains.js";
import type { GitHubService } from "../services/github.js";
import type { ProjectDeletionService } from "../services/project-deletion.js";
import { reconcileRouting } from "../services/routing.js";
import { recordAgentEvent } from "../services/security-audit.js";
import { SupabaseConnections, SupabaseConnectionInput } from "../services/supabase-connections.js";
import { SupabaseStore } from "../services/supabase-store.js";
import { addProjectDomain, createGitProject, deployCurrent, removeProjectDomain, replaceProductionEnvironment } from "./projects.js";
import { configurePreviews, replacePreviewEnvironment } from "./pull-request-previews.js";
import { createSchema, provisionSupabase } from "./supabase.js";

interface Dependencies {
  config: AppConfig;
  database: Database;
  cloudflare: CloudflareService;
  github: GitHubService;
  externalDomains: ExternalDomains;
  projectDeletion: ProjectDeletionService;
}

async function execute(
  services: Dependencies, tokenId: string, action: AgentAction, input: z.infer<typeof decisionSchema>
) {
  const { config, database: db, cloudflare, github, externalDomains, projectDeletion } = services;
  const store = new SupabaseStore(db);
  switch (action.kind) {
    case "deploy": {
      const row = deployCurrent(db, action.projectId, {});
      return { deploymentId: row.id, status: row.status };
    }
    case "create": {
      return db.sqlite.transaction(() => {
        const { project, deployment } = createGitProject(config, db, action);
        db.sqlite.prepare("INSERT INTO agent_projects(token_id,project_id) VALUES(?,?)").run(tokenId, project.id);
        return { projectId: project.id, deploymentId: deployment.id, status: deployment.status };
      }).immediate();
    }
    case "cancel": {
      const result = db.requestDeploymentCancellation(action.deploymentId);
      if (result.kind === "not_found") throw notFound("Unknown deployment.");
      if (result.kind === "activating") throw conflict("Switching traffic.", "DEPLOYMENT_ACTIVATING");
      if (result.kind === "terminal") throw conflict("Deployment already finished.", "DEPLOYMENT_TERMINAL");
      return { deploymentId: result.deployment.id, status: result.deployment.status, cancellationRequested: true };
    }
    case "rollback": {
      const result = db.queueRollbackDeployment(action.deploymentId, action.projectId);
      if (result.kind === "invalid_target") throw badRequest("Invalid rollback.", "INVALID_ROLLBACK");
      if (result.kind === "deployment_active") throw conflict("Deployment active.", "DEPLOYMENT_ACTIVE");
      if (result.kind === "project_unavailable") throw conflict("Project unavailable.", "PROJECT_UNAVAILABLE");
      return { deploymentId: result.deployment.id, status: result.deployment.status };
    }
    case "delete":
      return projectDeletion.request(action.projectId, input.confirmation!);
    case "environment": {
      // Upsert one key without allowing a stale agent snapshot to remove other keys.
      return db.sqlite.transaction(() => {
        const preview = action.target === "preview";
        const rows = preview ? db.listPreviewEnvironment(action.projectId) : db.listEnvironment(action.projectId);
        const variables = [...rows.filter(row => row.key !== action.key).map(({ key }) => ({ key })),
          { key: action.key, value: input.value }];
        const replace = preview ? replacePreviewEnvironment : replaceProductionEnvironment;
        replace(config, db, action.projectId, { variables });
        return { target: action.target, key: action.key, redeployRequired: true };
      }).immediate();
    }
    case "preview-settings": {
      const { enabled, domainId, ttlHours } = action;
      return configurePreviews(config, db, cloudflare, github, action.projectId, { enabled, domainId, ttlHours });
    }
    case "preview-close": {
      const row = db.requestPullRequestPreviewClose(action.projectId, action.previewId);
      if (!row) throw notFound("Preview unavailable.");
      reconcileRouting(config, db);
      return { previewId: row.id, status: row.status };
    }
    case "domain-add": {
      const { hostname, connection, zoneId } = action;
      const row = await addProjectDomain(config, db, cloudflare, externalDomains, action.projectId, { hostname, connection, zoneId });
      if (!row) throw conflict("Domain changed.", "DOMAIN_STATE_CONFLICT");
      return { domainId: row.id, hostname: row.hostname, status: row.status };
    }
    case "domain-remove":
      return removeProjectDomain(config, db, cloudflare, externalDomains, action.projectId, action.domainId);
    case "domain-verify": {
      const domain = db.getDomain(action.domainId);
      if (domain?.project_id !== action.projectId || domain.connection !== "external") throw notFound("External domain unavailable.");
      const row = await externalDomains.verify(domain.id);
      return { domainId: row.id, status: row.status, phase: row.external?.phase };
    }
    case "supabase-create": {
      const { projectId, name, apiHostname, studioHostname, siteUrl, urlVariable, keyVariable } = action;
      const settings = createSchema.parse({
        name, apiHostname, studioHostname, siteUrl, connection: { projectId, urlVariable, keyVariable }
      });
      const { job, instance } = await provisionSupabase(config, db, cloudflare, store, new SupabaseConnections(config, db), settings);
      db.sqlite.prepare("INSERT INTO agent_instances(token_id,instance_id) VALUES(?,?)").run(tokenId, instance.id);
      return { instanceId: instance.id, jobId: job.id, status: job.status };
    }
    case "supabase-connect": {
      const { instanceId, projectId, siteUrl, urlVariable, keyVariable } = action;
      const connection = new SupabaseConnections(config, db).connect(instanceId,
        SupabaseConnectionInput.parse({ projectId, siteUrl, urlVariable, keyVariable }));
      return { status: connection.status, environmentKeys: [connection.urlVariable, connection.keyVariable],
        redeployRequired: connection.status !== "ready" };
    }
    case "supabase-backup":
    case "supabase-restore":
    case "supabase-start":
    case "supabase-stop": {
      const jobs = { "supabase-backup": "backup", "supabase-restore": "restore", "supabase-start": "start", "supabase-stop": "stop" } as const;
      const job = store.enqueue(action.instanceId, jobs[action.kind], "backupId" in action ? action.backupId : undefined);
      return { jobId: job.id, status: job.status };
    }
  }
}

export function registerAgentActions(app: FastifyInstance, services: Dependencies) {
  const { database: db } = services;
  const options = { config: { rateLimit: { max: 15, timeWindow: "1 minute" } } };
  app.post("/api/agents/plans", { ...options, bodyLimit: 8192 }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    return preparePlan(db, agentOnly(request), request.body);
  });

  app.get<{ Params: { id: string } }>("/api/agents/plans/:id", async (request, reply) => {
    reply.header("cache-control", "no-store");
    return planStatus(db, agentOnly(request), request.params.id);
  });

  app.post<{ Params: { id: string } }>("/api/agents/plans/:id/execute", { ...options, bodyLimit: 400_000 }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const auth = agentOnly(request);
    const { id } = request.params;
    const input = decisionSchema.parse(request.body);
    const action = claimPlan(db, auth, id, input);
    const resource = "projectId" in action ? action.projectId : "instanceId" in action ? action.instanceId : id;
    if (!input.approved) {
      recordAgentEvent(db, request, `declined ${action.kind}`, resource, 200);
      return { id, state: "rejected" };
    }
    // A disconnected client may have missed a successful provider operation.
    // Keep an outcome by plan ID and never retry or unlock an uncertain write.
    try {
      const result = await execute(services, auth.apiTokenId, action, input);
      db.sqlite.prepare("UPDATE agent_requests SET state='accepted',result_json=? WHERE id=?").run(JSON.stringify(result), id);
      recordAgentEvent(db, request, action.kind, "projectId" in result ? result.projectId : resource, 200);
      return { id, state: "accepted", result };
    } catch (error) {
      const status = error instanceof HttpError ? error.statusCode : 500;
      const code = error instanceof HttpError ? error.code : "ACTION_FAILED";
      db.sqlite.prepare("UPDATE agent_requests SET state='failed',result_json=? WHERE id=?").run(JSON.stringify({ code }), id);
      recordAgentEvent(db, request, action.kind, resource, status);
      throw new HttpError(status, code, "Shelter could not finish this action. Check the target before retrying.");
    }
  });
}
