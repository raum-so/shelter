import type { FastifyInstance } from "fastify";
import type { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest, conflict, HttpError, notFound } from "../lib/errors.js";
import { publishLocalSource } from "../services/agent-upload.js";
import type { UploadService } from "../services/uploads.js";
import { agentOnly, assertActiveGrant, assertProjectGrant } from "../services/agent-access.js";
import { delegateWorkerJob } from "../services/agent-worker.js";
import {
  permissions,
  claimPlan,
  decisionSchema,
  planStatus,
  preparePlan,
  type AgentAction,
} from "../services/agent-plans.js";
import type { CloudflareService } from "../services/cloudflare.js";
import type { ExternalDomains } from "../services/external-domains.js";
import type { GitHubService } from "../services/github.js";
import type { ProjectDeletionService } from "../services/project-deletion.js";
import { reconcileRouting } from "../services/routing.js";
import { recordAgentEvent } from "../services/security-audit.js";
import { SupabaseConnections, SupabaseConnectionInput } from "../services/supabase-connections.js";
import { revisionOf } from "../services/supabase-delivery.js";
import { primaryDomainPlan } from "../services/domain-forwarding.js";
import { SupabaseWorkspace } from "../services/supabase-workspace.js";
import { SupabaseStore } from "../services/supabase-store.js";
import {
  applyDomainForwarding,
  addProjectDomain,
  createGitProject,
  deployCurrent,
  removeProjectDomain,
  replaceProductionEnvironment,
} from "./projects.js";
import { configurePreviews, replacePreviewEnvironment } from "./pull-request-previews.js";
import { createSchema, provisionSupabase } from "./supabase.js";

interface Dependencies {
  config: AppConfig;
  uploads: UploadService;
  database: Database;
  cloudflare: CloudflareService;
  github: GitHubService;
  externalDomains: ExternalDomains;
  projectDeletion: ProjectDeletionService;
}

