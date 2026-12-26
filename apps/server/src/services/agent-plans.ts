import { z } from "zod";
import type { Database } from "../lib/database.js";
import { badRequest, conflict, HttpError, notFound } from "../lib/errors.js";
import { newId, normalizeHostname, validEnvironmentKey } from "../lib/security.js";
import { GitProjectSchema } from "../routes/projects.js";
import type { ApiTokenAuthentication } from "../types/fastify.js";
import type { AgentScope } from "../types/models.js";
import { modelActions, modelPermissions, ModelStore, type ModelAction } from "./inference-store.js";
import { modelSummary } from "./inference-catalog.js";
import { SupabaseBackupPolicy } from "./supabase-backup-policy.js";
import { SupabaseWorkspace } from "./supabase-workspace.js";
import { assertModelGrant, assertInstanceGrant, assertProjectGrant } from "./agent-access.js";
import type { AppConfig } from "../config.js";
import { deploymentProgress } from "./worker-progress.js";
import {
  databaseProgress,
  deletionProgress,
  modelProgress,
  deliveryProgress,
  previewProgress,
} from "./agent-progress.js";
import { rollbackReview } from "./rollback-review.js";
import { primaryDomainPlan } from "./domain-forwarding.js";
import { appRevision, revisionOf } from "./supabase-delivery.js";
import { SupabaseConnections, SupabaseConnectionInput, SupabaseSiteUrl } from "./supabase-connections.js";
import { SupabaseStore } from "./supabase-store.js";

const projectId = z.string().regex(/^prj_[a-f0-9]{32}$/);
const deploymentId = z.string().regex(/^dep_[a-f0-9]{32}$/);
const domainId = z.string().regex(/^dom_[a-f0-9]{32}$/);
const instanceId = z.string().regex(/^sb_[a-f0-9]{32}$/);
const key = z.string().max(100).refine(validEnvironmentKey);
const hostname = z
  .string()
  .max(253)
  .transform((value) => {
    const name = normalizeHostname(value);
    if (name !== value.toLowerCase()) throw badRequest("Use a hostname without a URL path.");
    return name;
  });
