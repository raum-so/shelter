import { isWorkerOnline } from "../lib/worker-heartbeat.js";
import type { Database } from "../lib/database.js";
import { notFound } from "../lib/errors.js";
import type { ApiTokenAuthentication } from "../types/fastify.js";
import { deploymentProgress } from "./worker-progress.js";
import { AnalyticsStore } from "./analytics-store.js";
import { analyticsEligible } from "./analytics-rules.js";
import { assertProjectGrant } from "./agent-access.js";
import type { ExternalDomains } from "./external-domains.js";

export function incidentSummary(
  db: Database,
  external: ExternalDomains,
  auth: ApiTokenAuthentication,
  projectId: string,
  now = Date.now(),
) {
  assertProjectGrant(db, auth.apiTokenId, projectId);
  const project = db.getProject(projectId);
  if (!project) throw notFound("Unknown project");
  const live = project.active_deployment_id ? db.getDeployment(project.active_deployment_id) : null;
  const latest = db.listDeployments(project.id, 1)[0];
  const progress = latest ? deploymentProgress(db, latest, now) : null;
  const workerAt = db.getSetting("worker.heartbeat") ?? null;
  const workerOnline = isWorkerOnline(workerAt, now);
  const runtimeAllowed = auth.scopes.includes("agent:runtime");
  const current = runtimeAllowed && live ? db.latestProjectMetricSample(project.id) : null;
  const sample = current && current.deployment_id === live?.id ? current : null;
  const stale = !sample || now - sample.sampled_at > 120000 || sample.sampled_at > now + 30000;
  const domains = db.listDomains(project.id);
  const primary =
    domains.find((d) => d.is_primary) ??
    domains.find((d) => d.status === "active" && !d.redirect_to_domain_id);
  const state = primary ? external.present(primary).external : null;
  const issues: string[] = [];
  if (!workerOnline) issues.push("WORKER_OFFLINE");
  if (!live || live.status !== "ready") issues.push("NO_READY_DEPLOYMENT");
  if (!domains.length) issues.push("NO_DOMAIN");
  else if (!primary || primary.status !== "active") issues.push("DOMAIN_INACTIVE");
  if (state && (!state.dnsReady || !state.ownershipVerified)) issues.push("DNS_PENDING");
  if (state && state.tlsStatus !== "active") issues.push("TLS_PENDING");
  if (live && runtimeAllowed && stale) issues.push("RUNTIME_STALE");
  if (sample && !stale) {
    if (sample.oom_killed) issues.push("MEMORY_LIMIT");
    if (sample.health_status === "unhealthy" || sample.runtime_status !== "running")
      issues.push("RUNTIME_UNHEALTHY");
  }
  if (progress?.state === "stalled") issues.push("DEPLOYMENT_STALLED");
  if (progress?.state === "capacity") issues.push("CAPACITY_WAIT");
  if (latest?.status === "failed" && latest.id !== live?.id)
    issues.push(latest.failure_kind === "capacity" ? "CHECK_SERVER_CAPACITY" : "LATEST_BUILD_FAILED");
  return {
    projectId,
    currentDeploymentId: live?.id ?? null,
    latestDeploymentId: latest?.id ?? null,
    latestStatus: latest?.status ?? null,
    progress,
    failureKind: latest?.failure_kind ?? null,
    workerAt,
    workerOnline,
    primary: primary?.hostname ?? null,
    routeStatus: primary?.status ?? null,
    dnsReady: state?.dnsReady ?? null,
    tlsStatus: state?.tlsStatus ?? null,
    runtimeAllowed,
    runtimeAt: sample?.sampled_at ?? null,
    stale,
    runtimeStatus: sample?.runtime_status ?? null,
    health: sample?.health_status ?? null,
    restarts: sample?.restart_count ?? null,
    issues,
    nextStep: issues[0] ?? (runtimeAllowed ? "VERIFY_PUBLIC_URL" : "REQUEST_RUNTIME_ACCESS"),
  };
}

export function aggregateTraffic(
  db: Database,
  projectId: string,
  domainId: string,
  range: "24h" | "7d" | "30d",
) {
  return db.sqlite.transaction(() => {
    const domain = db.getDomain(domainId);
    if (!domain || domain.project_id !== projectId) throw notFound("Unknown domain");
    const store = new AnalyticsStore(db);
    if (!store.settings(domainId).enabled || !analyticsEligible(db, domain))
      return { enabled: false, domainId, range };
    const report = store.report(domainId, range, Date.now());
    // Never return page, goal, referrer, path, visitor or request dimensions.
    const totals = report.series.filter((s) => s.goal === null);
    const sum = (field: "total" | "previous" | "comparableTotal") =>
      totals.reduce((n, s) => n + (s[field] ?? 0), 0);
    return {
      enabled: true,
      domainId,
      range,
      lastSampleAt: report.lastSampleAt,
      coverage: report.coverage,
      successfulPageRequests: sum("total"),
      previous: report.comparisonAvailable ? sum("previous") : null,
      comparable: report.comparisonAvailable ? sum("comparableTotal") : null,
    };
  })();
}
