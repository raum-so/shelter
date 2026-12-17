import { z } from "zod";
import type { Database } from "../lib/database.js";
import { badRequest, conflict, HttpError, notFound } from "../lib/errors.js";
import { newId, normalizeHostname, validEnvironmentKey } from "../lib/security.js";
import { GitProjectSchema } from "../routes/projects.js";
import type { ApiTokenAuthentication } from "../types/fastify.js";
import type { AgentScope } from "../types/models.js";
import { assertInstanceGrant, assertProjectGrant } from "./agent-access.js";
import { SupabaseSiteUrl } from "./supabase-connections.js";
import { SupabaseStore } from "./supabase-store.js";

const projectId = z.string().regex(/^prj_[a-f0-9]{32}$/);
const deploymentId = z.string().regex(/^dep_[a-f0-9]{32}$/);
const domainId = z.string().regex(/^dom_[a-f0-9]{32}$/);
const instanceId = z.string().regex(/^sb_[a-f0-9]{32}$/);
const key = z.string().max(100).refine(validEnvironmentKey);
const hostname = z.string().max(253).transform(value => {
  const name = normalizeHostname(value);
  if (name !== value.toLowerCase()) throw badRequest("Use a hostname without a URL path.");
  return name;
});
const name = z.string().trim().min(2).max(80).regex(/^[^\p{C}]+$/u);
const siteUrl = SupabaseSiteUrl.refine(value => !new URL(value).search);
const variables = { urlVariable: key.optional(), keyVariable: key.optional() };
export const agentAction = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("deploy"), projectId }),
  z.strictObject({ kind: z.literal("cancel"), projectId, deploymentId }),
  z.strictObject({ kind: z.literal("rollback"), projectId, deploymentId }),
  z.strictObject({ kind: z.literal("create"), name, repositoryUrl: z.url().max(1024),
    branch: z.string().min(1).max(160), rootDirectory: z.string().min(1).max(240).default("."),
    buildType: z.enum(["auto","static","node","dockerfile"]).default("auto"),
    port: z.number().int().min(1).max(65535).default(3000) }),
  z.strictObject({ kind: z.literal("delete"), projectId }),
  z.strictObject({ kind: z.literal("preview-settings"), projectId,
    enabled: z.boolean(), domainId: domainId.optional(), ttlHours: z.number().int().min(1).max(168).default(72) }),
  z.strictObject({ kind: z.literal("preview-close"), projectId, previewId: z.string().regex(/^prv_[a-f0-9]{32}$/) }),
  z.strictObject({ kind: z.literal("environment"), projectId, key, target: z.enum(["production", "preview"]) }),
  z.strictObject({ kind: z.literal("domain-add"), projectId, hostname,
    connection: z.enum(["cloudflare","external"]), zoneId: z.string().regex(/^[a-f0-9]{32}$/i).optional() }),
  z.strictObject({ kind: z.literal("domain-remove"), projectId, domainId }),
  z.strictObject({ kind: z.literal("domain-verify"), projectId, domainId }),
  z.strictObject({ kind: z.literal("supabase-create"), projectId, name, apiHostname: hostname, studioHostname: hostname,
    siteUrl, ...variables }),
  z.strictObject({ kind: z.literal("supabase-connect"), projectId, instanceId, siteUrl, ...variables }),
  z.strictObject({ kind: z.literal("supabase-start"), instanceId }),
  z.strictObject({ kind: z.literal("supabase-stop"), instanceId }),
  z.strictObject({ kind: z.literal("supabase-backup"), instanceId }),
  z.strictObject({ kind: z.literal("supabase-restore"), instanceId, backupId: z.string().regex(/^sbb_[a-f0-9]{32}$/) })
]);

export type AgentAction = z.infer<typeof agentAction>;
const permissions: Record<AgentAction["kind"], AgentScope[]> = {
  deploy: ["agent:deploy"], cancel: ["agent:cancel"], rollback: ["agent:rollback"],
  create: ["agent:create", "agent:deploy"], delete: ["agent:delete"],
  "preview-settings": ["agent:preview"], "preview-close": ["agent:preview"],
  environment: ["agent:environment"],
  "domain-add": ["agent:domains"], "domain-remove": ["agent:domains"], "domain-verify": ["agent:domains"],
  "supabase-create": ["agent:supabase", "agent:environment", "agent:domains"],
  "supabase-connect": ["agent:supabase", "agent:environment"],
  "supabase-start": ["agent:supabase"], "supabase-stop": ["agent:supabase"],
  "supabase-backup": ["agent:supabase"], "supabase-restore": ["agent:supabase", "agent:restore"]
};

