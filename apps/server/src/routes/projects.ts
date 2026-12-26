import { isWorkerOnline } from "../lib/worker-heartbeat.js";
import { allowAgentRead, visibleProject, visibleProjects } from "../services/agent-read.js";
import fs from "node:fs";
import type { ExternalDomains } from "../services/external-domains.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {queueReviewedRollback} from "../services/rollback-review.js";
import { assertInferenceCapacity } from "../services/inference-capacity.js";
import { projectResources } from "../services/project-resources.js";
import { parseDockerMemoryBytes, type AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { presentDeployment, presentProject } from "../lib/presenters.js";
import { badRequest, conflict, HttpError, notFound } from "../lib/errors.js";
import { decryptString, encryptString, hashPassword, newId, normalizeHostname, toSlug, validEnvironmentKey } from "../lib/security.js";
import { isValidStaticBasePath, STATIC_BASE_PATH_ERROR } from "../lib/static-base-path.js";
import type { DeploymentRow, ProjectRow } from "../types/models.js";
import { requireScopedAuth, requireScopedMutation, requireSessionAuth, requireSessionMutationAuth, sessionAuthentication } from "../services/auth.js";
import type { CloudflareService } from "../services/cloudflare.js";
import type { ProjectDeletionService } from "../services/project-deletion.js";
import { MAX_PROJECT_PREVIEW_BYTES, projectPreviewImagePath, projectPreviewState } from "../services/project-preview.js";
import { panelHostnames } from "../services/panel-domains.js";
import { forwardingInput, setDomainForwarding } from "../services/domain-forwarding.js";
import { reconcileRouting } from "../services/routing.js";
import type { UploadService } from "../services/uploads.js";
import type { GitHubService } from "../services/github.js";
import {
  analyzeProjectFiles,
  analyzeZipProject,
  ProjectAnalysisRequestSchema,
  type ProjectAnalysis
} from "../services/project-analysis.js";

const RelativePath = z.string().min(1).max(240).refine((value) => {
  const normalized = value.replaceAll("\\", "/");
  return !normalized.startsWith("/") && !normalized.split("/").includes("..");
}, "Pfad muss relativ sein und darf kein '..' enthalten");

const reservedEnvironmentKeys = new Set(["PORT", "HOSTNAME", "NODE_ENV"]);
const MAX_ENVIRONMENT_BYTES = 256 * 1024;
const StaticBasePath = z.union([z.string(), z.null()]).refine(isValidStaticBasePath, STATIC_BASE_PATH_ERROR);
const MemoryLimit = z.string().trim().max(64).regex(/^\d+(?:\.\d+)?[bkmgBKMG]?$/).refine((value) => {
  const unit = value.at(-1)?.toLowerCase();
  const number = Number(unit && /[bkmg]/.test(unit) ? value.slice(0, -1) : value);
  const multiplier = unit === "g" ? 1024 ** 3 : unit === "m" ? 1024 ** 2 : unit === "k" ? 1024 : 1;
  const bytes = number * multiplier;
  return Number.isFinite(bytes) && bytes >= 64 * 1024 ** 2 && Number.isSafeInteger(Math.ceil(bytes));
}, "Arbeitsspeicher-Limit muss mindestens 64 MiB betragen und endlich sein");
const CpuLimit = z.string().trim().max(64).regex(/^\d+(?:\.\d+)?$/).refine((value) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0.1 && number <= 1_000_000;
}, "CPU-Limit muss mindestens 0.1 betragen und endlich sein");

function presentApiProject(config: AppConfig, ...args: Parameters<typeof presentProject>): ReturnType<typeof presentProject> {
  const project = presentProject(...args);
  const preview = projectPreviewState(config, args[0].id, args[0].active_deployment_id);
  if (preview) project.preview = preview;
  return project;
}

function projectDeployments(database: Database, project: ProjectRow, limit: number): DeploymentRow[] {
  const deployments = database.listDeployments(project.id, limit);
  if (!project.active_deployment_id || deployments.some((deployment) => deployment.id === project.active_deployment_id)) {
    return deployments;
  }
  const active = database.getDeployment(project.active_deployment_id);
  return active ? [...deployments, active] : deployments;
}
const GitBranch = z.string().trim().min(1).max(160).refine((branch) => (
  !branch.startsWith("-") &&
  !branch.startsWith("/") &&
  !branch.endsWith("/") &&
  !branch.endsWith(".") &&
  !branch.includes("..") &&
  !branch.includes("@{") &&
  !/[\u0000-\u0020~^:?*[\\]/.test(branch)
), "Git-Branch ist ungültig");

function validateGitRepositoryUrl(value: string, context: z.RefinementCtx, path: PropertyKey[] = ["repositoryUrl"]): void {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    context.addIssue({ code: "custom", message: "Für Git-Repositories ist im MVP HTTPS erforderlich", path });
  }
  if (url.username || url.password) {
    context.addIssue({ code: "custom", message: "Zugangsdaten dürfen nicht in der Repository-URL stehen", path });
  }
  if (url.search || url.hash) {
    context.addIssue({ code: "custom", message: "Repository-URLs dürfen keine Query- oder Fragmentwerte enthalten", path });
  }
  if (url.port && url.port !== "443") {
    context.addIssue({ code: "custom", message: "Git über HTTPS darf nur den Standardport 443 verwenden", path });
  }
}

const CommonProjectSchema = z.object({
  name: z.string().trim().min(2).max(80),
  rootDirectory: RelativePath.default("."),
  buildType: z.enum(["auto", "dockerfile", "node", "static"]).default("auto"),
  dockerfilePath: RelativePath.default("Dockerfile"),
  port: z.number().int().min(1).max(65535).default(3000),
  healthcheckPath: z.string().trim().startsWith("/").max(200).default("/"),
  staticBasePath: StaticBasePath.default(null),
  environment: z.array(z.object({
    key: z.string().min(1).max(100),
    value: z.string().max(65_536)
  })).max(200).default([])
});

export const GitProjectSchema = CommonProjectSchema.extend({
  repositoryUrl: z.url(),
  branch: GitBranch.default("main")
}).superRefine((value, context) => {
  validateGitRepositoryUrl(value.repositoryUrl, context);
});

const GitHubProjectSchema = CommonProjectSchema.extend({
  installationId: z.string().trim().regex(/^\d+$/),
  repositoryId: z.string().trim().regex(/^\d+$/),
  branch: GitBranch,
  autoDeploy: z.boolean().default(true)
}).strict();