function execute(
  services: Dependencies,
  tokenId: string,
  action: AgentAction,
  input: z.infer<typeof decisionSchema>,
  target: Record<string, unknown>,
  accept: (receipt: object) => void,
) {
  const { config, database: db, cloudflare, github, externalDomains, projectDeletion } = services;
  const store = new SupabaseStore(db);
  switch (action.kind) {
    case "model-create":
    case "model-update":
    case "model-start":
    case "model-stop":
    case "model-test":
    case "model-bind":
    case "model-unbind":
    case "model-delete":
      throw conflict("Missing operation receipt.", "MODEL_CHANGED");
    case "upload-create":
    case "upload-publish":
      return publishLocalSource(
        config,
        db,
        services.uploads,
        tokenId,
        action,
        input.files!,
        target.appState,
        accept,
      );
    case "deploy": {
      const row = deployCurrent(db, action.projectId, {});
      return { deploymentId: row.id, status: row.status };
    }
    case "create": {
      return db.sqlite
        .transaction(() => {
          const { project, deployment } = createGitProject(config, db, action);
          db.sqlite
            .prepare("INSERT INTO agent_projects(token_id,project_id) VALUES(?,?)")
            .run(tokenId, project.id);
          return { projectId: project.id, deploymentId: deployment.id, status: deployment.status };
        })
        .immediate();
    }
    case "cancel": {
      const result = db.requestDeploymentCancellation(action.deploymentId);
      if (result.kind === "not_found") throw notFound("Unknown deployment.");
      if (result.kind === "activating") throw conflict("Switching traffic.", "DEPLOYMENT_ACTIVATING");
      if (result.kind === "terminal") throw conflict("Deployment already finished.", "DEPLOYMENT_TERMINAL");
      return {
        deploymentId: result.deployment.id,
        status: result.deployment.status,
        cancellationRequested: true,
      };
    }
    case "rollback": {
      const result = db.queueRollbackDeployment(action.deploymentId, action.projectId);
      if (result.kind === "invalid_target") throw badRequest("Invalid rollback.", "INVALID_ROLLBACK");
      if (result.kind === "deployment_active") throw conflict("Deployment active.", "DEPLOYMENT_ACTIVE");
      if (result.kind === "project_unavailable")
        throw conflict("Project unavailable.", "PROJECT_UNAVAILABLE");
      return { deploymentId: result.deployment.id, status: result.deployment.status };
    }
    case "delete":
      return projectDeletion.request(action.projectId, input.confirmation!, {
        authorize: () => {
          assertActiveGrant(db, tokenId, ["agent:read", "agent:delete"]);
          assertProjectGrant(db, tokenId, action.projectId);
        },
        accepted: accept,
      });
    case "environment": {
      // Upsert one key without allowing a stale agent snapshot to remove other keys.
      return db.sqlite
        .transaction(() => {
          const preview = action.target === "preview";
          const rows = preview
            ? db.listPreviewEnvironment(action.projectId)
            : db.listEnvironment(action.projectId);
          const variables = [
            ...rows.filter((row) => row.key !== action.key).map(({ key }) => ({ key })),
            { key: action.key, value: input.value },
          ];
          const replace = preview ? replacePreviewEnvironment : replaceProductionEnvironment;
          replace(config, db, action.projectId, { variables });
          return { target: action.target, key: action.key, redeployRequired: true };
        })
        .immediate();
    }
    case "preview-settings": {
      const { enabled, domainId, ttlHours } = action;
      return configurePreviews(config, db, cloudflare, github, action.projectId, {
        enabled,
        domainId,
        ttlHours,
      });
    }
    case "preview-close": {
      const row = db.requestPullRequestPreviewClose(action.projectId, action.previewId);
      if (!row) throw notFound("Preview unavailable.");
      reconcileRouting(config, db);
      return { previewId: row.id, status: row.status };
    }
    case "domain-add": {
      const { hostname, connection, zoneId } = action;
      return addProjectDomain(config, db, cloudflare, externalDomains, action.projectId, {
        hostname,
        connection,
        zoneId,
      }).then((row) => {
        if (!row) throw conflict("Domain changed.", "DOMAIN_STATE_CONFLICT");
        return { domainId: row.id, hostname: row.hostname, status: row.status };
      });
    }
    case "domain-remove":
      return removeProjectDomain(config, db, cloudflare, externalDomains, action.projectId, action.domainId);
    case "domain-verify": {
      const domain = db.getDomain(action.domainId);
      if (domain?.project_id !== action.projectId || domain.connection !== "external")
        throw notFound("External domain unavailable.");
      return externalDomains
        .verify(domain.id)
        .then((row) => ({ domainId: row.id, status: row.status, phase: row.external?.phase }));
    }
    case "domain-primary": {
      return db.sqlite
        .transaction(() => {
          const plan = primaryDomainPlan(db, action.projectId, action.domainId, action.redirectPrevious);
          // Bind the new rules to the complete set the user actually reviewed.
          const current = Buffer.from(revisionOf(plan.expected), "hex").toString("base64url");
          if (current !== target.mappingState) throw conflict("Forwarding rules changed", "FORWARDING_STALE");
          applyDomainForwarding(config, db, action.projectId, { expected: plan.expected, next: plan.next });
          const row = db.getDomain(action.domainId);
          if (
            !row?.is_primary ||
            plan.next.redirectDomainIds.some((id) => db.getDomain(id)?.redirect_to_domain_id !== row.id)
          )
            throw conflict("Routing verification failed", "FORWARDING_STALE");
          return { domainId: row.id, hostname: row.hostname, status: row.status, ok: true };
        })
        .immediate();
    }
    case "supabase-create":
    case "supabase-create-publish":
    case "supabase-connect":
    case "supabase-publish": {
      const links = new SupabaseConnections(config, db);
      const { projectId, siteUrl, urlVariable, keyVariable, replace } = action;
      const publish = action.kind === "supabase-publish" || action.kind === "supabase-create-publish";
      const revision = Buffer.from(String(target.connectionState), "base64url").toString("hex");
      const connection = SupabaseConnectionInput.parse({
        projectId,
        siteUrl,
        urlVariable,
        keyVariable,
        publish,
        replace,
        revision,
      });
      if ("apiHostname" in action) {
        const { name, apiHostname, studioHostname } = action;
        const settings = createSchema.parse({ name, apiHostname, studioHostname, siteUrl, connection });
        const receipt = (instanceId: string, job: { id: string; status: string }) => ({
          projectId,
          instanceId,
          jobId: job.id,
          operationId: links.get(projectId)?.delivery?.id,
          status: job.status,
        });
        return provisionSupabase(
          config,
          db,
          cloudflare,
          store,
          links,
          settings,
          tokenId,
          true,
          (instance, job) => accept(receipt(instance.id, job)),
        ).then(({ instance, job }) => receipt(instance.id, job));
      }
      const link = links.connect(action.instanceId, connection, tokenId);
      return {
        instanceId: action.instanceId,
        projectId,
        status: link.status,
        operationId: link.delivery?.id,
        deploymentId: link.delivery?.deploymentId ?? undefined,
        environmentKeys: [link.urlVariable, link.keyVariable],
        redeployRequired: !publish && link.status !== "ready",
      };
    }
    case "supabase-disconnect":
      return new SupabaseConnections(config, db).disconnect(action.instanceId, action.projectId);
    case "supabase-redirect":
    case "supabase-check": {
      const links = new SupabaseConnections(config, db);
      const job =
        action.kind === "supabase-redirect"
          ? store.enqueue(action.instanceId, "start")
          : links.queueCheck(action.instanceId, action.projectId, tokenId);
      return { jobId: job.id, status: job.status };
    }
    case "supabase-copy": {
      if (typeof target.storageRevision !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(target.storageRevision))
        throw conflict("Storage changed.", "PLAN_CHANGED");
      const job = new SupabaseWorkspace(config, db).enqueue(action.instanceId, "backup-upload", {
        backupId: action.backupId, tokenId,
        storageRevision: Buffer.from(target.storageRevision, "base64url").toString("hex"),
      });
      return { jobId: job.id, status: job.status };
    }
    case "supabase-verify": {
      const job = new SupabaseWorkspace(config, db).enqueue(action.instanceId, "backup-verify", {
        backupId: action.backupId,
        tokenId,
      });
      return { jobId: job.id, status: job.status };
    }
    case "supabase-backup":
    case "supabase-restore":
    case "supabase-start":
    case "supabase-stop": {
      const jobs = {
        "supabase-backup": "backup",
        "supabase-restore": "restore",
        "supabase-start": "start",
        "supabase-stop": "stop",
      } as const;
      const job = store.enqueue(
        action.instanceId,
        jobs[action.kind],
        "backupId" in action ? action.backupId : undefined,
      );
      return { jobId: job.id, status: job.status };
    }
  }
}

