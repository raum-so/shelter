import type { FastifyRequest } from "fastify";
import type { Database } from "../lib/database.js";
import { HttpError } from "../lib/errors.js";
import type { ApiTokenAuthentication } from "../types/fastify.js";
import { agentScopes, type AgentScope, type ApiTokenScope } from "../types/models.js";

export function agentOnly(request: FastifyRequest, scope: AgentScope = "agent:read"): ApiTokenAuthentication {
  const auth = request.auth;
  if (!auth) throw new HttpError(401, "UNAUTHORIZED", "Sign in with an agent token.");
  if (auth.kind !== "apiToken" || !auth.scopes.includes("agent:read") || !auth.scopes.includes(scope)) {
    throw new HttpError(403, "INSUFFICIENT_SCOPE", "An agent grant is required.");
  }
  return auth;
}

export function isAgent(request: FastifyRequest): boolean {
  return request.auth?.kind === "apiToken" && request.auth.scopes.includes("agent:read");
}

export function validAgentScopes(scopes: ApiTokenScope[]) {
  const count = scopes.filter(scope => (agentScopes as readonly string[]).includes(scope)).length;
  return count === 0 || (count === scopes.length && scopes.includes("agent:read"));
}

export function agentResourcePolicy(db: Database, tokenId: string) {
  const policy = db.sqlite.prepare("SELECT all_projects, all_instances FROM agent_resource_policies WHERE token_id=?")
    .get(tokenId) as { all_projects: number; all_instances: number } | undefined;
  return { allProjects: policy?.all_projects === 1, allInstances: policy?.all_instances === 1 };
}

export function agentResources(db: Database, tokenId: string) {
  const projectIds = db.sqlite.prepare("SELECT project_id FROM agent_projects WHERE token_id=? ORDER BY project_id")
    .pluck().all(tokenId) as string[];
  const instanceIds = db.sqlite.prepare("SELECT instance_id FROM agent_instances WHERE token_id=? ORDER BY instance_id")
    .pluck().all(tokenId) as string[];
  return { projectIds, instanceIds, ...agentResourcePolicy(db, tokenId) };
}

export function assertProjectGrant(db: Database, tokenId: string, projectId: string) {
  if (!agentResourcePolicy(db, tokenId).allProjects &&
      !db.sqlite.prepare("SELECT 1 FROM agent_projects WHERE token_id=? AND project_id=?").get(tokenId, projectId)) {
    throw new HttpError(403, "INSUFFICIENT_SCOPE", "This project is outside the agent grant.");
  }
}

export function assertInstanceGrant(db: Database, tokenId: string, instanceId: string) {
  if (!agentResourcePolicy(db, tokenId).allInstances &&
      !db.sqlite.prepare("SELECT 1 FROM agent_instances WHERE token_id=? AND instance_id=?").get(tokenId, instanceId)) {
    throw new HttpError(403, "INSUFFICIENT_SCOPE", "This instance is outside the agent grant.");
  }
}
