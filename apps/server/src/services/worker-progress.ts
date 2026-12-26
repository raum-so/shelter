import { isWorkerOnline } from "../lib/worker-heartbeat.js";
import { parseDockerMemoryBytes, type AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import type { DeploymentRow } from "../types/models.js";
import { effectiveBuildMemory } from "./build-resources.js";

const MiB = 1024 ** 2,
  GiB = 1024 ** 3;
const active = ["preparing", "building", "checking", "switching"];
export function workerOnline(db: Database, now: number) {
  return isWorkerOnline(db.getSetting("worker.heartbeat"), now);
}
// Builds and candidates are sequential. The live process and control plane
// remain in memory throughout. Include spare room for growth of the live app.
export function deploymentCapacity(
  config: AppConfig,
  db: Database,
  row: DeploymentRow,
  candidate = false,
  now = Date.now(),
) {
  const sample = db.latestServerMetricSample();
  if (
    !sample ||
    now - sample.sampled_at > config.METRICS_INTERVAL_SECONDS * 2500 ||
    sample.sampled_at > now + 5_000
  )
    return "measurements";
  if (!sample.docker_available) return "docker";
  const project = db.getProject(row.project_id);
  if (!project) return null;
  const live = project.active_deployment_id ? db.latestProjectMetricSample(row.project_id) : null;
  const memory = parseDockerMemoryBytes(project.memory_limit);
  const remaining =
    live && live.deployment_id === project.active_deployment_id && now - live.sampled_at < 120_000
      ? Math.max(0, live.memory_limit_bytes - live.memory_used_bytes)
      : project.active_deployment_id
        ? memory
        : 0;
  const reserve =
    Math.min(512 * MiB, Math.floor(sample.memory_total_bytes * 0.05)) + Math.min(remaining, 256 * MiB);
  const build =
    !candidate && row.trigger !== "rollback" ? parseDockerMemoryBytes(effectiveBuildMemory(config, db)) : 0;
  const downloads = db.sqlite.prepare("SELECT 1 FROM inference_jobs WHERE phase='downloading'").get()
    ? 256 * MiB
    : 0;
  if (sample.memory_available_bytes < Math.max(build, memory) + reserve + downloads) return "memory";
  if (sample.storage_available_bytes < config.BUILD_MIN_FREE_GB * GiB) return "disk";
  return null;
}
interface Timing {
  started_at: string | null;
  progress_at: string | null;
  attempt: number;
  reason: string | null;
}
export function deploymentProgress(db: Database, dep: DeploymentRow, now = Date.now()) {
  const info = db.sqlite.prepare("SELECT * FROM worker_progress WHERE id=?").get(dep.id) as
    | Timing
    | undefined;
  const last = info?.progress_at ?? dep.started_at ?? dep.created_at;
  const running = active.includes(dep.status);
  const queued = dep.status === "queued";
  const limit = dep.status === "building" ? 10 * 60_000 : 3 * 60_000;
  const state =
    !running && !queued
      ? "finished"
      : !workerOnline(db, now)
        ? "offline"
        : info?.reason
          ? "capacity"
          : queued
            ? "waiting"
            : now - Date.parse(last) > limit
              ? "stalled"
              : "working";
  return {
    state,
    phase: dep.status,
    reason: queued || running ? (info?.reason ?? null) : null,
    attempt: info?.attempt ?? (dep.started_at ? 1 : 0),
    lastProgressAt: last,
    waitMs: Math.max(
      0,
      (dep.started_at ? Date.parse(dep.started_at) : dep.finished_at ? Date.parse(dep.finished_at) : now) -
        Date.parse(dep.created_at),
    ),
  };
}
interface Job {
  id: string;
  kind: string;
  phase: string;
  created_at: string;
  started_at: string | null;
  progress_at: string;
  attempt: number;
  reason: string | null;
  waiting: number;
}
// This aggregate belongs to the administrator's server view. A scoped agent
// only receives deploymentProgress for a granted app, never this inventory.
export function workerSummary(db: Database, config: AppConfig, now = Date.now()) {
  const connected = workerOnline(db, now);
  const jobs = db.sqlite
    .prepare(
      `
    SELECT d.id,'deployment' kind,d.status phase,d.created_at,d.started_at,
      COALESCE(p.progress_at,d.started_at,d.created_at) progress_at,COALESCE(p.attempt,0) attempt,p.reason,(d.status='queued' OR p.reason IS NOT NULL) waiting
      FROM deployments d LEFT JOIN worker_progress p USING(id)
      WHERE d.status IN ('queued','preparing','building','checking','switching')
    UNION ALL SELECT j.id,CASE WHEN j.action='backup' AND o.kind IS NULL THEN 'backup' ELSE 'database' END,
      COALESCE(o.phase,s.phase,j.status),j.created_at,p.started_at,COALESCE(p.progress_at,j.updated_at),
      COALESCE(p.attempt,0),NULL,j.status='queued'
      FROM supabase_jobs j LEFT JOIN worker_progress p ON p.id=j.id LEFT JOIN supabase_operations o ON o.job_id=j.id
      LEFT JOIN supabase_job_progress s ON s.job_id=j.id WHERE j.status IN ('queued','running')
    UNION ALL SELECT m.id,'model',m.phase,m.created_at,m.started_at,m.updated_at,m.attempts,NULL,m.phase IN ('requested','downloaded','waiting-metrics','waiting-activation')
      FROM inference_jobs m WHERE m.phase NOT IN ('completed','cancelled','failed','deploying')
    UNION ALL SELECT d.project_id,'deletion',d.status,d.requested_at,p.started_at,COALESCE(p.progress_at,d.updated_at),
      COALESCE(p.attempt,0),NULL,d.status='queued'
      FROM project_deletions d LEFT JOIN worker_progress p ON p.id=d.project_id WHERE d.status!='failed'
    ORDER BY created_at`,
    )
    .all() as Job[];
  const waits = jobs
    .filter((j) => j.waiting)
    .map((j) => Math.max(0, now - Date.parse(j.reason && j.started_at ? j.progress_at : j.created_at)));
  const since = now - 24 * 3600000;
  const counters = db.sqlite
    .prepare(
      `
    WITH restarts AS (
      SELECT max(restart_count)-min(restart_count) n FROM project_metric_samples
        WHERE sampled_at BETWEEN @since AND @now GROUP BY project_id,deployment_id
    ), pressure AS (
      SELECT storage_available_bytes < @minimum low,
        lag(storage_available_bytes < @minimum,1,0) OVER (ORDER BY sampled_at) previous
      FROM server_metric_samples WHERE sampled_at BETWEEN @since AND @now
    ), backups AS (
      SELECT i.id,max(b.created_at) last FROM supabase_instances i
        LEFT JOIN supabase_backups b ON i.id=b.instance_id AND b.status='ready'
        WHERE i.status!='archived' GROUP BY i.id
    )
    SELECT (SELECT COUNT(*) FROM deployments WHERE status='failed' AND failure_kind='healthcheck'
        AND COALESCE(finished_at,created_at)>=@cutoff) failedChecks,
      (SELECT COALESCE(sum(n),0) FROM restarts) restarts,
      (SELECT COUNT(*) FROM pressure WHERE low AND NOT previous) diskPressure,
      (SELECT min(last) FROM backups) oldestBackup,
      (SELECT COUNT(*) FROM backups WHERE last IS NULL) missingBackups,
      (SELECT COALESCE(max(round((julianday(started_at)-julianday(created_at))*86400000)),0)
        FROM deployments WHERE started_at>=@cutoff) maximumWaitMs
  `,
    )
    .get({ since, now, minimum: config.BUILD_MIN_FREE_GB * GiB, cutoff: new Date(since).toISOString() }) as {
    failedChecks: number;
    restarts: number;
    diskPressure: number;
    oldestBackup: string | null;
    missingBackups: number;
    maximumWaitMs: number;
  };
  return {
    connected,
    waiting: waits.length,
    working: jobs.length - waits.length,
    oldestWaitMs: Math.max(0, ...waits),
    ...counters,
    operations: [...jobs.filter((j) => !j.waiting), ...jobs.filter((j) => j.waiting)]
      .slice(0, 10)
      .map((j) => ({
        id: j.id,
        kind: j.kind,
        phase: j.phase,
        startedAt: j.started_at,
        queuedAt: j.created_at,
        lastProgressAt: j.progress_at,
        attempt: j.attempt,
        reason: j.reason,
        state: !connected
          ? "offline"
          : j.waiting
            ? j.reason
              ? "capacity"
              : "waiting"
            : now - Date.parse(j.progress_at) > (j.kind === "backup" ? 30 : 10) * 60_000
              ? "stalled"
              : "working",
      })),
  };
}

// Attach display names only when the administrator opens the server page.
// No resource names are written to time series or included in agent responses.
export function serverActivity(db: Database, config: AppConfig, now = Date.now()) {
  const summary = workerSummary(db, config, now);
  const target = db.sqlite.prepare(`
    SELECT p.id, p.name FROM deployments d JOIN projects p ON d.project_id=p.id
      WHERE @kind='deployment' AND d.id=@id
    UNION ALL SELECT s.id,s.name FROM supabase_jobs j JOIN supabase_instances s ON j.instance_id=s.id
      WHERE @kind IN ('backup','database') AND j.id=@id
    UNION ALL SELECT m.id,CASE WHEN json_valid(m.desired_json) THEN json_extract(m.desired_json,'$.repository') END
      FROM inference_jobs j JOIN inference_models m ON j.model_id=m.id
      WHERE @kind='model' AND j.id=@id
    UNION ALL SELECT id,name FROM projects WHERE @kind='deletion' AND id=@id`);
  return {
    ...summary,
    operations: summary.operations.map((job) => {
      const row = target.get({ kind: job.kind, id: job.id }) as { id: string; name: unknown } | undefined;
      return row && typeof row.name === "string" ? { ...job, resource: { id: row.id, name: row.name } } : job;
    }),
  };
}
