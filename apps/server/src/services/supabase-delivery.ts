import { createHash } from "node:crypto";
import type { Database } from "../lib/database.js";
import { conflict, HttpError } from "../lib/errors.js";
import { newId } from "../lib/security.js";
import { deployCurrent } from "../routes/projects.js";
import { assertActiveGrant, assertInstanceGrant, assertProjectGrant } from "./agent-access.js";
import { SupabaseStore } from "./supabase-store.js";
import type { SupabaseConnections } from "./supabase-connections.js";

type Phase = "preparing" | "configured" | "deploying" | "checking" | "verified" | "failed";
interface Delivery {
  id: string;
  project_id: string;
  instance_id: string;
  token_id: string | null;
  publish: number;
  phase: Phase;
  revision: string;
  previous_deployment_id: string | null;
  deployment_id: string | null;
  job_id: string | null;
  error_code: string | null;
  updated_at: string;
}
const active = "phase IN ('preparing','deploying','checking')";
export const revisionOf = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Ignore observations written by the builder (timestamps and source analysis).
// Include production settings and the encrypted environment, never plaintext.
export function appRevision(db: Database, projectId: string, except: string[] = []) {
  const project = db.getMutableProject(projectId);
  if (!project) throw conflict("App is unavailable", "PROJECT_UNAVAILABLE");
  const { active_deployment_id, source_analysis_json, updated_at, ...config } = project;
  return revisionOf([
    config,
    db.listDomains(projectId).map((d) => [d.id, d.hostname, d.status, d.is_primary, d.redirect_to_domain_id]),
    db
      .listEnvironment(projectId)
      .filter((e) => !except.includes(e.key))
      .map((e) => [e.key, e.encrypted_value]),
  ]);
}
function isAgentGrant(db: Database, tokenId: string) {
  return !!db.sqlite
    .prepare(
      "SELECT 1 FROM api_tokens, json_each(scopes_json) s WHERE api_tokens.id=? AND s.value='agent:read'",
    )
    .get(tokenId);
}
export function assertConnectionGrant(
  db: Database,
  tokenId: string,
  projectId: string,
  instanceId: string,
  publish: boolean,
) {
  if (isAgentGrant(db, tokenId)) {
    assertActiveGrant(
      db,
      tokenId,
      publish
        ? ["agent:read", "agent:environment", "agent:supabase", "agent:deploy"]
        : ["agent:read", "agent:environment", "agent:supabase"],
    );
    assertProjectGrant(db, tokenId, projectId);
    assertInstanceGrant(db, tokenId, instanceId);
  } else {
    assertActiveGrant(
      db,
      tokenId,
      publish
        ? ["projects:write", "environment:write", "deployments:write"]
        : ["projects:write", "environment:write"],
    );
  }
}

function bindingRevision(db: Database, projectId: string, instanceId: string, prepared = false) {
  const instance = new SupabaseStore(db).get(instanceId);
  const link = db.sqlite
    .prepare(
      "SELECT url_variable, key_variable, site_url FROM supabase_connections WHERE project_id=? AND instance_id=?",
    )
    .get(projectId, instanceId) as
    | { url_variable: string; key_variable: string; site_url: string | null }
    | undefined;
  if (!link) throw conflict("Connection changed", "CONNECTION_CHANGED");
  // Preparation writes the two managed values and can add an Auth callback.
  // From queueing through activation, freeze those values as well.
  return revisionOf([
    appRevision(db, projectId, prepared ? [] : [link.url_variable, link.key_variable]),
    link,
    instance.generation,
    instance.api_hostname,
    instance.encrypted_secrets,
    prepared ? instance.settings_json : null,
  ]);
}

