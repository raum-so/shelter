import { SupabaseBackupPolicy } from "../services/supabase-backup-policy.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { notFound } from "../lib/errors.js";
import type { ExternalDomains } from "../services/external-domains.js";
import { agentOnly, agentResources, assertInstanceGrant, assertProjectGrant } from "../services/agent-access.js";
import { cleanAgentLogs } from "../services/agent-read.js";
import { SupabaseConnections } from "../services/supabase-connections.js";
import { aggregateTraffic,incidentSummary } from "../services/agent-insights.js";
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
      return { id, hostname, status, connection, isPrimary:row.is_primary===1, redirectToDomainId:row.redirect_to_domain_id ?? null, phase: state?.phase, tlsStatus: state?.tlsStatus, dnsReady: state?.dnsReady,
        ownershipVerified: state?.ownershipVerified, records: state?.records };
    }) };
  });

  app.get<{Params:{id:string}}>("/api/agents/projects/:id/diagnosis",bounded,async(request,reply)=>{
    reply.header("cache-control","no-store");
    return incidentSummary(db,external,agentOnly(request),request.params.id);
  });
  app.get<{Params:{id:string}}>("/api/agents/projects/:id/traffic",bounded,async(request,reply)=>{
    const auth = agentOnly(request,"agent:analytics");
    assertProjectGrant(db,auth.apiTokenId,request.params.id);
    reply.header("cache-control","no-store");
    const {domainId,range} = z.strictObject({domainId:z.string().regex(/^dom_[a-f0-9]{32}$/),range:z.enum(["24h","7d","30d"]).default("7d")}).parse(request.query);
    return aggregateTraffic(db,request.params.id,domainId,range);
  });
  const store = new SupabaseStore(db);
  app.get("/api/agents/supabase", bounded, async (request, reply) => {
    const { apiTokenId } = agentOnly(request);
    reply.header("cache-control", "no-store");
    const { instanceIds, allInstances } = agentResources(db, apiTokenId);
    const instances = allInstances ? store.list() : instanceIds.map(id => store.get(id));
    return { limited:!allInstances,truncated:instances.length>100,instances: instances.slice(0,100).map(instance => {
      const { id, name, version, status, api_hostname } = instance;
      const retry = store.recheck(instance);
      return { id, name, version, status, apiHostname: api_hostname, ...(retry ? {recheckAt:new Date(retry.next_at).toISOString()} : {}) };
    }) };
  });
  app.get<{ Params: { id: string } }>("/api/agents/supabase/:id", bounded, async (request, reply) => {
    const { apiTokenId } = agentOnly(request);
    reply.header("cache-control", "no-store");
    const { id } = request.params;
    assertInstanceGrant(db, apiTokenId, id);
    const instance = store.get(id);
    const { name, version, status, api_hostname, error } = instance;
    const retry = store.recheck(instance);
    const { allProjects, projectIds } = agentResources(db, apiTokenId);
    const backups = store.backups(id);
    const jobs = store.jobs(id);
    // A preflight failure can leave a running instance available. Keep the
    // reason separate from availability and never return provider output.
    const fault = error ?? jobs[0]?.error;
    const issue = fault === "SUPABASE_DATA_MISSING" ? "missing" :
      fault === "SUPABASE_DATA_UNVERIFIED" ? "unverified" : null;
    const compatible = backups.filter(b => b.status === "ready" && b.version === version);
    const storage = issue ? {
      issue,
      nextStep: compatible.length ? "review_backups" : "check_storage",
      compatibleBackups: compatible.length,
    } : null;
    return { id, name, version, status, apiHostname: api_hostname, storage,
      recheckAt: retry ? new Date(retry.next_at).toISOString() : null,
      schedule: new SupabaseBackupPolicy(config, db).scheduleStatus(id),
      limited:!allProjects, backupsTruncated:backups.length>50, maintenance:store.maintenanceEstimate(id),
      ...new SupabaseConnections(config, db).diagnostics(id, allProjects ? null : new Set(projectIds)),
      jobs: jobs.map(({ id, action, status, created_at }) => ({ id, action, status, createdAt: created_at, operation:store.operationSummary(id) })),
      backups: backups.slice(0, 50).map(backup => ({
        id: backup.id, status: backup.status, createdAt: backup.created_at, version: backup.version,
        compatible: backup.status === "ready" && backup.version === version, verification: store.backupCheck(backup.id),
      }))
    };
  });
}