const name = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[^\p{C}]+$/u);
const siteUrl = SupabaseSiteUrl.refine((value) => !new URL(value).search);
const backupId = z.string().regex(/^sbb_[a-f0-9]{32}$/);
const tokenRevision = (value: string) => Buffer.from(value, "hex").toString("base64url");
const manifestFields = {
  manifest: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  fileCount: z.number().int().min(1).max(128),
  size: z.number().int().min(1).max(2097152),
};
const variables = {
  replace: z.boolean().optional(),
  urlVariable: key.optional(),
  keyVariable: key.optional(),
};
export const agentAction = z.discriminatedUnion("kind", [
  ...modelActions,
  z.strictObject({ kind: z.literal("upload-create"), name, ...manifestFields }),
  z.strictObject({ kind: z.literal("upload-publish"), projectId, ...manifestFields }),
  z.strictObject({ kind: z.literal("deploy"), projectId }),
  z.strictObject({ kind: z.literal("cancel"), projectId, deploymentId }),
  z.strictObject({ kind: z.literal("rollback"), projectId, deploymentId }),
  z.strictObject({
    kind: z.literal("create"),
    name,
    repositoryUrl: z.url().max(1024),
    branch: z.string().min(1).max(160),
    rootDirectory: z.string().min(1).max(240).default("."),
    buildType: z.enum(["auto", "static", "node", "dockerfile"]).default("auto"),
    port: z.number().int().min(1).max(65535).default(3000),
  }),
  z.strictObject({ kind: z.literal("delete"), projectId }),
  z.strictObject({
    kind: z.literal("preview-settings"),
    projectId,
    enabled: z.boolean(),
    domainId: domainId.optional(),
    ttlHours: z.number().int().min(1).max(168).default(72),
  }),
  z.strictObject({
    kind: z.literal("preview-close"),
    projectId,
    previewId: z.string().regex(/^prv_[a-f0-9]{32}$/),
  }),
  z.strictObject({
    kind: z.literal("environment"),
    projectId,
    key,
    target: z.enum(["production", "preview"]),
  }),
  z.strictObject({
    kind: z.literal("domain-add"),
    projectId,
    hostname,
    connection: z.enum(["cloudflare", "external"]),
    zoneId: z
      .string()
      .regex(/^[a-f0-9]{32}$/i)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal("domain-primary"),
    projectId,
    domainId,
    redirectPrevious: z.boolean().default(false),
  }),
  z.strictObject({ kind: z.literal("domain-remove"), projectId, domainId }),
  z.strictObject({ kind: z.literal("domain-verify"), projectId, domainId }),
  z.strictObject({
    kind: z.literal("supabase-create"),
    projectId,
    name,
    apiHostname: hostname,
    studioHostname: hostname,
    siteUrl,
    ...variables,
  }),
  z.strictObject({ kind: z.literal("supabase-connect"), projectId, instanceId, siteUrl, ...variables }),
  z.strictObject({
    kind: z.literal("supabase-create-publish"),
    projectId,
    name,
    apiHostname: hostname,
    studioHostname: hostname,
    siteUrl,
    ...variables,
  }),
  z.strictObject({ kind: z.literal("supabase-publish"), projectId, instanceId, siteUrl, ...variables }),
  z.strictObject({ kind: z.literal("supabase-check"), projectId, instanceId }),
  z.strictObject({ kind: z.literal("supabase-redirect"), projectId, instanceId, siteUrl }),
  z.strictObject({ kind: z.literal("supabase-disconnect"), projectId, instanceId }),
  z.strictObject({ kind: z.literal("supabase-verify"), instanceId, backupId }),
  z.strictObject({ kind: z.literal("supabase-copy"), instanceId, backupId }),
  z.strictObject({ kind: z.literal("supabase-start"), instanceId }),
  z.strictObject({ kind: z.literal("supabase-stop"), instanceId }),
  z.strictObject({ kind: z.literal("supabase-backup"), instanceId }),
  z.strictObject({ kind: z.literal("supabase-restore"), instanceId, backupId }),
]);

export type AgentAction = z.infer<typeof agentAction>;
export const permissions: Record<AgentAction["kind"], AgentScope[]> = {
  ...modelPermissions,
  "upload-create": ["agent:create", "agent:upload", "agent:deploy"],
  "upload-publish": ["agent:upload", "agent:deploy"],
  deploy: ["agent:deploy"],
  cancel: ["agent:cancel"],
  rollback: ["agent:rollback"],
  create: ["agent:create", "agent:deploy"],
  delete: ["agent:delete"],
  "preview-settings": ["agent:preview"],
  "preview-close": ["agent:preview"],
  environment: ["agent:environment"],
  "domain-primary": ["agent:domains"],
  "supabase-create-publish": ["agent:supabase", "agent:environment", "agent:domains", "agent:deploy"],
  "supabase-publish": ["agent:supabase", "agent:environment", "agent:deploy"],
  "supabase-check": ["agent:supabase"],
  "supabase-redirect": ["agent:supabase", "agent:domains"],
  "supabase-disconnect": ["agent:supabase", "agent:environment"],
  "supabase-verify": ["agent:supabase"],
  "supabase-copy": ["agent:supabase", "agent:backup-copy"],
  "domain-add": ["agent:domains"],
  "domain-remove": ["agent:domains"],
  "domain-verify": ["agent:domains"],
  "supabase-create": ["agent:supabase", "agent:environment", "agent:domains"],
  "supabase-connect": ["agent:supabase", "agent:environment"],
  "supabase-start": ["agent:supabase"],
  "supabase-stop": ["agent:supabase"],
  "supabase-backup": ["agent:supabase"],
  "supabase-restore": ["agent:supabase", "agent:restore"],
};