const GitHubLinkSchema = z.object({
  installationId: z.string().trim().regex(/^\d+$/),
  repositoryId: z.string().trim().regex(/^\d+$/),
  branch: GitBranch,
  autoDeploy: z.boolean().default(true)
}).strict();

const UploadProjectSchema = CommonProjectSchema.extend({
  runtimeProfile: z.literal("inference-cpu").optional(),
  uploadId: z.string().min(1),
  sourceLabel: z.string().max(255).optional()
});

const ReplaceUploadSourceSchema = z.object({
  uploadId: z.string().min(1).max(128),
  staticBasePath: StaticBasePath.optional()
}).strict();

const DeployProjectSchema = z.preprocess(
  (value) => value == null ? {} : value,
  z.object({ staticBasePath: StaticBasePath.optional() }).strict()
);

const UpdateProjectSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  repositoryUrl: z.url().optional(),
  repositoryBranch: GitBranch.optional(),
  autoDeploy: z.boolean().optional(),
  rootDirectory: RelativePath.optional(),
  buildType: z.enum(["auto", "dockerfile", "node", "static"]).optional(),
  dockerfilePath: RelativePath.optional(),
  port: z.number().int().min(1).max(65535).optional(),
  healthcheckPath: z.string().trim().startsWith("/").max(200).optional(),
  staticBasePath: StaticBasePath.optional(),
  memoryLimit: MemoryLimit.optional(),
  cpuLimit: CpuLimit.optional()
}).strict().superRefine((value, context) => {
  if (value.repositoryUrl) validateGitRepositoryUrl(value.repositoryUrl, context);
});

