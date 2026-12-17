import { stripVTControlCharacters } from "node:util";
import type { FastifyRequest, FastifyReply } from "fastify";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { HttpError } from "../lib/errors.js";
import { decryptString } from "../lib/security.js";
import type { PublicDeployment, PublicProject } from "../types/models.js";
import { agentOnly, agentResources, assertProjectGrant, isAgent } from "./agent-access.js";
import { requireScopedAuth } from "./auth.js";
import { redactRuntimeLog } from "./project-observability.js";

// Opt in at each individual route. Legacy project/domain tokens keep their
// existing checks. Never grant a new agent the installation-wide projects:read.
export function allowAgentRead(db: Database, target: "catalog" | "analysis" | "project" | "deployment") {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!isAgent(request)) return requireScopedAuth("projects:read")(request, reply);
    reply.header("cache-control", "no-store");
    const { apiTokenId } = agentOnly(request);
    const { id } = request.params as { id: string };
    if (target === "project") assertProjectGrant(db, apiTokenId, id);
    if (target === "deployment") {
      const row = db.getDeployment(id);
      if (!row) throw new HttpError(403, "INSUFFICIENT_SCOPE", "Deployment outside grant.");
      assertProjectGrant(db, apiTokenId, row.project_id);
    }
  };
}

export function visibleProjects(db: Database, request: FastifyRequest) {
  if (!isAgent(request)) return db.listProjects();
  const { projectIds, allProjects } = agentResources(db, agentOnly(request).apiTokenId);
  if (allProjects) return db.listProjects();
  const ids = new Set(projectIds);
  return db.listProjects().filter(row => ids.has(row.id));
}

export function agentDeployment(row: PublicDeployment) {
  const { id, projectId, sourceRef, status, failureKind, rollbackStatus, rollbackDeploymentId,
    commitSha, trigger, scope, pullRequestPreviewId, cancelRequestedAt, createdAt, startedAt, finishedAt, durationSeconds, runtimeKind, internalPort } = row;
  return { id, projectId, sourceRef, status, failureKind, rollbackStatus, rollbackDeploymentId,
    commitSha, trigger, scope, pullRequestPreviewId, cancelRequestedAt, createdAt, startedAt, finishedAt, durationSeconds, runtimeKind, internalPort };
}

export function visibleProject(request: FastifyRequest, row: PublicProject) {
  if (!isAgent(request)) return row;
  const { id, name, slug, status, sourceType, repositoryUrl, repositoryBranch, rootDirectory, buildType, port,
    githubRepositoryFullName, activeDeploymentId, environmentKeys, previewDeploymentsEnabled, autoDeploy, updatedAt,
    dockerfilePath, staticBasePath, memoryLimit, cpuLimit } = row;
  return {
    id, name, slug, status, sourceType, repositoryUrl, repositoryBranch, rootDirectory, buildType, port,
    githubRepositoryFullName, activeDeploymentId, environmentKeys, previewDeploymentsEnabled, autoDeploy, updatedAt,
    dockerfilePath, staticBasePath, memoryLimit, cpuLimit,
    healthcheckPath: row.healthcheckPath.split(/[?#]/, 1)[0],
    requiredEnvironmentKeys: row.sourceAnalysis?.applications.find(app => app.rootDirectory === rootDirectory)?.environmentKeys,
    domains: row.domains?.map(({ id, hostname, connection, status }) => ({ id, hostname, connection, status })),
    deployments: row.deployments?.map(agentDeployment),
    currentDeployment: row.currentDeployment ? agentDeployment(row.currentDeployment) : null
  };
}

export function cleanAgentLogs(
  db: Database, config: AppConfig, projectId: string,
  logs: { id: number; stream: string; message: string; created_at?: string; source_timestamp?: string }[]
) {
  if (!logs.length) return [];
  const plainText = (value: string) => stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}]/gu, " ");
  const values = [...db.listEnvironment(projectId), ...db.listPreviewEnvironment(projectId)]
    .map(row => decryptString(row.encrypted_value, config.APP_SECRET));
  // Protect the API from adversarial multiline inputs and excessive regex
  // compilation. If we cannot mask safely, suppress the log excerpt.
  const suppress = values.some(value => value.length > 4096) || values.join("\n").split("\n", 1025).length > 1024;
  // Match the exact representation sent to the agent, including after
  // stripping terminal codes. Keep original values to mask multiline fragments.
  const masks = suppress ? [] : [...values, ...values.map(plainText)];
  return logs.map(row => {
    const line = plainText(row.message);
    // Drop entire suspect lines, including wrapped private key data. Mask before truncation.
    const sensitive = /(?:authorization|cookie|password|passwd|secret|(?:api|private|access)[_-]?key|token)["'\s]*[:=]|(?:bearer|basic)\s+\S+|gh[pousr]_|github_pat_|eyJ[\w-]+\.[\w-]+\.[\w-]+|shelter_pat_|-----[A-Z ]*PRIVATE KEY|:\/\/[^/\s]+:[^/\s]+@|[A-Za-z0-9+/_-]{48,}/i;
    const message = suppress || sensitive.test(line) ? "[REDACTED]" : redactRuntimeLog(line, masks).slice(0, 1000);
    return { id: row.id, stream: row.stream, message, createdAt: row.created_at ?? row.source_timestamp };
  });
}