function targetFor(db: Database, auth: ApiTokenAuthentication, action: AgentAction, config: AppConfig) {
  function requirePermission(scope: AgentScope) {
    if (!auth.scopes.includes(scope))
      throw new HttpError(403, "INSUFFICIENT_SCOPE", "Missing agent permission.");
  }
  for (const scope of permissions[action.kind]) requirePermission(scope);
  const interrupts = [
    "supabase-start",
    "supabase-stop",
    "supabase-restore",
    "supabase-backup",
    "supabase-redirect",
    "domain-remove",
    "delete",
    "preview-close",
  ];
  const target: Record<string, string | number | boolean | null> = {
    environmentName:
      action.kind.startsWith("preview-") || (action.kind === "environment" && action.target === "preview")
        ? "preview"
        : "production",
    availabilityImpact: interrupts.includes(action.kind) ? "May interrupt access" : "No scheduled downtime",
    recovery:
      action.kind === "delete"
        ? "Deletion is permanent"
        : action.kind === "supabase-restore"
          ? "Retain a backup of new data before replacement"
          : action.kind === "rollback"
            ? "App image only. Database changes persist"
            : action.kind === "environment" || action.kind === "supabase-disconnect"
              ? "Previous values must be supplied again"
              : action.kind === "domain-primary"
                ? "Restore the previous forwarding rules to reverse"
                : action.kind === "supabase-verify"
                  ? "Disposable isolated copy. No switch"
                  : "Review the outcome before submitting another change",
  };
  if (action.kind.startsWith("model-")) {
    const operation = action as ModelAction;
    const { model, spec, app, links } = new ModelStore(config, db).check(
      operation,
      auth.apiTokenId,
      auth.apiTokenId,
    );
    const summary = modelSummary(spec);
    target.model = summary.repository;
    target.modelRevision = summary.revision;
    target.modelFile = summary.file;
    target.license = summary.license ?? "Review the license on Hugging Face";
    target.task = spec.task;
    target.modelState = model?.revision ?? null;
    target.runtimeStatus = model?.state ?? null;
    if (["model-update", "model-stop", "model-start", "model-delete"].includes(operation.kind)) {
      target.affectedApps = links.map((b) => db.getProject(b.project_id)?.name).join(", ") || null;
      target.linkState = tokenRevision(revisionOf(links.map((b) => [b.project_id, b.stage])));
    }
    if (operation.kind === "model-create" || operation.kind === "model-update")
      target.downloadBytes = summary.bytes;
    if (operation.kind === "model-stop")
      target.availabilityImpact = "Connected apps lose model access until restart";
    if (operation.kind === "model-update")
      target.recovery = "Switch only after a successful prediction. No automatic downgrade after success";
    if (operation.kind === "model-delete") {
      target.typeToConfirm = summary.repository;
      target.availabilityImpact = "Model service removed";
      target.recovery = "Access is revoked and unreferenced weights are removed";
    }
    if (app) {
      target.sourceBranch = app.branch ?? "current upload";
      target.productionUpdate = true;
      target.runtimeVariables = app.variables.join(", ");
      target.recovery = "Changing this connection again requires another app deployment";
    }
  }
  if (action.kind === "create") {
    GitProjectSchema.parse(action);
    target.firstDeployment = true;
  }
  if ("projectId" in action) {
    assertProjectGrant(db, auth.apiTokenId, action.projectId);
    // A previous failed cleanup may only be retried through a new named approval.
    const retry = action.kind === "delete" ? db.getProjectDeletion(action.projectId) : null;
    const project =
      retry?.status === "failed"
        ? db.getProjectForDeletion(action.projectId)
        : db.getMutableProject(action.projectId);
    if (!project) throw conflict("Project unavailable.", "PROJECT_UNAVAILABLE");
    if (action.kind === "upload-publish" && project.source_type !== "upload")
      throw badRequest("Choose a project created from an upload", "SOURCE_TYPE_MISMATCH");
    target.project = project.name;
    target.revision = project.updated_at;
    target.activeDeploymentId = project.active_deployment_id;
    if (action.kind === "delete") {
      const domains = db.listDomains(project.id);
      const previews = db.listPullRequestPreviews(project.id);
      target.appState = tokenRevision(
        revisionOf([project, domains, previews, retry?.requested_at, retry?.updated_at]),
      );
      target.domainsToRemove = domains.length;
      target.previewsToClose = previews.filter((p) => p.status !== "closed").length;
      if (retry) target.previousCleanup = "failed";
    } else target.appState = tokenRevision(appRevision(db, project.id));
    if (action.kind === "deploy" || action.kind === "delete") {
      target.source = project.repository_url ?? "current upload";
      target.branch = project.repository_branch;
      target.root = project.root_directory;
    }
    if (action.kind === "delete") target.typeToConfirm = project.name;
    if ("deploymentId" in action) {
      const row = db.getDeployment(action.deploymentId);
      if (!row || row.project_id !== action.projectId) throw notFound("Deployment not found.");
      if (row.deployment_scope === "preview") {
        if (action.kind === "rollback") throw badRequest("Previews cannot be promoted.", "INVALID_ROLLBACK");
        requirePermission("agent:preview");
      }
      if (action.kind === "rollback" && (row.status !== "ready" || !row.image_tag || !row.internal_port)) {
        throw badRequest("No ready rollback image.", "INVALID_ROLLBACK");
      }
      if (action.kind === "rollback") {
        const review = rollbackReview(db, row);
        if (!review) throw conflict("No valid rollback target.", "INVALID_ROLLBACK");
        target.primaryAddress = review.hostname;
        target.runtimeSettings = review.environment;
        target.rollbackState = tokenRevision(review.revision);
        target.recovery = "Current server variables apply. Built values and database changes persist";
      }
      target.scope = row.deployment_scope ?? "production";
      target.environmentName = target.scope;
      target.commit = row.commit_sha;
    }
    if (action.kind === "preview-close") {
      const preview = db.listPullRequestPreviews(project.id).find((row) => row.id === action.previewId);
      if (!preview) throw notFound("Preview not found.");
      target.pullRequest = preview.pull_request_number;
      target.generation = preview.generation;
      target.hostname = preview.hostname;
    }
    if (action.kind === "preview-settings") {
      if (action.enabled !== Boolean(action.domainId))
        throw badRequest("Select a domain only when enabling previews.");
      if (!action.enabled)
        target.closesPreviews = db
          .listPullRequestPreviews(project.id)
          .filter((p) => p.status !== "closed").length;
    }
    if ("domainId" in action && action.domainId) {
      const domain = db.getDomain(action.domainId);
      if (domain?.project_id !== project.id) throw notFound("Domain not found.");
      target.hostname = domain.hostname;
      target.connection = domain.connection ?? "cloudflare";
      target.domainStatus = domain.status;
      if (action.kind === "domain-remove") target.typeToConfirm = domain.hostname;
    }
    if (action.kind === "domain-add" && action.connection === "external" && action.zoneId) {
      throw badRequest("External domains do not accept a zone.");
    }
    if (action.kind === "domain-primary") {
      const plan = primaryDomainPlan(db, project.id, action.domainId, action.redirectPrevious);
      target.previousHostname = plan.previousHostname;
      target.forwardedHostnames = plan.redirects;
      target.disablesAnalytics = plan.disablesAnalytics;
      target.mappingState = tokenRevision(revisionOf(plan.expected));
    }
    if (action.kind === "environment") {
      if (action.target === "preview") requirePermission("agent:preview");
      const entries =
        action.target === "preview" ? db.listPreviewEnvironment(project.id) : db.listEnvironment(project.id);
      target.replacesExisting = entries.some((entry) => entry.key === action.key);
      target.keyRevision = entries.find((entry) => entry.key === action.key)?.updated_at ?? null;
    }
  }
  if ("instanceId" in action) {
    assertInstanceGrant(db, auth.apiTokenId, action.instanceId);
    const store = new SupabaseStore(db);
    const row = store.get(action.instanceId);
    target.instance = row.name;
    target.generation = row.generation;
    target.instanceStatus = row.status;
    target.serviceState = tokenRevision(
      revisionOf([row.settings_json, row.encrypted_secrets, row.updated_at]),
    );
    if (action.kind === "supabase-backup" && store.storageRevision(row.id)) {
      requirePermission("agent:backup-copy");
      const destination = new SupabaseBackupPolicy(config, db).reviewDestination(row.id);
      target.storageTarget = destination.storageTarget;
      target.storageRevision = tokenRevision(destination.storageRevision);
      target.recovery = "Encrypted backup retained locally and in external storage.";
    }
    if (action.kind === "supabase-copy") {
      const backup = store.backups(row.id).find(b => b.id === action.backupId && b.status === "ready");
      if (!backup?.sha256) throw conflict("Backup unavailable.", "INVALID_BACKUP");
      const destination = new SupabaseBackupPolicy(config, db).reviewDestination(row.id);
      target.storageTarget = destination.storageTarget;
      target.storageRevision = tokenRevision(destination.storageRevision);
      target.backupCreatedAt = backup.created_at;
      target.backupState = tokenRevision(revisionOf([backup.sha256, backup.size_bytes]));
      target.recovery = "Encrypted copy remains in external storage. Manage retention there.";
    }
    if (action.kind === "supabase-restore" || action.kind === "supabase-verify") {
      if (
        !store
          .backups(row.id)
          .some(
            (backup) =>
              backup.id === action.backupId && backup.status === "ready" && backup.version === row.version,
          )
      ) {
        throw conflict("Backup unavailable.", "INVALID_BACKUP");
      }
      if (action.kind === "supabase-restore") target.typeToConfirm = row.name;
      const review = store.backupCheck(action.backupId);
      target.lastRestoreTest = review?.coverage ? review.restoredAt : null;
    }
  }
  if (
    action.kind === "supabase-create" ||
    action.kind === "supabase-connect" ||
    action.kind === "supabase-create-publish" ||
    action.kind === "supabase-publish"
  ) {
    const links = new SupabaseConnections(config, db);
    const previous = db.sqlite
      .prepare("SELECT instance_id FROM supabase_connections WHERE project_id=?")
      .pluck()
      .get(action.projectId) as string | undefined;
    if (previous) assertInstanceGrant(db, auth.apiTokenId, previous);
    const review = links.preview(
      "instanceId" in action ? action.instanceId : null,
      SupabaseConnectionInput.parse({
        projectId: action.projectId,
        siteUrl: action.siteUrl,
        urlVariable: action.urlVariable,
        keyVariable: action.keyVariable,
        replace: action.replace,
      }),
    );
    if (review.replacement && !action.replace) throw conflict("Explicit replacement required", "ENV_EXISTS");
    const publish = action.kind === "supabase-create-publish" || action.kind === "supabase-publish";
    if (review.busy && publish) throw conflict("Deployment active", "DEPLOYMENT_ACTIVE");
    target.connectionState = tokenRevision(review.revision);
    target.variables = [review.urlVariable, review.keyVariable].join(", ");
    target.overwritten = review.conflicts.join(", ") || null;
    target.replacesConnection = review.replacement;
    target.signInDestination = review.addRedirect;
    target.unconfirmedVariables = review.unconfirmedVariables.join(", ") || null;
    target.productionUpdate = publish;
    if (publish) target.sourceBranch = review.branch ?? "current upload";
    if (review.addRedirect) {
      requirePermission("agent:domains");
      const app = db.getMutableProject(action.projectId);
      if (!app || links.website(app) !== review.addRedirect)
        throw conflict("Only the current primary app address can be added.", "CONNECTION_CHANGED");
      target.availabilityImpact = "Sign-in may pause briefly";
    }
  }
  if (
    action.kind === "supabase-check" ||
    action.kind === "supabase-disconnect" ||
    action.kind === "supabase-redirect"
  ) {
    const links = new SupabaseConnections(config, db);
    const link = links.get(action.projectId);
    if (!link || link.instanceId !== action.instanceId) throw notFound("Unknown connection.");
    target.linkState = tokenRevision(revisionOf(link));
    if (action.kind === "supabase-check")
      links.checkRevision(action.instanceId, action.projectId, auth.apiTokenId);
    if (action.kind === "supabase-redirect" && link.suggestedSiteUrl !== action.siteUrl)
      throw conflict("Review the current app address", "CONNECTION_CHANGED");
    if (action.kind === "supabase-disconnect")
      target.variables = [link.urlVariable, link.keyVariable].join(", ");
  }
  return target;
}