function targetFor(db: Database, auth: ApiTokenAuthentication, action: AgentAction) {
  function requirePermission(scope: AgentScope) {
    if (!auth.scopes.includes(scope)) throw new HttpError(403, "INSUFFICIENT_SCOPE", "Missing agent permission.");
  }
  for (const scope of permissions[action.kind]) requirePermission(scope);
  const target: Record<string, string | number | boolean | null> = {};
  if (action.kind === "create") {
    GitProjectSchema.parse(action);
    target.firstDeployment = true;
  }
  if ("projectId" in action) {
    assertProjectGrant(db, auth.apiTokenId, action.projectId);
    const project = db.getMutableProject(action.projectId);
    if (!project) throw conflict("Project unavailable.", "PROJECT_UNAVAILABLE");
    target.project = project.name;
    target.revision = project.updated_at;
    target.activeDeploymentId = project.active_deployment_id;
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
      target.scope = row.deployment_scope ?? "production";
      target.commit = row.commit_sha;
    }
    if (action.kind === "preview-close") {
      const preview = db.listPullRequestPreviews(project.id).find(row => row.id === action.previewId);
      if (!preview) throw notFound("Preview not found.");
      target.pullRequest = preview.pull_request_number;
      target.generation = preview.generation;
      target.hostname = preview.hostname;
    }
    if (action.kind === "preview-settings") {
      if (action.enabled !== Boolean(action.domainId)) throw badRequest("Select a domain only when enabling previews.");
      if (!action.enabled) target.closesPreviews = db.listPullRequestPreviews(project.id).filter(p => p.status !== "closed").length;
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
    if (action.kind === "environment") {
      if (action.target === "preview") requirePermission("agent:preview");
      const entries = action.target === "preview" ? db.listPreviewEnvironment(project.id) : db.listEnvironment(project.id);
      target.replacesExisting = entries.some(entry => entry.key === action.key);
      target.keyRevision = entries.find(entry => entry.key === action.key)?.updated_at ?? null;
    }
  }
  if ("instanceId" in action) {
    assertInstanceGrant(db, auth.apiTokenId, action.instanceId);
    const store = new SupabaseStore(db);
    const row = store.get(action.instanceId);
    target.instance = row.name;
    target.generation = row.generation;
    target.instanceStatus = row.status;
    if (action.kind === "supabase-restore") {
      if (!store.backups(row.id).some(backup => backup.id === action.backupId && backup.status === "ready" && backup.version === row.version)) {
        throw conflict("Backup unavailable.", "INVALID_BACKUP");
      }
      target.typeToConfirm = row.name;
    }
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

export function preparePlan(db: Database, auth: ApiTokenAuthentication, input: unknown) {
  const action = agentAction.parse(input);
  return db.sqlite.transaction(() => {
    const target = targetFor(db, auth, action);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 5 * 60_000).toISOString();
    db.sqlite.prepare("DELETE FROM agent_requests WHERE created_at<?").run(new Date(now.getTime() - 86400_000).toISOString());
    const outstanding = db.sqlite.prepare(`SELECT COUNT(*) FROM agent_requests WHERE token_id=? AND state='pending' AND expires_at>?`)
      .pluck().get(auth.apiTokenId, now.toISOString()) as number;
    if (outstanding >= 10) throw conflict("Too many pending agent actions.", "PLAN_LIMIT");
    const id = newId("plan");
    db.sqlite.prepare(`INSERT INTO agent_requests(id,token_id,action_json,target_json,state,created_at,expires_at)
      VALUES(?,?,?,?,'pending',?,?)`).run(id, auth.apiTokenId, JSON.stringify(action), JSON.stringify(target), now.toISOString(), expiresAt);
    return { id, action, target, expiresAt };
  }).immediate();
}

function findPlan(db: Database, auth: ApiTokenAuthentication, id: string) {
  const row = db.sqlite.prepare("SELECT * FROM agent_requests WHERE id=? AND token_id=?")
    .get(id, auth.apiTokenId) as PlanRow | undefined;
  if (!row) throw notFound("Action not found.");
  return row;
}

export function planStatus(db: Database, auth: ApiTokenAuthentication, id: string) {
  const row = findPlan(db, auth, id);
  const expired = row.state === "pending" && Date.parse(row.expires_at) <= Date.now();
  return { id, state: expired ? "expired" : row.state, result: row.result_json ? JSON.parse(row.result_json) as unknown : null };
}

export const decisionSchema = z.strictObject({
  approved: z.boolean(), confirmation: z.string().max(253).optional(), value: z.string().max(65_536).optional()
});

export function claimPlan(db: Database, auth: ApiTokenAuthentication, id: string, input: z.infer<typeof decisionSchema>) {
  return db.sqlite.transaction(() => {
    const row = findPlan(db, auth, id);
    if (row.state !== "pending" || Date.parse(row.expires_at) <= Date.now()) {
      throw conflict("Action expired or already used.", "PLAN_UNAVAILABLE");
    }
    const action = agentAction.parse(JSON.parse(row.action_json));
    if (!input.approved && (input.value !== undefined || input.confirmation !== undefined)) {
      throw badRequest("A declined operation takes no confirmation or value.");
    }
    if (input.approved) {
      const current = targetFor(db, auth, action);
      if (JSON.stringify(current) !== row.target_json) throw conflict("Target changed. Review again.", "PLAN_CHANGED");
      if (current.typeToConfirm !== input.confirmation) {
        throw badRequest("Confirm the exact target.", "CONFIRMATION_REQUIRED");
      }
      if ((action.kind === "environment") !== (input.value !== undefined)) throw badRequest("Unexpected or missing value.");
    }
    db.sqlite.prepare("UPDATE agent_requests SET state=? WHERE id=?").run(input.approved ? "executing" : "rejected", id);
    return action;
  }).immediate();
}