function uniqueSlug(database: Database, name: string): string {
  const base = toSlug(name);
  let candidate = base;
  let counter = 2;
  while (database.getProjectBySlug(candidate)) {
    candidate = `${base.slice(0, 43)}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function assertStaticBasePathCompatible(
  staticBasePath: string | null,
  buildType: ProjectRow["build_type"]
): void {
  if (staticBasePath === null || staticBasePath === "/") return;
  if (buildType === "node" || buildType === "dockerfile") {
    const label = buildType === "node" ? "Node.js" : "Dockerfile";
    throw badRequest(
      `Ein Hosting-Basispfad unterhalb von '/' ist mit dem expliziten Build-Typ ${label} nicht kompatibel. Verwende 'Automatisch' oder 'Statisch'.`,
      "STATIC_BASE_PATH_INCOMPATIBLE"
    );
  }
}

function buildProject(
  config: AppConfig,
  database: Database,
  input: z.infer<typeof CommonProjectSchema>,
  source: Pick<ProjectRow, "source_type" | "repository_url" | "repository_branch" | "source_archive"> &
    Partial<Pick<ProjectRow,
      "github_repository_id" | "github_repository_full_name" | "github_installation_id" | "github_connection_error" | "auto_deploy" |
      "source_analysis_json"
    >>
): ProjectRow {
  const now = new Date().toISOString();
  return {
    id: newId("prj"),
    name: input.name,
    slug: uniqueSlug(database, input.name),
    github_repository_id: null,
    github_repository_full_name: null,
    github_installation_id: null,
    github_connection_error: null,
    source_analysis_json: null,
    auto_deploy: 0,
    ...source,
    static_base_path: input.staticBasePath,
    root_directory: input.rootDirectory,
    build_type: input.buildType,
    dockerfile_path: input.dockerfilePath,
    port: input.port,
    healthcheck_path: input.healthcheckPath,
    memory_limit: config.DEPLOYMENT_MEMORY,
    cpu_limit: config.DEPLOYMENT_CPUS,
    active_deployment_id: null,
    created_at: now,
    updated_at: now
  };
}

function mutableProject(database: Database, projectId: string): ProjectRow {
  const project = database.getProjectForDeletion(projectId);
  if (!project) throw notFound("Projekt nicht gefunden");
  const deletion = database.getProjectDeletion(projectId);
  if (deletion) {
    throw conflict(
      deletion.status === "failed"
        ? "Die fehlgeschlagene Projektlöschung muss erneut versucht werden"
        : "Das Projekt wird gerade gelöscht",
      deletion.status === "failed" ? "PROJECT_DELETION_FAILED" : "PROJECT_DELETION_ACTIVE"
    );
  }
  return project;
}

function assertNoActiveDeployment(database: Database, projectId: string): void {
  const active = database.hasActiveProductionDeployment(projectId);
  if (active) {
    throw conflict(
      "Die Projektkonfiguration kann während eines laufenden Deployments nicht geändert werden",
      "DEPLOYMENT_ACTIVE"
    );
  }
}

function requireIdleProjectUpdate(
  database: Database,
  projectId: string,
  result: ReturnType<Database["updateProjectIfIdle"]>,
  conflictMessage: string
): ProjectRow {
  if (result.kind === "updated") return result.project;
  if (result.kind === "deployment_active") {
    throw conflict(
      "Die Projektkonfiguration kann während eines laufenden Deployments nicht geändert werden",
      "DEPLOYMENT_ACTIVE"
    );
  }
  mutableProject(database, projectId);
  throw conflict(conflictMessage, "PROJECT_MUTATION_CONFLICT");
}

function queueDeployment(
  database: Database,
  project: ProjectRow,
  sourceRef: string | null,
  requireMutable = false
): DeploymentRow {
  const deployment: DeploymentRow = {
    id: newId("dep"),
    project_id: project.id,
    status: "queued",
    source_ref: sourceRef,
    image_tag: null,
    previous_image_tag: null,
    internal_port: null,
    static_base_path: project.static_base_path,
    runtime_kind: null,
    runtime_description: null,
    commit_sha: null,
    commit_message: null,
    commit_author: null,
    commit_url: null,
    trigger: sourceRef?.startsWith("rollback:") ? "rollback" : "manual",
    github_delivery_id: null,
    error: null,
    started_at: null,
    finished_at: null,
    created_at: new Date().toISOString()
  };
  if (requireMutable) {
    if (!database.createDeploymentForMutableProject(deployment, project.updated_at)) {
      mutableProject(database, project.id);
      throw conflict("Projekt konnte nicht atomar in die Deployment-Warteschlange gestellt werden", "PROJECT_MUTATION_CONFLICT");
    }
  } else {
    database.createDeployment(deployment);
  }
  database.addLog(deployment.id, "system", "Deployment wurde in die Warteschlange gestellt.");
  return deployment;
}

function initialEnvironmentRows(config: AppConfig, projectId: string, variables: Array<{ key: string; value: string }>) {
  assertEnvironmentSize(variables);
  const seen = new Set<string>();
  const now = new Date().toISOString();
  return variables.map((variable) => {
    if (!validEnvironmentKey(variable.key)) throw badRequest(`Ungültiger Variablenname: ${variable.key}`, "INVALID_ENV_KEY");
    if (reservedEnvironmentKeys.has(variable.key)) throw badRequest(`${variable.key} wird von Shelter verwaltet`, "RESERVED_ENV_KEY");
    if (seen.has(variable.key)) throw badRequest(`Doppelter Variablenname: ${variable.key}`, "DUPLICATE_ENV_KEY");
    seen.add(variable.key);
    return {
      id: newId("env"),
      project_id: projectId,
      key: variable.key,
      encrypted_value: encryptString(variable.value, config.APP_SECRET),
      created_at: now,
      updated_at: now
    };
  });
}

export function assertEnvironmentSize(variables: Array<{ key: string; value: string }>): void {
  const total = variables.reduce((bytes, variable) => (
    bytes + Buffer.byteLength(variable.key, "utf8") + Buffer.byteLength(variable.value, "utf8") + 2
  ), 0);
  if (total > MAX_ENVIRONMENT_BYTES) {
    throw badRequest("Umgebungsvariablen dürfen zusammen höchstens 256 KiB groß sein", "ENVIRONMENT_TOO_LARGE");
  }
}

async function analyzeUploadedSource(archivePath: string): Promise<ProjectAnalysis | null> {
  try {
    return await analyzeZipProject(archivePath);
  } catch {
    // Upload validity is decided by the hardened upload validator. Analysis is
    // advisory metadata and must never turn an otherwise valid source into a
    // project-creation blocker.
    return null;
  }
}

export function createGitProject(config: AppConfig, database: Database, body: unknown) {
  const input = GitProjectSchema.parse(body);
  assertStaticBasePathCompatible(input.staticBasePath, input.buildType);
  const project = buildProject(config, database, input, {
    source_type: "git",
    repository_url: input.repositoryUrl,
    repository_branch: input.branch,
    source_archive: null
  });
  const environment = initialEnvironmentRows(config, project.id, input.environment);
  const deployment = database.sqlite.transaction(() => {
    database.createProject(project);
    if (environment.length > 0) database.replaceEnvironment(project.id, environment);
    return queueDeployment(database, project, input.branch);
  })();
  return { project, deployment };
}

export function applyDomainForwarding(config:AppConfig, database:Database, projectId:string, body:unknown) {
  const input = forwardingInput.parse(body);
  return database.sqlite.transaction(() => {
    const project = mutableProject(database, projectId);
    setDomainForwarding(database, project.id, input);
    reconcileRouting(config, database);
    return {ok:true};
  }).immediate();
}

export function deployCurrent(database: Database, projectId: string, body: unknown) {
  const input = DeployProjectSchema.parse(body);
  const queueCurrentSource = database.sqlite.transaction(() => {
    let project = mutableProject(database, projectId);
    const staticBasePath = input.staticBasePath === undefined ? project.static_base_path : input.staticBasePath;
    assertStaticBasePathCompatible(staticBasePath, project.build_type);
    if (database.hasActiveProductionDeployment(project.id)) {
      throw conflict("Für dieses Projekt läuft bereits ein Deployment", "DEPLOYMENT_ACTIVE");
    }
    if (input.staticBasePath !== undefined) {
      const updated = database.updateProject(project.id, { static_base_path: staticBasePath });
      if (!updated) {
        mutableProject(database, project.id);
        throw conflict("Projektstatus hat sich während der Änderung geändert", "PROJECT_MUTATION_CONFLICT");
      }
      project = updated;
    }
    const sourceRef = project.source_type === "git" ? project.repository_branch : pathBase(project.source_archive);
    return queueDeployment(database, project, sourceRef, true);
  });
  return queueCurrentSource.immediate();
}

export function replaceProductionEnvironment(config: AppConfig, database: Database, projectId: string, body: unknown) {
  const project = mutableProject(database, projectId);
  assertNoActiveDeployment(database, project.id);
  const input = z.object({
    variables: z.array(z.object({ key: z.string().min(1).max(100), value: z.string().max(65_536).optional() })).max(200)
  }).parse(body);
  const existing = new Map(database.listEnvironment(project.id).map((row) => [row.key, row]));
  const seen = new Set<string>();
  const now = new Date().toISOString();
  const effectiveValues: Array<{ key: string; value: string }> = [];
  const rows = input.variables.map((variable) => {
    if (!validEnvironmentKey(variable.key)) throw badRequest(`Ungültiger Variablenname: ${variable.key}`, "INVALID_ENV_KEY");
    if (reservedEnvironmentKeys.has(variable.key)) throw badRequest(`${variable.key} wird von Shelter verwaltet`, "RESERVED_ENV_KEY");
    if (seen.has(variable.key)) throw badRequest(`Doppelter Variablenname: ${variable.key}`, "DUPLICATE_ENV_KEY");
    seen.add(variable.key);
    const previous = existing.get(variable.key);
    if (variable.value === undefined && !previous) throw badRequest(`Wert für ${variable.key} fehlt`, "ENV_VALUE_REQUIRED");
    effectiveValues.push({
      key: variable.key,
      value: variable.value ?? decryptString((previous as NonNullable<typeof previous>).encrypted_value, config.APP_SECRET)
    });
    return {
      id: previous?.id ?? newId("env"),
      project_id: project.id,
      key: variable.key,
      encrypted_value: variable.value === undefined ? (previous as NonNullable<typeof previous>).encrypted_value : encryptString(variable.value, config.APP_SECRET),
      created_at: previous?.created_at ?? now,
      updated_at: now
    };
  });
  assertEnvironmentSize(effectiveValues);
  if (!database.replaceEnvironmentForMutableProject(project.id, rows)) {
    mutableProject(database, project.id);
    assertNoActiveDeployment(database, project.id);
    throw conflict("Projektstatus hat sich während der Änderung geändert", "PROJECT_MUTATION_CONFLICT");
  }
  return { environmentKeys: rows.map((row) => row.key) };
}

export async function addProjectDomain(
  config: AppConfig, database: Database, cloudflare: CloudflareService, externalDomains: ExternalDomains,
  projectId: string, body: unknown
) {
  const project = mutableProject(database, projectId);
  const input = z.object({
    hostname: z.string(),
    connection: z.enum(["cloudflare", "external"]).default("cloudflare"),
    zoneId: z.string().trim().min(1).max(128).optional()
  }).strict().parse(body);
  if (input.connection === "external") {
    if (input.zoneId) throw badRequest("External domains use the configured SaaS zone", "VALIDATION");
    return externalDomains.create(project.id, input.hostname);
  }
  const hostname = normalizeHostname(input.hostname);
  if (hostname === cloudflare.externalDomainSettings().cnameTarget) throw conflict("This hostname is reserved", "DOMAIN_EXISTS");
  if (database.sqlite.prepare("SELECT 1 FROM supabase_domains WHERE hostname = ?").get(hostname) || panelHostnames(database).includes(hostname)) {
    throw new HttpError(409, "PANEL_DOMAIN", "Diese Domain ist für das Shelter-Panel reserviert");
  }
  const pending = database.createOrRetryPendingDomain({
    id: newId("dom"),
    project_id: project.id,
    hostname,
    zone_id: input.zoneId ?? null,
    dns_record_id: null,
    status: "pending" as const,
    error: null,
    created_at: new Date().toISOString()
  });
  if (pending.kind === "project_unavailable") {
    mutableProject(database, project.id);
    throw conflict("Projektstatus hat sich während der Domain-Anlage geändert", "PROJECT_MUTATION_CONFLICT");
  }
  if (pending.kind === "domain_exists") {
    throw new HttpError(409, "DOMAIN_EXISTS", "Domain ist bereits einem Projekt zugeordnet");
  }

  let provisioned: { zoneId: string; recordId: string } | undefined;
  try {
    provisioned = await cloudflare.ensureDnsRecord(hostname, input.zoneId);
    if (!database.activatePendingDomain(pending.domain.id, project.id, {
      zone_id: provisioned.zoneId,
      dns_record_id: provisioned.recordId
    })) {
      // If the local state cannot commit after Cloudflare succeeded, remove
      // only the just-verified owned record instead of orphaning it.
      await cloudflare.deleteDnsRecord(provisioned.zoneId, provisioned.recordId, hostname);
      throw conflict("Domainstatus hat sich während der Einrichtung geändert", "DOMAIN_STATE_CONFLICT");
    }
  } catch (error) {
    if (error instanceof HttpError && error.code === "ZONE_MISMATCH") {
      database.deleteDomain(pending.domain.id);
      throw error;
    }
    const message = error instanceof Error ? error.message : "Cloudflare DNS konnte nicht angelegt werden";
    database.failPendingDomain(pending.domain.id, message, provisioned && {
      zone_id: provisioned.zoneId,
      dns_record_id: provisioned.recordId
    });
  }
  reconcileRouting(config, database);
  const created = database.getDomain(pending.domain.id);
  return created && { id: created.id, hostname: created.hostname, status: created.status, error: created.error };
}

export async function removeProjectDomain(
  config: AppConfig, database: Database, cloudflare: CloudflareService, externalDomains: ExternalDomains,
  projectId: string, domainId: string
) {
  const project = mutableProject(database, projectId);
  if (project.preview_deployments_enabled === 1 && project.preview_domain_id === domainId) {
    throw conflict(
      "Deaktiviere Pull-Request-Previews oder wähle zuerst eine andere Preview-Domain",
      "PREVIEW_DOMAIN_IN_USE"
    );
  }
  const externalDomain = database.getDomain(domainId);
  if (externalDomain?.project_id === project.id && externalDomain.connection === "external") {
    await externalDomains.remove(externalDomain.id);
    return { ok: true };
  }
  const claimed = database.claimDomainDeletion(projectId, domainId);
  if (claimed.kind === "project_unavailable") {
    mutableProject(database, projectId);
    throw conflict("Projektstatus hat sich während der Domain-Löschung geändert", "PROJECT_MUTATION_CONFLICT");
  }
  if (claimed.kind === "not_found") {
    throw new HttpError(404, "NOT_FOUND", "Domain nicht gefunden");
  }
  if (claimed.kind === "primary_domain") {
    throw conflict("Wähle zuerst eine andere Hauptdomain oder deaktiviere die Weiterleitung", "PRIMARY_DOMAIN_IN_USE");
  }
  if (claimed.kind === "domain_pending") {
    throw new HttpError(409, "DOMAIN_MUTATION_ACTIVE", "Die Domain wird gerade verändert");
  }
  reconcileRouting(config, database);
  try {
    await cloudflare.deleteDnsRecord(
      claimed.domain.zone_id,
      claimed.domain.dns_record_id,
      claimed.domain.hostname
    );
    database.deleteDomain(claimed.domain.id);
  } catch (error) {
    database.failPendingDomain(
      claimed.domain.id,
      error instanceof Error ? error.message : "Cloudflare DNS konnte nicht gelöscht werden"
    );
    reconcileRouting(config, database);
    throw error;
  }
  reconcileRouting(config, database);
  return { ok: true };
}

type UploadReceipt = (project: ProjectRow, deployment: DeploymentRow) => void;

export async function publishUpload(config:AppConfig,database:Database,uploads:UploadService,body:unknown, receipt?:UploadReceipt) {
    const input = UploadProjectSchema.parse(body);
    assertStaticBasePathCompatible(input.staticBasePath, input.buildType);
    const candidateUpload = uploads.consume(input.uploadId);
    const sourceAnalysis = await analyzeUploadedSource(candidateUpload.archive_path!);
    const createUploadedProject = database.sqlite.transaction(() => {
      // Keep consuming the upload and creating its project in one database
      // transaction so cleanup cannot remove the archive in between.
      const upload = uploads.consume(input.uploadId);
      const attached = database.sqlite.prepare("SELECT id FROM projects WHERE source_archive = ? LIMIT 1")
        .get(upload.archive_path) as { id: string } | undefined;
      if (attached) throw conflict("Dieser Upload ist bereits einem Projekt zugeordnet", "UPLOAD_ALREADY_ATTACHED");
      const project = buildProject(config, database, input, {
        source_type: "upload",
        repository_url: null,
        repository_branch: null,
        source_archive: upload.archive_path,
        source_analysis_json: sourceAnalysis ? JSON.stringify(sourceAnalysis) : null
      });
      if (input.runtimeProfile) {
        assertInferenceCapacity(config, database);
        project.memory_limit = "4g";
        project.cpu_limit = "2";
      }
      const environment = initialEnvironmentRows(config, project.id, input.environment);
      database.createProject(project);
      if (environment.length > 0) database.replaceEnvironment(project.id, environment);
      const deployment=queueDeployment(database,project,input.uploadId);
      receipt?.(project,deployment);
      return {project,deployment};
    });
    return createUploadedProject.immediate();
}

export async function replaceUploadedSource(database:Database,uploads:UploadService,projectId:string,body:unknown, receipt?:UploadReceipt,check?:()=>void) {
    const input = ReplaceUploadSourceSchema.parse(body);
    const candidateUpload = uploads.consume(input.uploadId);
    const sourceAnalysis = await analyzeUploadedSource(candidateUpload.archive_path!);
    const replaceSource = database.sqlite.transaction(() => {
      check?.();
      const project = mutableProject(database, projectId);
      if (project.source_type !== "upload") {
        throw badRequest("Quelldateien können nur bei direkt hochgeladenen Projekten ersetzt werden", "SOURCE_TYPE_MISMATCH");
      }

      const staticBasePath = input.staticBasePath === undefined ? project.static_base_path : input.staticBasePath;
      assertStaticBasePathCompatible(staticBasePath, project.build_type);
      const upload = uploads.consume(input.uploadId);
      const existingDeployment = project.source_archive === upload.archive_path && project.static_base_path === staticBasePath
        ? database.findDeploymentBySourceSnapshot(project.id, input.uploadId, staticBasePath)
        : undefined;
      if (existingDeployment) return { project, deployment: existingDeployment };

      if (database.listDeployments(project.id, 20).some((deployment) => ["queued", "preparing", "building", "checking", "switching"].includes(deployment.status))) {
        throw conflict("Für dieses Projekt läuft bereits ein Deployment", "DEPLOYMENT_ACTIVE");
      }

      const attached = database.sqlite.prepare("SELECT id FROM projects WHERE source_archive = ? AND id != ? LIMIT 1")
        .get(upload.archive_path, project.id) as { id: string } | undefined;
      if (attached) throw conflict("Dieser Upload ist bereits einem anderen Projekt zugeordnet", "UPLOAD_ALREADY_ATTACHED");

      const updated = database.updateProject(project.id, {
        source_archive: upload.archive_path,
        static_base_path: staticBasePath,
        source_analysis_json: sourceAnalysis ? JSON.stringify(sourceAnalysis) : null
      });
      if (!updated) {
        mutableProject(database, project.id);
        throw conflict("Projektstatus hat sich während der Änderung geändert", "PROJECT_MUTATION_CONFLICT");
      }
      const deployment = queueDeployment(database, updated, input.uploadId, true);
      receipt?.(updated,deployment);
      return { project: updated, deployment };
    });

    return replaceSource.immediate();
}

// Pins are private panel preferences. They do not change a project's timestamp or permissions.
const pinsKey = (userId: string) => `workspace.pins.${userId}`;

function projectPins(database: Database, userId: string, projects: ProjectRow[]): string[] {
  const raw = database.getSetting(pinsKey(userId));
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const visible = new Set(projects.map(project => project.id));
  return [...new Set(value.filter((id): id is string => typeof id === "string" && visible.has(id)))];
}

export function registerProjectRoutes(
  app: FastifyInstance,
  config: AppConfig,
  database: Database,
  uploads: UploadService,
  cloudflare: CloudflareService,
  github: GitHubService,
  externalDomains: ExternalDomains,
  projectDeletion: ProjectDeletionService
): void {
  database.recoverPendingDomains();

  app.get("/api/overview", { preHandler: requireScopedAuth("projects:read") }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const cloudflareState = cloudflare.state();
    const projects = database.listProjects();
    const deletions = new Map(projects.map((project) => [project.id, database.getProjectDeletion(project.id)]));
    const deployments = projects.flatMap((project) => database.listDeployments(project.id, 10));
    const latestByProject = new Map<string, DeploymentRow>();
    for (const deployment of [...deployments].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
      if (!latestByProject.has(deployment.project_id)) latestByProject.set(deployment.project_id, deployment);
    }
    const heartbeat = database.getSetting("worker.heartbeat");
    const workerOnline = isWorkerOnline(heartbeat);
    return {
      ...(request.auth?.kind === "session" ? { pinnedProjectIds: projectPins(database, request.auth.user.id, projects) } : {}),
      stats: {
        projects: projects.length,
        deployments: deployments.length,
        running: projects.filter((project) => project.active_deployment_id && !deletions.get(project.id)).length,
        deploying: [...latestByProject.values()].filter((deployment) => ["queued", "preparing", "building", "checking", "switching"].includes(deployment.status)).length,
        failed: projects.filter((project) => (
          deletions.get(project.id)?.status === "failed" || latestByProject.get(project.id)?.status === "failed"
        )).length,
        domains: database.listDomains().length
      },
      projects: projects.map((project) => presentApiProject(config,
        project,
        database.listDomains(project.id),
        projectDeployments(database, project, 1),
        undefined,
        deletions.get(project.id)
      )),
      recentDeployments: deployments
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 8)
        .map((deployment) => ({
          ...presentDeployment(deployment),
          projectName: projects.find((project) => project.id === deployment.project_id)?.name ?? "Unbekanntes Projekt"
        })),
      system: {
        workerOnline,
        tunnelConfigured: cloudflareState.configured,
        accessProtection: cloudflareState.accessProtection
      }
    };
  });

  app.get("/api/projects", { preHandler: allowAgentRead(database, "catalog") }, async (request) => ({
    projects: visibleProjects(database, request).map((project) => visibleProject(request, presentApiProject(config,
      project,
      database.listDomains(project.id),
      projectDeployments(database, project, 1),
      undefined,
      database.getProjectDeletion(project.id)
    )))
  }));

  app.post<{ Body: unknown }>("/api/projects/analyze", {
    preHandler: allowAgentRead(database, "analysis"),
    bodyLimit: 4 * 1024 * 1024,
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    // Do not throw Zod's raw parser error here: its production core error is
    // intentionally not guaranteed to extend Error, while Fastify only sends
    // Error instances through the configured application error handler.
    const parsed = ProjectAnalysisRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      throw badRequest("Die Angaben für die Projektanalyse sind ungültig", "VALIDATION");
    }
    const input = parsed.data;
    reply.header("cache-control", "no-store");
    return { analysis: analyzeProjectFiles(input.files) };
  });

  app.get<{ Params: { id: string } }>("/api/projects/:id", { preHandler: allowAgentRead(database, "project") }, async (request, reply) => {
    const project = database.getProject(request.params.id);
    if (!project) return reply.code(404).send({ error: "Projekt nicht gefunden", code: "NOT_FOUND" });
    return {
      project: visibleProject(request, presentApiProject(config,
        project,
        database.listDomains(project.id),
        projectDeployments(database, project, 50),
        database.listEnvironment(project.id).map((entry) => entry.key),
        database.getProjectDeletion(project.id)
      ))
    };
  });

  app.put<{ Params: { id: string }; Body: unknown }>("/api/projects/:id/pin", {
    preHandler: requireSessionMutationAuth, bodyLimit: 1024
  }, async (request, reply) => {
    const { user } = sessionAuthentication(request);
    const { pinned } = z.object({ pinned: z.boolean() }).strict().parse(request.body);
    reply.header("cache-control", "no-store");
    return database.sqlite.transaction(() => {
      const projects = database.listProjects();
      const id = request.params.id;
      if (!projects.some(project => project.id === id)) throw notFound("Projekt nicht gefunden");
      const ids = projectPins(database, user.id, projects);
      if (ids.includes(id) === pinned) return { pinnedProjectIds: ids };
      const pinnedProjectIds = pinned ? [id, ...ids] : ids.filter(existing => existing !== id);
      if (pinnedProjectIds.length) database.setSetting(pinsKey(user.id), JSON.stringify(pinnedProjectIds));
      else database.deleteSetting(pinsKey(user.id));
      return { pinnedProjectIds };
    }).immediate();
  });

  app.get<{ Params: { id: string } }>("/api/projects/:id/resources", { preHandler: requireSessionAuth }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    return projectResources(config, database, mutableProject(database, request.params.id));
  });

  app.get<{ Params: { id: string } }>("/api/projects/:id/preview", { preHandler: requireScopedAuth("projects:read") }, async (request, reply) => {
    const project = database.getProject(request.params.id);
    if (!project) return reply.code(404).send({ error: "Projekt nicht gefunden", code: "NOT_FOUND" });
    const preview = projectPreviewState(config, project.id, project.active_deployment_id);
    if (preview?.status !== "ready") {
      return reply.code(404).send({
        error: preview?.status === "unavailable"
          ? "Für dieses Projekt ist keine visuelle Vorschau verfügbar"
          : "Die Projektvorschau wird noch erzeugt",
        code: preview?.status === "unavailable" ? "PREVIEW_UNAVAILABLE" : "PREVIEW_PENDING"
      });
    }
    const imagePath = projectPreviewImagePath(config, project.id);
    try {
      const stat = await fs.promises.stat(imagePath);
      if (!stat.isFile() || stat.size > MAX_PROJECT_PREVIEW_BYTES) throw new Error("not a bounded preview file");
      reply.type("image/png");
      reply.header("cache-control", "private, max-age=300");
      reply.header("last-modified", stat.mtime.toUTCString());
      reply.header("content-length", String(stat.size));
      return reply.send(fs.createReadStream(imagePath));
    } catch {
      return reply.code(404).send({ error: "Die Projektvorschau wird noch erzeugt", code: "PREVIEW_PENDING" });
    }
  });

  app.post<{ Body: unknown }>("/api/projects/git", { preHandler: requireScopedMutation("projects:write") }, async (request, reply) => {
    const { project, deployment } = createGitProject(config, database, request.body);
    await reply.code(201).send({ project: presentApiProject(config, project, [], [deployment]), deployment: presentDeployment(deployment) });
  });

  app.post<{ Body: unknown }>("/api/projects/github", { preHandler: requireSessionMutationAuth }, async (request, reply) => {
    const input = GitHubProjectSchema.parse(request.body);
    assertStaticBasePathCompatible(input.staticBasePath, input.buildType);
    const resolved = await github.resolveRepository(input.installationId, input.repositoryId, input.branch);
    const sourceAnalysis = await github.analyzeRepository(
      input.installationId,
      input.repositoryId,
      input.branch,
      resolved
    ).catch(() => null);
    const project = buildProject(config, database, input, {
      source_type: "git",
      repository_url: resolved.repository.cloneUrl,
      repository_branch: input.branch,
      source_archive: null,
      github_repository_id: resolved.repository.id,
      github_repository_full_name: resolved.repository.fullName,
      github_installation_id: input.installationId,
      github_connection_error: null,
      source_analysis_json: sourceAnalysis ? JSON.stringify(sourceAnalysis) : null,
      auto_deploy: input.autoDeploy ? 1 : 0
    });
    const environment = initialEnvironmentRows(config, project.id, input.environment);
    const deployment = database.sqlite.transaction(() => {
      database.createProject(project);
      if (environment.length > 0) database.replaceEnvironment(project.id, environment);
      return queueDeployment(database, project, input.branch);
    })();
    await reply.code(201).send({
      project: presentApiProject(config, project, [], [deployment]),
      deployment: presentDeployment(deployment)
    });
  });

  app.post<{ Body: unknown }>("/api/projects/upload", { preHandler: requireScopedMutation("uploads:write") }, async (request, reply) => {
    const input = UploadProjectSchema.parse(request.body);
    if (input.runtimeProfile) {
      if (request.auth?.kind !== "session") throw new HttpError(403, "SESSION_REQUIRED", "Browser session required");
      if (input.buildType !== "dockerfile") throw badRequest("Dockerfile required", "INVALID_RUNTIME_PROFILE");
    }
    const {project,deployment} = await publishUpload(config,database,uploads,input);
    await reply.code(201).send({ project: presentApiProject(config, project, [], [deployment]), deployment: presentDeployment(deployment) });
  });

  app.put<{ Params: { id: string }; Body: unknown }>("/api/projects/:id/source", { preHandler: requireScopedMutation("uploads:write") }, async (request, reply) => {
    const result=await replaceUploadedSource(database,uploads,request.params.id,request.body);
    await reply.code(202).send({
      project: presentApiProject(config,
        result.project,
        database.listDomains(result.project.id),
        database.listDeployments(result.project.id, 50),
        database.listEnvironment(result.project.id).map((entry) => entry.key)
      ),
      deployment: presentDeployment(result.deployment)
    });
  });

  app.delete<{ Params: { id: string }; Body: unknown }>("/api/projects/:id", { preHandler: requireScopedMutation("projects:write") }, async (request, reply) => {
    const input = z.object({ confirmation: z.string().max(80) }).parse(request.body);
    const deletion = await projectDeletion.request(request.params.id, input.confirmation);
    await reply.code(202).send({ ok: true, status: deletion.status });
  });

  app.patch<{ Params: { id: string }; Body: unknown }>("/api/projects/:id", { preHandler: requireScopedMutation("projects:write") }, async (request, reply) => {
    const current = mutableProject(database, request.params.id);
    const input = UpdateProjectSchema.parse(request.body);
    if ((input.repositoryUrl !== undefined || input.repositoryBranch !== undefined) && current.source_type !== "git") {
      throw badRequest("Repository-Einstellungen können nur bei Git-Projekten geändert werden", "SOURCE_TYPE_MISMATCH");
    }
    if (input.repositoryUrl !== undefined && current.github_repository_id) {
      throw badRequest(
        "Ein mit GitHub verbundenes Repository muss zuerst von GitHub getrennt werden",
        "GITHUB_PROJECT_LINKED"
      );
    }
    if (input.autoDeploy !== undefined && !current.github_repository_id) {
      throw badRequest("Auto-Deploy ist nur für ein verbundenes GitHub-Repository verfügbar", "GITHUB_PROJECT_NOT_LINKED");
    }
    if (
      input.repositoryBranch !== undefined &&
      current.github_installation_id &&
      current.github_repository_id
    ) {
      await github.resolveRepository(
        current.github_installation_id,
        current.github_repository_id,
        input.repositoryBranch
      );
    }
    assertStaticBasePathCompatible(
      input.staticBasePath === undefined ? current.static_base_path : input.staticBasePath,
      input.buildType ?? current.build_type
    );
    const changesDeploymentConfiguration = Object.keys(input).some((key) => key !== "name");
    if (changesDeploymentConfiguration) assertNoActiveDeployment(database, current.id);
    const resourceCapacity = projectResources(config, database, current).capacity;
    const memory = input.memoryLimit === undefined ? null : parseDockerMemoryBytes(input.memoryLimit);
    const cpu = input.cpuLimit === undefined ? null : Number(input.cpuLimit);
    // Preserve existing installations and permit reductions even after a VPS downsizing.
    const memoryCeiling = resourceCapacity?.memory.totalBytes ?? 64 * 1024 ** 3;
    const cpuCeiling = resourceCapacity?.cpu.totalCores ?? 64;
    if ((memory !== null && memory > Math.max(memoryCeiling, parseDockerMemoryBytes(current.memory_limit)))
      || (cpu !== null && cpu > Math.max(cpuCeiling, Number(current.cpu_limit)))) {
      throw badRequest("Resource limit exceeds the server capacity", resourceCapacity ? "PROJECT_RESOURCE_CAPACITY_EXCEEDED" : "PROJECT_RESOURCE_CAPACITY_UNAVAILABLE");
    }
    const updates: Parameters<Database["updateProject"]>[1] = {};
    if (input.name !== undefined) updates.name = input.name;
    if (input.repositoryUrl !== undefined) updates.repository_url = input.repositoryUrl;
    if (input.repositoryBranch !== undefined) {
      updates.repository_branch = input.repositoryBranch;
      if (current.github_repository_id) updates.github_connection_error = null;
    }
    if (input.autoDeploy !== undefined) updates.auto_deploy = input.autoDeploy ? 1 : 0;
    if (input.rootDirectory !== undefined) updates.root_directory = input.rootDirectory;
    if (input.buildType !== undefined) updates.build_type = input.buildType;
    if (input.dockerfilePath !== undefined) updates.dockerfile_path = input.dockerfilePath;
    if (input.port !== undefined) updates.port = input.port;
    if (input.healthcheckPath !== undefined) updates.healthcheck_path = input.healthcheckPath;
    if (input.staticBasePath !== undefined) updates.static_base_path = input.staticBasePath;
    if (input.memoryLimit !== undefined) updates.memory_limit = input.memoryLimit;
    if (input.cpuLimit !== undefined) updates.cpu_limit = input.cpuLimit;
    const project = changesDeploymentConfiguration
      ? requireIdleProjectUpdate(
          database,
          current.id,
          database.updateProjectIfIdle(current.id, current.updated_at, updates, {
            clearPendingGithubPush: input.repositoryBranch !== undefined || input.autoDeploy === false
          }),
          "Projektstatus hat sich während der Änderung geändert"
        )
      : database.updateProject(current.id, updates);
    if (!project) {
      mutableProject(database, current.id);
      throw conflict("Projektstatus hat sich während der Änderung geändert", "PROJECT_MUTATION_CONFLICT");
    }
    if (
      input.repositoryBranch !== undefined
      && input.repositoryBranch !== current.repository_branch
    ) {
      for (const preview of database.listPullRequestPreviews(project.id)) {
        if (preview.status !== "closed") database.requestPullRequestPreviewClose(project.id, preview.id);
      }
      reconcileRouting(config, database);
    }
    return { project: presentApiProject(config, project, database.listDomains(current.id), database.listDeployments(current.id)) };
  });

  app.put<{ Params: { id: string }; Body: unknown }>("/api/projects/:id/github", { preHandler: requireSessionMutationAuth }, async (request) => {
    const current = mutableProject(database, request.params.id);
    if (current.source_type !== "git") {
      throw badRequest("Nur Git-Projekte können mit GitHub verbunden werden", "SOURCE_TYPE_MISMATCH");
    }
    assertNoActiveDeployment(database, current.id);
    const input = GitHubLinkSchema.parse(request.body);
    const resolved = await github.resolveRepository(input.installationId, input.repositoryId, input.branch);
    const sourceAnalysis = await github.analyzeRepository(
      input.installationId,
      input.repositoryId,
      input.branch,
      resolved
    ).catch(() => null);
    const project = requireIdleProjectUpdate(
      database,
      current.id,
      database.updateProjectIfIdle(current.id, current.updated_at, {
        repository_url: resolved.repository.cloneUrl,
        repository_branch: input.branch,
        github_repository_id: resolved.repository.id,
        github_repository_full_name: resolved.repository.fullName,
        github_installation_id: input.installationId,
        github_connection_error: null,
        source_analysis_json: sourceAnalysis ? JSON.stringify(sourceAnalysis) : null,
        auto_deploy: input.autoDeploy ? 1 : 0,
        preview_deployments_enabled: 0,
        preview_domain_id: null,
        preview_domain_suffix: null
      }, { clearPendingGithubPush: true }),
      "Projektstatus hat sich während der GitHub-Verknüpfung geändert"
    );
    for (const preview of database.listPullRequestPreviews(project.id)) {
      if (preview.status !== "closed") database.requestPullRequestPreviewClose(project.id, preview.id);
    }
    reconcileRouting(config, database);
    return {
      project: presentApiProject(config,
        project,
        database.listDomains(project.id),
        database.listDeployments(project.id, 50),
        database.listEnvironment(project.id).map((entry) => entry.key)
      )
    };
  });

  app.delete<{ Params: { id: string } }>("/api/projects/:id/github", { preHandler: requireSessionMutationAuth }, async (request) => {
    const current = mutableProject(database, request.params.id);
    if (current.source_type !== "git" || !current.github_repository_id) {
      throw badRequest("Dieses Projekt ist nicht mit GitHub verbunden", "GITHUB_PROJECT_NOT_LINKED");
    }
    assertNoActiveDeployment(database, current.id);
    const project = requireIdleProjectUpdate(
      database,
      current.id,
      database.updateProjectIfIdle(current.id, current.updated_at, {
        github_repository_id: null,
        github_repository_full_name: null,
        github_installation_id: null,
        github_connection_error: null,
        auto_deploy: 0,
        preview_deployments_enabled: 0,
        preview_domain_id: null,
        preview_domain_suffix: null
      }, { clearPendingGithubPush: true }),
      "Projektstatus hat sich während der GitHub-Trennung geändert"
    );
    for (const preview of database.listPullRequestPreviews(project.id)) {
      if (preview.status !== "closed") database.requestPullRequestPreviewClose(project.id, preview.id);
    }
    reconcileRouting(config, database);
    return {
      project: presentApiProject(config,
        project,
        database.listDomains(project.id),
        database.listDeployments(project.id, 50),
        database.listEnvironment(project.id).map((entry) => entry.key)
      )
    };
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/projects/:id/deploy", { preHandler: requireScopedMutation("deployments:write") }, async (request, reply) => {
    const deployment = deployCurrent(database, request.params.id, request.body);
    await reply.code(202).send({ deployment: presentDeployment(deployment) });
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/projects/:id/rollback", { preHandler: requireScopedMutation("deployments:write") }, async (request, reply) => {
    const project = mutableProject(database, request.params.id);
    const input = z.object({ deploymentId: z.string(),revision:z.string().regex(/^[a-f0-9]{64}$/).optional() }).parse(request.body);
    const result = queueReviewedRollback(database,project.id,input.deploymentId,input.revision);
    if (result.kind === "invalid_target") {
      return reply.code(400).send({ error: "Deployment ist nicht für einen Rollback verfügbar", code: "INVALID_ROLLBACK" });
    }
    if (result.kind === "deployment_active") {
      return reply.code(409).send({ error: "Für dieses Projekt läuft bereits ein Deployment", code: "DEPLOYMENT_ACTIVE" });
    }
    if (result.kind === "project_unavailable") {
      return reply.code(409).send({ error: "Projekt ist derzeit nicht für einen Rollback verfügbar", code: "PROJECT_UNAVAILABLE" });
    }
    await reply.code(202).send({ deployment: presentDeployment(result.deployment) });
  });

  app.put<{ Params: { id: string }; Body: unknown }>("/api/projects/:id/environment", { preHandler: requireScopedMutation("environment:write") }, async (request, reply) => {
    return replaceProductionEnvironment(config, database, request.params.id, request.body);
  });

  app.put<{ Params: { id: string } }>("/api/projects/:id/domain-forwarding", {
    preHandler: requireSessionMutationAuth,
    bodyLimit: 256 * 1024,
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    return applyDomainForwarding(config,database,request.params.id,request.body);
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/projects/:id/domains", { preHandler: requireScopedMutation("domains:write") }, async (request, reply) => {
    const domain = await addProjectDomain(config, database, cloudflare, externalDomains, request.params.id, request.body);
    reply.header("cache-control", "no-store");
    await reply.code(domain?.status === "active" && !("external" in domain) ? 201 : 202).send({ domain });
  });

  app.delete<{ Params: { id: string; domainId: string } }>("/api/projects/:id/domains/:domainId", { preHandler: requireScopedMutation("domains:write") }, async (request, reply) => {
    return removeProjectDomain(config, database, cloudflare, externalDomains, request.params.id, request.params.domainId);
  });

  app.put<{ Params: { id: string; domainId: string }; Body: unknown }>(
    "/api/projects/:id/domains/:domainId/access",
    { preHandler: requireScopedMutation("domains:write") },
    async (request, reply) => {
      mutableProject(database, request.params.id);
      const domain = database.getDomain(request.params.domainId);
      if (!domain || domain.project_id !== request.params.id) {
        return reply.code(404).send({ error: "Domain nicht gefunden", code: "NOT_FOUND" });
      }
      if (domain.status !== "active") {
        throw conflict("Die Domain muss aktiv sein, bevor der Zugriff konfiguriert wird", "DOMAIN_NOT_ACTIVE");
      }
      const input = z.object({
        passwordProtectionEnabled: z.boolean(),
        password: z.string().min(8).max(256).optional(),
        accessSessionTtlHours: z.number().int().min(1).max(720),
        seoIndexing: z.boolean()
      }).strict().parse(request.body);
      if (input.passwordProtectionEnabled && !input.password && !domain.password_hash) {
        throw badRequest("Lege zuerst ein Passwort mit mindestens 8 Zeichen fest", "SITE_PASSWORD_REQUIRED");
      }
      const passwordHash = input.password
        ? await hashPassword(input.password)
        : domain.password_hash ?? null;
      const protectionChanged = input.passwordProtectionEnabled !== (domain.password_protection_enabled === 1);
      const ttlChanged = input.accessSessionTtlHours !== (domain.access_session_ttl_hours ?? 168);
      const updated = database.updateDomainAccess(domain.id, domain.project_id, {
        password_protection_enabled: input.passwordProtectionEnabled ? 1 : 0,
        password_hash: passwordHash,
        access_session_ttl_hours: input.accessSessionTtlHours,
        seo_indexing: input.passwordProtectionEnabled ? 0 : input.seoIndexing ? 1 : 0
      }, protectionChanged || ttlChanged || Boolean(input.password));
      if (!updated) throw conflict("Domainstatus hat sich während der Änderung verändert", "DOMAIN_STATE_CONFLICT");
      reconcileRouting(config, database);
      return {
        domain: {
          id: updated.id,
          hostname: updated.hostname,
          status: updated.status,
          error: updated.error,
          passwordProtectionEnabled: updated.password_protection_enabled === 1,
          passwordConfigured: Boolean(updated.password_hash),
          accessSessionTtlHours: updated.access_session_ttl_hours ?? 168,
          seoIndexing: updated.password_protection_enabled === 1 ? false : updated.seo_indexing === 1
        }
      };
    }
  );

  app.post<{ Params: { id: string; domainId: string } }>(
    "/api/projects/:id/domains/:domainId/access/revoke",
    { preHandler: requireScopedMutation("domains:write") },
    async (request, reply) => {
      mutableProject(database, request.params.id);
      const updated = database.revokeDomainAccessSessions(request.params.domainId, request.params.id);
      if (!updated) return reply.code(404).send({ error: "Domain nicht gefunden", code: "NOT_FOUND" });
      return { ok: true };
    }
  );
}

function pathBase(value: string | null): string | null {
  if (!value) return null;
  const parts = value.replaceAll("\\", "/").split("/");
  return parts.at(-2) ?? parts.at(-1) ?? null;
}
