import type { Database } from "../lib/database.js";
import { conflict } from "../lib/errors.js";
import type { AgentScope } from "../types/models.js";
import { assertActiveGrant, assertInstanceGrant, assertProjectGrant } from "./agent-access.js";
import { appRevision, revisionOf } from "./supabase-delivery.js";
import { SupabaseStore, type SupabaseJob } from "./supabase-store.js";
import type { SupabaseConnections } from "./supabase-connections.js";

interface Grant {
  token_id: string;
  scopes_json: string;
  project_id: string | null;
  instance_id: string | null;
  expected_revision: string | null;
  live_id: string | null;
  redirect_url: string | null;
  started_at: string | null;
}

function instanceState(db: Database, id: string) {
  const row = new SupabaseStore(db).get(id);
  return revisionOf([
    row.generation,
    row.settings_json,
    row.encrypted_secrets,
    row.status,
    row.api_hostname,
    row.studio_hostname,
  ]);
}

export function delegateWorkerJob(
  db: Database,
  operationId: string,
  tokenId: string,
  scopes: AgentScope[],
  {
    projectId,
    instanceId,
    redirect,
  }: { projectId?: string | null; instanceId?: string | null; redirect?: string | null },
) {
  const grant: Grant = {
    token_id: tokenId,
    scopes_json: JSON.stringify(scopes),
    project_id: projectId ?? null,
    instance_id: instanceId ?? null,
    expected_revision: instanceId
      ? instanceState(db, instanceId)
      : projectId
        ? appRevision(db, projectId)
        : null,
    live_id: projectId ? (db.getProject(projectId)?.active_deployment_id ?? null) : null,
    redirect_url: redirect ?? null,
    started_at: null,
  };
  authorize(db, grant);
  db.sqlite
    .prepare(
      `INSERT INTO agent_worker_grants
    (operation_id,token_id,scopes_json,project_id,instance_id,expected_revision,live_id,redirect_url)
    VALUES(@operationId,@token_id,@scopes_json,@project_id,@instance_id,@expected_revision,@live_id,@redirect_url)`,
    )
    .run({ ...grant, operationId });
}

function authorize(db: Database, grant: Grant) {
  assertActiveGrant(db, grant.token_id, ["agent:read", ...(JSON.parse(grant.scopes_json) as AgentScope[])]);
  if (grant.instance_id) assertInstanceGrant(db, grant.token_id, grant.instance_id);
  if (grant.project_id) assertProjectGrant(db, grant.token_id, grant.project_id);
}
const read = (db: Database, id: string) =>
  db.sqlite.prepare("SELECT * FROM agent_worker_grants WHERE operation_id=?").get(id) as Grant | undefined;

// Restarting a paused database must finish even after revocation. Sending a
// new copy off the host is independent and still requires an active grant.
export function authorizeBackupUpload(db: Database, job: SupabaseJob) {
  const grant = read(db, job.id);
  if (!grant) return;
  if (grant.instance_id !== job.instance_id)
    throw conflict("Approved database settings changed.", "PLAN_CHANGED");
  assertActiveGrant(db,grant.token_id,["agent:read","agent:supabase","agent:backup-copy"]);
  assertInstanceGrant(db,grant.token_id,job.instance_id);
}

export function authorizeDeployment(db: Database, id: string) {
  const grant = read(db, id);
  if (!grant) return;
  authorize(db, grant);
  const project = grant.project_id;
  if (
    !project ||
    db.getDeployment(id)?.project_id !== project ||
    db.getMutableProject(project)?.active_deployment_id !== grant.live_id ||
    appRevision(db, project) !== grant.expected_revision
  )
    throw conflict("Approved app settings changed.", "PLAN_CHANGED");
}

// A restart after a service was taken offline must finish recovery. Before
// that boundary a revoked grant must leave the service and its routes alone.
export function authorizeDatabaseJob(
  db: Database,
  job: SupabaseJob,
  links: SupabaseConnections,
  start = false,
) {
  return db.sqlite
    .transaction(() => {
      const grant = read(db, job.id);
      if (!grant || grant.started_at) return;
      authorize(db, grant);
      if (
        grant.instance_id !== job.instance_id ||
        instanceState(db, job.instance_id) !== grant.expected_revision
      )
        throw conflict("Approved database settings changed.", "PLAN_CHANGED");
      if (!start) return;
      if (grant.project_id && grant.redirect_url)
        links.addPrimaryRedirect(job.instance_id, grant.project_id, grant.redirect_url, job);
      db.sqlite
        .prepare("UPDATE agent_worker_grants SET started_at=? WHERE operation_id=?")
        .run(new Date().toISOString(), job.id);
    })
    .immediate();
}

// Recheck a queued deletion before touching the app. A restart during cleanup
// must finish the same job, even if its device has since been disconnected.
export function authorizeDeletion(db: Database, project: string) {
  db.sqlite
    .transaction(() => {
      const row = db.sqlite
        .prepare("SELECT token_id,authorized_at FROM agent_deletions WHERE project_id=? AND status='running'")
        .get(project) as { token_id: string; authorized_at: string | null } | undefined;
      if (!row || row.authorized_at) return;
      assertActiveGrant(db, row.token_id, ["agent:read", "agent:delete"]);
      assertProjectGrant(db, row.token_id, project);
      db.sqlite
        .prepare("UPDATE agent_deletions SET authorized_at=? WHERE project_id=? AND status='running'")
        .run(new Date().toISOString(), project);
    })
    .immediate();
}