interface PlanRow {
  id: string;
  state: "pending" | "executing" | "accepted" | "rejected" | "failed";
  action_json: string;
  target_json: string;
  result_json: string | null;
  expires_at: string;
}

export function preparePlan(db: Database, auth: ApiTokenAuthentication, input: unknown, config: AppConfig) {
  const action = agentAction.parse(input);
  return db.sqlite
    .transaction(() => {
      const target = targetFor(db, auth, action, config);
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
      db.sqlite
        .prepare("DELETE FROM agent_requests WHERE state!='executing' AND created_at<?")
        .run(new Date(now.getTime() - 86400_000).toISOString());
      db.sqlite
        .prepare(
          `DELETE FROM agent_deletions WHERE status IN ('deleted','failed')
      AND NOT EXISTS (SELECT 1 FROM agent_requests WHERE id=agent_deletions.plan_id)`,
        )
        .run();
      const outstanding = db.sqlite
        .prepare(`SELECT COUNT(*) FROM agent_requests WHERE token_id=? AND state='pending' AND expires_at>?`)
        .pluck()
        .get(auth.apiTokenId, now.toISOString()) as number;
      if (outstanding >= 10) throw conflict("Too many pending agent actions.", "PLAN_LIMIT");
      const id = newId("plan");
      db.sqlite
        .prepare(
          `INSERT INTO agent_requests(id,token_id,action_json,target_json,state,created_at,expires_at)
      VALUES(?,?,?,?,'pending',?,?)`,
        )
        .run(
          id,
          auth.apiTokenId,
          JSON.stringify(action),
          JSON.stringify(target),
          now.toISOString(),
          expiresAt,
        );
      return { id, action, target, expiresAt };
    })
    .immediate();
}

