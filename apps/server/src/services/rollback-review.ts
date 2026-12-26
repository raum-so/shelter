import { createHash } from "node:crypto";
import type { Database } from "../lib/database.js";
import type { DeploymentRow } from "../types/models.js";
import { conflict } from "../lib/errors.js";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Compare sealed settings, including the binding identity. No credential or
// reusable secret hash leaves the control plane.
export function runtimeFingerprint(db: Database, projectId: string, deployId?: string) {
  const binding = db.sqlite
    .prepare(
      `SELECT b.id,b.stage,j.deployment_id FROM inference_bindings b
    LEFT JOIN inference_jobs j ON j.id=b.job_id WHERE b.project_id=?`,
    )
    .get(projectId) as { id: string; stage: string; deployment_id: string | null } | undefined;
  const included =
    binding &&
    (binding.stage === "active" || (binding.stage === "pending") === (binding.deployment_id === deployId));
  return digest([
    db.listEnvironment(projectId).map((e) => [e.key, e.encrypted_value]),
    included ? binding.id : null,
  ]);
}
export function rollbackReview(db: Database, dep: DeploymentRow) {
  if (dep.deployment_scope === "preview" || dep.status !== "ready" || !dep.image_tag || !dep.internal_port)
    return null;
  const project = db.getMutableProject(dep.project_id);
  if (!project || project.active_deployment_id === dep.id) return null;
  const recorded = db.sqlite
    .prepare("SELECT fingerprint FROM deployment_runtime_settings WHERE deployment_id=?")
    .pluck()
    .get(dep.id);
  const current = runtimeFingerprint(db, project.id);
  const domains = db.listDomains(project.id).filter((d) => d.status === "active" && !d.redirect_to_domain_id);
  const hostname = domains.find((d) => d.is_primary)?.hostname ?? domains[0]?.hostname ?? null;
  const active = project.active_deployment_id ? db.getDeployment(project.active_deployment_id) : null;
  return {
    activeId: project.active_deployment_id,
    activeReference: active?.commit_sha ?? project.active_deployment_id,
    targetId: dep.id,
    hostname,
    environment:
      dep.runtime_kind === "files" || dep.runtime_kind === "static"
        ? "built"
        : !recorded
          ? "current"
          : recorded === current
            ? "same"
            : "changed",
    revision: digest([
      dep.id,
      dep.image_tag,
      dep.internal_port,
      project.active_deployment_id,
      hostname,
      current,
      project.static_base_path,
    ]),
  };
}
export function queueReviewedRollback(
  db: Database,
  projectId: string,
  deploymentId: string,
  revision?: string,
) {
  return db.sqlite
    .transaction(() => {
      const target = db.getDeployment(deploymentId);
      if (
        revision &&
        (!target || target.project_id !== projectId || rollbackReview(db, target)?.revision !== revision)
      )
        throw conflict("Production settings changed. Review the rollback again.", "ROLLBACK_CHANGED");
      return db.queueRollbackDeployment(deploymentId, projectId);
    })
    .immediate();
}
