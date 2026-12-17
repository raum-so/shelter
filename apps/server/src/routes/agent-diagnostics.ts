import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { notFound } from "../lib/errors.js";
import type { ExternalDomains } from "../services/external-domains.js";
import { agentOnly, agentResources, assertInstanceGrant, assertProjectGrant } from "../services/agent-access.js";
import { cleanAgentLogs } from "../services/agent-read.js";
import { SupabaseStore } from "../services/supabase-store.js";

export function registerAgentDiagnostics(app: FastifyInstance, config: AppConfig, db: Database, external: ExternalDomains) {
  const bounded = { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };
  app.get("/api/agents/host", bounded, async (request, reply) => {
    agentOnly(request, "agent:host");
    reply.header("cache-control", "no-store");
    const row = db.latestServerMetricSample();
    return { sample: row ? {
      sampledAt: row.sampled_at, cpuPercent: row.cpu_usage_percent, memoryPercent: row.memory_usage_percent,
      storagePercent: row.storage_usage_percent, storageAvailableBytes: row.storage_available_bytes,
      dockerAvailable: row.docker_available === 1
    } : null };
  });

  app.get<{ Params: { id: string } }>("/api/agents/projects/:id/runtime", bounded, async (request, reply) => {
    const { apiTokenId } = agentOnly(request, "agent:runtime");
    reply.header("cache-control", "no-store");
    const { id } = request.params;
    assertProjectGrant(db, apiTokenId, id);
    const project = db.getProject(id);
    if (!project) throw notFound("Unknown project.");
    const { limit, after } = z.object({
      limit: z.coerce.number().int().min(1).max(100).default(40),
      after: z.coerce.number().int().nonnegative().optional()
    }).strict().parse(request.query);
    const deploymentId = project.active_deployment_id;
    const sample = db.latestProjectMetricSample(id);
    const logs = !deploymentId ? [] : after === undefined
      ? db.latestRuntimeLogs(id, deploymentId, limit) : db.listRuntimeLogs(id, deploymentId, after, limit);
    return {
      deploymentId,
      sample: sample?.deployment_id === deploymentId ? sample : null,
      logs: cleanAgentLogs(db, config, id, logs)
    };
  });

  app.get<{ Params: { id: string } }>("/api/agents/projects/:id/domains", bounded, async (request, reply) => {
    const { apiTokenId } = agentOnly(request);
    reply.header("cache-control", "no-store");
    assertProjectGrant(db, apiTokenId, request.params.id);
    return { domains: db.listDomains(request.params.id).map(row => {
      const { id, hostname, status, connection, external: state } = external.present(row);
      return { id, hostname, status, connection, phase: state?.phase, tlsStatus: state?.tlsStatus, dnsReady: state?.dnsReady,
        ownershipVerified: state?.ownershipVerified, records: state?.records };
    }) };
  });

  const store = new SupabaseStore(db);
  app.get("/api/agents/supabase", bounded, async (request, reply) => {
    const { apiTokenId } = agentOnly(request);
    reply.header("cache-control", "no-store");
    const { instanceIds, allInstances } = agentResources(db, apiTokenId);
    const instances = allInstances ? store.list() : instanceIds.map(id => store.get(id));
    return { instances: instances.map(({ id, name, version, status, api_hostname }) => {
      return { id, name, version, status, apiHostname: api_hostname };
    }) };
  });
  app.get<{ Params: { id: string } }>("/api/agents/supabase/:id", bounded, async (request, reply) => {
    const { apiTokenId } = agentOnly(request);
    reply.header("cache-control", "no-store");
    const { id } = request.params;
    assertInstanceGrant(db, apiTokenId, id);
    const { name, version, status, api_hostname } = store.get(id);
    return { id, name, version, status, apiHostname: api_hostname,
      jobs: store.jobs(id).map(({ id, action, status, created_at }) => ({ id, action, status, createdAt: created_at })),
      backups: store.backups(id).slice(0, 50).map(({ id, status, created_at, version }) => ({ id, status, createdAt: created_at, version }))
    };
  });
}