export function registerAgentActions(app: FastifyInstance, services: Dependencies) {
  const { database: db } = services;
  const options = { config: { rateLimit: { max: 15, timeWindow: "1 minute" } } };
  app.post("/api/agents/plans", { ...options, bodyLimit: 8192 }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    return preparePlan(db, agentOnly(request), request.body, services.config);
  });

  app.get<{ Params: { id: string } }>("/api/agents/plans/:id", async (request, reply) => {
    reply.header("cache-control", "no-store");
    return planStatus(db, agentOnly(request), request.params.id, services.config);
  });

  app.post<{ Params: { id: string } }>(
    "/api/agents/plans/:id/execute",
    { ...options, bodyLimit: 3 * 1024 * 1024 },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      const auth = agentOnly(request);
      const { id } = request.params;
      const input = decisionSchema.parse(request.body);
      const { action, target, accepted } = claimPlan(db, auth, id, input, services.config);
      const resource =
        "projectId" in action ? action.projectId : "instanceId" in action ? action.instanceId : id;
      if (!input.approved) {
        recordAgentEvent(db, request, `declined ${action.kind}`, resource, 200);
        return { id, state: "rejected" };
      }
      if (accepted) {
        recordAgentEvent(db, request, action.kind, accepted.modelId, 200);
        return {
          id,
          state: "accepted",
          result: accepted,
          statusPath: `/api/agents/plans/${id}`,
          retry: "check_status_before_retry",
        };
      }
      // A disconnected client may have missed a successful provider operation.
      // Keep an outcome by plan ID and never retry or unlock an uncertain write.
      try {
        const accept = (receipt: object) => {
          const result = receipt as Record<string, unknown>;
          const projectId =
            "projectId" in action
              ? action.projectId
              : typeof result.projectId === "string"
                ? result.projectId
                : null;
          const instanceId =
            "instanceId" in action
              ? action.instanceId
              : typeof result.instanceId === "string"
                ? result.instanceId
                : null;
          if (action.kind === "delete") {
            const linked = db.sqlite
              .prepare(
                `INSERT INTO agent_deletions(plan_id,token_id,project_id,status,created_at,updated_at)
            SELECT ?,?,project_id,status,requested_at,updated_at FROM project_deletions WHERE project_id=? AND status='queued'`,
              )
              .run(id, auth.apiTokenId, action.projectId);
            if (!linked.changes) throw conflict("Deletion is unavailable.", "PROJECT_DELETION_ACTIVE");
          }
          if (
            typeof result.deploymentId === "string" &&
            ["upload-create", "upload-publish", "deploy", "create", "rollback"].includes(action.kind)
          )
            delegateWorkerJob(db, result.deploymentId, auth.apiTokenId, permissions[action.kind], {
              projectId,
            });
          if (
            typeof result.jobId === "string" &&
            [
              "supabase-create",
              "supabase-create-publish",
              "supabase-backup",
              "supabase-copy",
              "supabase-restore",
              "supabase-start",
              "supabase-stop",
              "supabase-redirect",
            ].includes(action.kind)
          )
            delegateWorkerJob(db, result.jobId, auth.apiTokenId,
              action.kind === "supabase-backup" && target.storageRevision
                ? [...permissions[action.kind], "agent:backup-copy"] : permissions[action.kind], {
              projectId,
              instanceId,
              redirect: action.kind === "supabase-redirect" ? action.siteUrl : null,
            });
          const saved = db.sqlite
            .prepare(
              "UPDATE agent_requests SET state='accepted',result_json=? WHERE id=? AND state='executing'",
            )
            .run(JSON.stringify(receipt), id);
          if (!saved.changes) throw conflict("Action no longer available.", "PLAN_UNAVAILABLE");
        };
        // SQLite mutations commit the outcome alongside the queued job. Async
        // source uploads and provisioning use their own final transaction.
        const { pending } = db.sqlite
          .transaction(() => {
            const pending = execute(services, auth.apiTokenId, action, input, target, accept);
            if (!(pending instanceof Promise)) accept(pending);
            return { pending };
          })
          .immediate();
        const result = await pending;
        if (
          pending instanceof Promise &&
          ![
            "delete",
            "upload-create",
            "upload-publish",
            "supabase-create",
            "supabase-create-publish",
          ].includes(action.kind)
        )
          accept(result);
        const auditId =
          "projectId" in result && typeof result.projectId === "string" ? result.projectId : resource;
        recordAgentEvent(db, request, action.kind, auditId, 200);
        return {
          id,
          state: "accepted",
          result,
          statusPath: `/api/agents/plans/${id}`,
          retry: "check_status_before_retry",
        };
      } catch (error) {
        const status = error instanceof HttpError ? error.statusCode : 500;
        const code = error instanceof HttpError ? error.code : "ACTION_FAILED";
        db.sqlite
          .prepare("UPDATE agent_requests SET state='failed',result_json=? WHERE id=? AND state='executing'")
          .run(JSON.stringify({ code }), id);
        recordAgentEvent(db, request, action.kind, resource, status);
        throw new HttpError(
          status,
          code,
          "Shelter could not finish this action. Check the target before retrying.",
        );
      }
    },
  );
}