function findPlan(db: Database, auth: ApiTokenAuthentication, id: string) {
  const row = db.sqlite
    .prepare("SELECT * FROM agent_requests WHERE id=? AND token_id=?")
    .get(id, auth.apiTokenId) as PlanRow | undefined;
  if (!row) throw notFound("Action not found.");
  return row;
}

export function planStatus(db: Database, auth: ApiTokenAuthentication, id: string, config: AppConfig) {
  const row = findPlan(db, auth, id);
  const expired = row.state === "pending" && Date.parse(row.expires_at) <= Date.now();
  const action = agentAction.parse(JSON.parse(row.action_json));
  const result = row.result_json ? (JSON.parse(row.result_json) as Record<string, unknown>) : null;
  const project =
    "projectId" in action
      ? action.projectId
      : typeof result?.projectId === "string"
        ? result.projectId
        : null;
  const instance =
    "instanceId" in action
      ? action.instanceId
      : typeof result?.instanceId === "string"
        ? result.instanceId
        : null;
  if (project && (action.kind !== "delete" || db.getProjectForDeletion(project)))
    assertProjectGrant(db, auth.apiTokenId, project);
  if (instance) assertInstanceGrant(db, auth.apiTokenId, instance);
  const model =
    "modelId" in action ? action.modelId : typeof result?.modelId === "string" ? result.modelId : null;
  if (model && db.sqlite.prepare("SELECT 1 FROM inference_models WHERE id=?").get(model))
    assertModelGrant(db, auth.apiTokenId, model);
  for (const scope of permissions[action.kind])
    if (!auth.scopes.includes(scope)) throw new HttpError(403, "INSUFFICIENT_SCOPE", "Missing permission.");
  let progress: object | null = null;
  if (result && row.state === "accepted") {
    if (action.kind === "preview-close") {
      const reviewed = JSON.parse(row.target_json) as { generation: number };
      progress = previewProgress(db, action.projectId, action.previewId, reviewed.generation);
    } else if (action.kind === "delete") {
      progress = deletionProgress(db, auth.apiTokenId, id, action.projectId);
    } else if (model && typeof result.jobId === "string") {
      const job = new ModelStore(config, db).job(result.jobId);
      if (job.model_id === model && job.token_id === auth.apiTokenId) progress = modelProgress(db, job);
    } else if (instance && project && typeof result.operationId === "string") {
      progress = deliveryProgress(
        db,
        project,
        instance,
        result.operationId,
        typeof result.jobId === "string" ? result.jobId : null,
      );
    } else if (instance && typeof result.jobId === "string") {
      const job = databaseProgress(db, instance, result.jobId);
      if (job) {
        let failed = false;
        if (job.phase === "ready" && action.kind === "supabase-check") {
          const check = new SupabaseWorkspace(config, db).readResult(instance, result.jobId);
          failed = !z.object({ ok: z.literal(true) }).safeParse(check).success;
        }
        progress = failed ? { ...job, phase: "failed", errorCode: "CONNECTION_CHECK_FAILED" } : job;
      }
    } else if (project && typeof result.deploymentId === "string") {
      const deployment = db.getDeployment(result.deploymentId);
      if (deployment?.project_id === project) {
        const timing = deploymentProgress(db, deployment);
        progress = {
          ...timing,
          errorCode: deployment.failure_kind ?? null,
          deploymentId: deployment.id,
          updatedAt: timing.lastProgressAt,
        };
      }
    }
  }
  return {
    id,
    state: expired ? "expired" : row.state,
    result,
    progress,
    statusPath: `/api/agents/plans/${id}`,
    retry:
      row.state === "executing" || row.state === "accepted"
        ? "check_status_before_retry"
        : "review_before_retry",
  };
}