export class SupabaseDeliveries {
  constructor(private readonly db: Database) {}
  private current(projectId: string) {
    return this.db.sqlite
      .prepare(`SELECT * FROM supabase_deliveries WHERE project_id=? AND ${active}`)
      .get(projectId) as Delivery | undefined;
  }
  assertIdle(projectId: string) {
    if (this.current(projectId)) throw conflict("An app connection is in progress", "CONNECTION_BUSY");
  }
  cancel(projectId: string, instanceId: string, id: string) {
    return this.db.sqlite
      .transaction(() => {
        const row = this.current(projectId);
        if (!row || row.instance_id !== instanceId || row.id !== id || row.phase !== "preparing")
          throw conflict("The connection is no longer waiting.", "CONNECTION_CHANGED");
        this.fail(projectId, "CONNECTION_CANCELLED");
        return { id, cancelled: true };
      })
      .immediate();
  }
  begin(projectId: string, instanceId: string, tokenId: string | null, publish: boolean) {
    this.assertIdle(projectId);
    if (publish && this.db.hasActiveProductionDeployment(projectId))
      throw conflict("Wait for the current deployment", "DEPLOYMENT_ACTIVE");
    if (tokenId) assertConnectionGrant(this.db, tokenId, projectId, instanceId, publish);
    const id = newId("sbd");
    const now = new Date().toISOString();
    this.db.sqlite
      .prepare(
        `INSERT INTO supabase_deliveries
      (id,project_id,instance_id,token_id,publish,phase,revision,previous_deployment_id,created_at,updated_at)
      VALUES(?,?,?,?,?,'preparing',?,?,?,?)`,
      )
      .run(
        id,
        projectId,
        instanceId,
        tokenId,
        Number(publish),
        bindingRevision(this.db, projectId, instanceId),
        this.db.getProject(projectId)?.active_deployment_id ?? null,
        now,
        now,
      );
    return id;
  }
  present(projectId: string, instanceId: string, id?: string) {
    const row = this.db.sqlite
      .prepare(
        `SELECT * FROM supabase_deliveries
      WHERE project_id=? AND instance_id=? AND (? IS NULL OR id=?) ORDER BY rowid DESC LIMIT 1`,
      )
      .get(projectId, instanceId, id ?? null, id ?? null) as Delivery | undefined;
    if (!row) return null;
    return {
      id: row.id,
      phase: row.phase,
      errorCode: row.error_code,
      deploymentId: row.deployment_id,
      previousDeploymentId: row.previous_deployment_id,
      jobId: row.job_id,
      updatedAt: row.updated_at,
    };
  }
  private validate(row: Delivery, activeId: string | null) {
    const { project_id: project, instance_id: instance, token_id: token } = row;
    if (token) assertConnectionGrant(this.db, token, project, instance, !!row.publish);
    if (
      row.revision !== bindingRevision(this.db, project, instance, row.phase !== "preparing") ||
      (row.publish && this.db.getProject(project)?.active_deployment_id !== activeId)
    )
      throw conflict("The reviewed settings changed", "CONNECTION_CHANGED");
  }
  beforeApply(projectId: string) {
    const row = this.current(projectId);
    if (row) this.validate(row, row.previous_deployment_id);
    if (row?.token_id && isAgentGrant(this.db, row.token_id)) {
      return { id: row.id, tokenId: row.token_id, jobId: row.job_id };
    }
    return null;
  }
  beforeBuild(deploymentId: string) {
    const row = this.db.sqlite
      .prepare("SELECT * FROM supabase_deliveries WHERE deployment_id=?")
      .get(deploymentId) as Delivery | undefined;
    if (!row) return;
    if (row.phase !== "deploying") throw conflict("Operation no longer current", "CONNECTION_CHANGED");
    this.validate(row, row.previous_deployment_id);
  }
  assertProbe(projectId: string, instanceId: string, tokenId: string | undefined, id: string, jobId?: string) {
    const row = this.current(projectId);
    if (!row || row.id !== id || !row.publish || !row.deployment_id ||
        row.instance_id !== instanceId || row.token_id !== (tokenId ?? null) ||
        (jobId === undefined ? row.phase !== "deploying" : row.phase !== "checking" || row.job_id !== jobId))
      throw conflict("The reviewed connection is no longer current", "CONNECTION_CHANGED");
    // The automatic check is part of the same publication, including its original grant.
    this.validate(row, row.deployment_id);
  }
  fail(projectId: string, code: string) {
    const now = new Date().toISOString();
    const row = this.current(projectId);
    if (!row) return;
    this.db.sqlite
      .prepare("UPDATE supabase_deliveries SET phase='failed',error_code=?,updated_at=? WHERE id=?")
      .run(code, now, row.id);
    // A failed authorization must never leave a pending, unprotected write.
    this.db.sqlite
      .prepare(
        "UPDATE supabase_connections SET status='error', error_code=?,updated_at=? WHERE project_id=? AND status='pending'",
      )
      .run(code, now, projectId);
  }
  private step(row: Delivery, links: SupabaseConnections) {
    const projectId = row.project_id;
    const instance = new SupabaseStore(this.db).get(row.instance_id);
    const now = new Date().toISOString();
    const link = links.get(projectId);
    if (!link || link.instanceId !== row.instance_id || ["error", "needs_update"].includes(link.status))
      return this.fail(projectId, link?.errorCode ?? "CONNECTION_CHANGED");
    if (
      instance.status === "archived" ||
      instance.status === "error" ||
      (instance.status === "stopped" &&
        !this.db.sqlite
          .prepare(
            "SELECT 1 FROM supabase_jobs WHERE instance_id=? AND action='start' AND status IN ('queued','running')",
          )
          .get(instance.id))
    )
      return this.fail(projectId, "INSTANCE_NOT_RUNNING");
    if (row.phase === "preparing") {
      this.validate(row, row.previous_deployment_id);
      if (link.status === "pending") return;
      if (!row.publish) {
        this.db.sqlite
          .prepare("UPDATE supabase_deliveries SET phase='configured',updated_at=? WHERE id=?")
          .run(now, row.id);
        return;
      }
      if (instance.status !== "running" || this.db.hasActiveProductionDeployment(projectId)) return;
      const deployment = deployCurrent(this.db, projectId, {});
      this.db.sqlite
        .prepare(
          "UPDATE supabase_deliveries SET phase='deploying',deployment_id=?,revision=?,updated_at=? WHERE id=?",
        )
        .run(deployment.id, bindingRevision(this.db, projectId, instance.id, true), now, row.id);
    } else if (row.phase === "deploying") {
      const deployment = this.db.getDeployment(row.deployment_id!);
      if (!deployment || deployment.status === "failed" || deployment.status === "cancelled")
        return this.fail(
          projectId,
          deployment?.status === "cancelled" ? "DEPLOYMENT_CANCELLED" : "DEPLOYMENT_FAILED",
        );
      if (deployment.status !== "ready") return;
      this.validate(row, row.deployment_id);
      if (
        link.status === "unavailable" ||
        this.db.sqlite
          .prepare("SELECT 1 FROM supabase_jobs WHERE instance_id=? AND status IN ('queued','running')")
          .get(instance.id)
      )
        return;
      const job = links.queueCheck(instance.id, projectId, row.token_id ?? undefined, row.id);
      this.db.sqlite
        .prepare("UPDATE supabase_deliveries SET phase='checking',job_id=?,updated_at=? WHERE id=?")
        .run(job.id, now, row.id);
    } else if (row.phase === "checking") {
      this.validate(row, row.deployment_id);
      const job = this.db.sqlite
        .prepare("SELECT status FROM supabase_jobs WHERE id=?")
        .pluck()
        .get(row.job_id);
      if (job === "running" || job === "queued") return;
      if (job !== "ready" || !link.verification?.ok) return this.fail(projectId, "CONNECTION_CHECK_FAILED");
      this.db.sqlite
        .prepare("UPDATE supabase_deliveries SET phase='verified',updated_at=? WHERE id=?")
        .run(now, row.id);
    }
  }
  reconcile(links: SupabaseConnections, only?: string) {
    const rows = this.db.sqlite
      .prepare(`SELECT project_id FROM supabase_deliveries WHERE ${active} AND (? IS NULL OR project_id=?)`)
      .pluck()
      .all(only ?? null, only ?? null) as string[];
    for (const project of rows) {
      this.db.sqlite
        .transaction(() => {
          const row = this.current(project);
          if (!row) return;
          try {
            // A receipt and its side effect must either both commit or both roll back.
            this.db.sqlite.transaction(() => this.step(row, links))();
          } catch (error) {
            this.fail(project, error instanceof HttpError ? error.code : "CONNECTION_FAILED");
          }
        })
        .immediate();
    }
  }
}
