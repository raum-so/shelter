import type { Database } from "../lib/database.js";
import type { ModelJob } from "./inference-store.js";
import { SupabaseDeliveries } from "./supabase-delivery.js";
import { deploymentProgress, workerOnline } from "./worker-progress.js";

// Call only after checking the token and the specific resources on the
// approved receipt. Never join a scoped action against the global queue.
type Job = {
  status: string;
  step: string;
  created_at: string;
  started_at: string | null;
  updated_at: string;
  attempt: number;
  error: string | null;
};

function timing(db: Database, job: Job, limit: number, now = Date.now()) {
  const finished = ["completed", "cancelled", "failed", "ready", "deleted"].includes(job.status);
  const metrics = ["waiting-metrics", "waiting-activation"].includes(job.status);
  const waiting = ["queued", "requested", "downloaded"].includes(job.status);
  const state = finished
    ? "finished"
    : !workerOnline(db, now)
      ? "offline"
      : metrics
        ? "capacity"
        : waiting
          ? "waiting"
          : now - Date.parse(job.updated_at) > limit
            ? "stalled"
            : "working";
  const start = job.started_at ? Date.parse(job.started_at) : finished ? Date.parse(job.updated_at) : now;
  return {
    state,
    step: job.step,
    reason: metrics ? "measurements" : null,
    attempt: job.attempt,
    lastProgressAt: job.updated_at,
    waitMs: Math.max(0, start - Date.parse(job.created_at)),
  };
}

function productionStep(db: Database, project: string, id: string) {
  const deployment = db.getDeployment(id);
  if (!deployment || deployment.project_id !== project) return null;
  const { phase, ...details } = deploymentProgress(db, deployment);
  return { ...details, step: phase };
}

export function modelProgress(db: Database, job: ModelJob) {
  const phase = job.phase;
  const details =
    phase === "deploying" && job.deployment_id && job.project_id
      ? productionStep(db, job.project_id, job.deployment_id)
      : null;
  const downloadedBytes =
    phase === "downloading"
      ? Number(
          db.sqlite.prepare("SELECT completed_bytes FROM worker_progress WHERE id=?").pluck().get(job.id) ??
            0,
        )
      : undefined;
  return {
    ...(details ??
      timing(
        db,
        { ...job, attempt: job.attempts, status: phase, step: phase, error: job.error_code },
        600_000,
      )),
    jobId: job.id,
    phase,
    updatedAt: job.updated_at,
    deploymentId: job.deployment_id,
    errorCode: job.error_code,
    downloadedBytes,
    cancelling: !!job.cancel,
  };
}

export function databaseProgress(db: Database, instance: string, id: string) {
  const job = db.sqlite
    .prepare(
      `
    SELECT j.status,j.error,j.created_at,p.started_at,COALESCE(p.attempt,0) attempt,
      MAX(COALESCE(p.progress_at,j.updated_at),j.updated_at) updated_at,
      COALESCE(o.phase,s.phase,j.status) step
    FROM supabase_jobs j LEFT JOIN worker_progress p ON p.id=j.id
    LEFT JOIN supabase_job_progress s ON s.job_id=j.id
    LEFT JOIN supabase_operations o ON o.job_id=j.id
    WHERE j.id=? AND j.instance_id=?`,
    )
    .get(id, instance) as Job | undefined;
  if (!job) return null;
  const errorCode = job.error && /^[A-Z0-9_]{1,64}$/.test(job.error) ? job.error : null;
  return {
    ...timing(db, job, 1_800_000),
    phase: job.status,
    jobId: id,
    updatedAt: job.updated_at,
    errorCode,
  };
}

export function deletionProgress(db: Database, token: string, plan: string, project: string) {
  const job = db.sqlite
    .prepare(
      `SELECT status,status step,created_at,started_at,updated_at,attempt,NULL error
    FROM agent_deletions WHERE plan_id=? AND token_id=? AND project_id=?`,
    )
    .get(plan, token, project) as Job | undefined;
  if (!job) return null;
  return {
    ...timing(db, job, 600_000),
    phase: job.status,
    updatedAt: job.updated_at,
    errorCode: job.status === "failed" ? "PROJECT_DELETION_FAILED" : null,
  };
}

export function previewProgress(db: Database, project: string, id: string, generation: number) {
  const preview = db.getPullRequestPreview(id);
  if (
    !preview ||
    preview.project_id !== project ||
    preview.generation !== generation ||
    !["closing", "closed"].includes(preview.status)
  )
    return { phase: "failed", state: "finished", errorCode: "PREVIEW_CHANGED" };
  const closed = preview.status === "closed";
  return {
    phase: closed ? (preview.error ? "failed" : "closed") : "closing",
    state: closed ? "finished" : preview.error ? "waiting" : "working",
    step: closed ? "closed" : preview.error ? "retrying" : "closing",
    lastProgressAt: preview.updated_at,
    updatedAt: preview.updated_at,
    errorCode: preview.error ? "PREVIEW_CLEANUP_FAILED" : null,
  };
}

export function deliveryProgress(
  db: Database,
  project: string,
  instance: string,
  id: string,
  provisionId: string | null,
) {
  const delivery = new SupabaseDeliveries(db).present(project, instance, id);
  if (!delivery) return null;
  const jobId = delivery.jobId ?? provisionId;
  const publishing = delivery.phase === "deploying" || delivery.errorCode?.startsWith("DEPLOYMENT_");
  const finished = ["verified", "configured", "failed"].includes(delivery.phase);
  const step =
    publishing && delivery.deploymentId
      ? productionStep(db, project, delivery.deploymentId)
      : jobId && ["preparing", "checking", "failed"].includes(delivery.phase)
        ? databaseProgress(db, instance, jobId)
        : null;
  // The job can complete before the next worker iteration advances the
  // enclosing operation. Only the delivery can confirm the whole request.
  const between = !finished && (!step || step.state === "finished");
  const cause = step && "errorCode" in step && step.errorCode;
  return {
    ...step,
    ...delivery,
    jobId,
    step: between || !step || (finished && step.step === "complete") ? delivery.phase : step.step,
    lastProgressAt:
      step && step.lastProgressAt > delivery.updatedAt ? step.lastProgressAt : delivery.updatedAt,
    state: finished
      ? "finished"
      : between
        ? workerOnline(db, Date.now())
          ? "waiting"
          : "offline"
        : step?.state,
    errorCode: cause && delivery.errorCode === "INSTANCE_NOT_RUNNING" ? cause : delivery.errorCode,
  };
}