export const decisionSchema = z.strictObject({
  files: z
    .array(z.strictObject({ path: z.string().min(1).max(180), data: z.string().max(2796204) }))
    .min(1)
    .max(128)
    .optional(),
  approved: z.boolean(),
  confirmation: z.string().max(253).optional(),
  value: z.string().max(65_536).optional(),
});

export function claimPlan(
  db: Database,
  auth: ApiTokenAuthentication,
  id: string,
  input: z.infer<typeof decisionSchema>,
  config: AppConfig,
) {
  return db.sqlite
    .transaction(() => {
      const row = findPlan(db, auth, id);
      if (row.state !== "pending" || Date.parse(row.expires_at) <= Date.now()) {
        throw conflict("Action expired or already used.", "PLAN_UNAVAILABLE");
      }
      const action = agentAction.parse(JSON.parse(row.action_json));
      if (
        (input.approved && (action.kind === "upload-create" || action.kind === "upload-publish")) !==
        !!input.files
      )
        throw badRequest("Unexpected or missing local files.");
      if (!input.approved && (input.value !== undefined || input.confirmation !== undefined)) {
        throw badRequest("A declined operation takes no confirmation or value.");
      }
      if (input.approved) {
        const current = targetFor(db, auth, action, config);
        if (JSON.stringify(current) !== row.target_json)
          throw conflict("Target changed. Review again.", "PLAN_CHANGED");
        if (current.typeToConfirm !== input.confirmation) {
          throw badRequest("Confirm the exact target.", "CONFIRMATION_REQUIRED");
        }
        if ((action.kind === "environment") !== (input.value !== undefined))
          throw badRequest("Unexpected or missing value.");
      }
      const target = JSON.parse(row.target_json) as Record<string, unknown>;
      // Worker receipts and approved local intent commit together, including if
      // a client or the API disappears before returning the HTTP response.
      if (input.approved && action.kind.startsWith("model-")) {
        const job = new ModelStore(config, db).enqueue(
          action as ModelAction,
          auth.apiTokenId,
          auth.apiTokenId,
        );
        const accepted = { jobId: job.id, modelId: job.modelId, status: job.phase };
        db.sqlite
          .prepare("UPDATE agent_requests SET state='accepted',result_json=? WHERE id=?")
          .run(JSON.stringify(accepted), id);
        return { action, target, accepted };
      }
      db.sqlite
        .prepare("UPDATE agent_requests SET state=? WHERE id=?")
        .run(input.approved ? "executing" : "rejected", id);
      return { action, target, accepted: null };
    })
    .immediate();
}
