import { createHash } from "node:crypto";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest, conflict, notFound, HttpError } from "../lib/errors.js";
import {
  decryptString,
  encryptString,
  newId,
  validEnvironmentKey,
} from "../lib/security.js";
import { appPublicKey, suggestAppKeys } from "./supabase-app-keys.js";
import { parseStoredProjectAnalysis } from "./project-analysis.js";
import { assertEnvironmentSize } from "../routes/projects.js";
import {
  SupabaseStore,
  type SupabaseInstance,
  type SupabaseSettings,
} from "./supabase-store.js";
import type { SupabaseSecrets } from "./supabase-template.js";
import { delegateWorkerJob } from "./agent-worker.js";
import { SupabaseWorkspace } from "./supabase-workspace.js";
import { SupabaseDeliveries, appRevision, revisionOf } from "./supabase-delivery.js";
import { assertActiveGrant, assertInstanceGrant, assertProjectGrant } from "./agent-access.js";
import type { ProjectRow } from "../types/models.js";

export const SupabaseSiteUrl = z
  .url()
  .max(2048)
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !/[\r\n\0,*]/.test(value)
    );
  }, "Use an HTTPS URL without credentials, fragments or commas");
export const SupabaseConnectionInput = z
  .object({
    siteUrl: SupabaseSiteUrl.optional(),
    projectId: z.string().min(1).max(128),
    urlVariable: z.string().min(1).max(100).optional(),
    keyVariable: z.string().min(1).max(100).optional(),
    replace: z.boolean().default(false),
    publish: z.boolean().optional(),
    revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict();
interface ConnectionRow {
  site_url: string | null;
  project_id: string;
  instance_id: string;
  url_variable: string;
  key_variable: string;
  status: "pending" | "configured" | "error";
  expected_hash: string;
  applied_hash: string | null;
  applied_at: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}
export class SupabaseConnections {
  private readonly store: SupabaseStore;
  readonly deliveries: SupabaseDeliveries;
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
  ) {
    this.store = new SupabaseStore(db);
    this.deliveries = new SupabaseDeliveries(db);
  }
  private rows() {
    return this.db.sqlite
      .prepare("SELECT * FROM supabase_connections ORDER BY created_at")
      .all() as ConnectionRow[];
  }
  private row(projectId: string) {
    return this.db.sqlite
      .prepare("SELECT * FROM supabase_connections WHERE project_id=?")
      .get(projectId) as ConnectionRow | undefined;
  }
  private hash(values: Array<string | null>) {
    return createHash("sha256").update(JSON.stringify(values)).digest("hex");
  }
  private environment(projectId: string, keys: string[]) {
    const entries = this.db.listEnvironment(projectId);
    return keys.map((key) => {
      const row = entries.find((entry) => entry.key === key);
      return row
        ? decryptString(row.encrypted_value, this.config.APP_SECRET)
        : null;
    });
  }
  private desired(instance: SupabaseInstance, keyVariable: string) {
    const secrets = JSON.parse(
      decryptString(instance.encrypted_secrets, this.config.APP_SECRET),
    ) as SupabaseSecrets;
    return [`https://${instance.api_hostname}`, appPublicKey(secrets, keyVariable)];
  }
  private supportsConnection(project: ProjectRow) {
    const analysis = parseStoredProjectAnalysis(project.source_analysis_json);
    const application = analysis?.applications.find(
      (app) => app.rootDirectory === project.root_directory,
    );
    const active = project.active_deployment_id
      ? this.db.getDeployment(project.active_deployment_id)
      : undefined;
    return (
      active?.runtime_kind !== "files" && application?.framework !== "files"
    );
  }
  defaults(project: ProjectRow) {
    const previous = this.row(project.id);
    if (previous) return { urlVariable: previous.url_variable, keyVariable: previous.key_variable };
    const keys = this.db.listEnvironment(project.id).map((entry) => entry.key);
    const analysis = parseStoredProjectAnalysis(project.source_analysis_json);
    const application = analysis?.applications.find(
      (app) => app.rootDirectory === project.root_directory,
    );
    const active = project.active_deployment_id
      ? this.db.getDeployment(project.active_deployment_id)
      : undefined;
    return suggestAppKeys(application, active?.runtime_kind, keys);
  }
  website(project: ProjectRow) {
    const domains = this.db.listDomains(project.id).filter(d => d.status === "active" && !d.redirect_to_domain_id);
    const domain = domains.find(d => d.is_primary === 1) ?? domains[0];
    return domain ? `https://${domain.hostname}${project.static_base_path ?? ""}` : null;
  }
  options() {
    return this.db
      .listProjects()
      .filter(
        (project) =>
          this.db.getMutableProject(project.id) &&
          this.supportsConnection(project),
      )
      .map((project) => {
        return {
          id: project.id,
          busy: this.db.hasActiveProductionDeployment(project.id),
          name: project.name,
          website: this.website(project),
          ...this.defaults(project),
        };
      });
  }
  get(projectId: string) {
    const row = this.row(projectId);
    return row ? this.present(row) : null;
  }
  list() {
    return this.rows().map((row) => this.present(row));
  }
  diagnostics(instanceId: string, allowed: ReadonlySet<string> | null) {
    const rows = this.db.sqlite.prepare(
      "SELECT * FROM supabase_connections WHERE instance_id=? ORDER BY created_at, project_id"
    ).all(instanceId) as ConnectionRow[];
    // Check both grants before inspecting any project's environment.
    const visible = rows.filter(row => !allowed || allowed.has(row.project_id));
    return {
      connectionsTruncated: visible.length > 50,
      connections: visible.slice(0, 50).map(row => {
        const { projectId, projectName, status, nextStep, verification, delivery, suggestedSiteUrl } = this.present(row);
        return { projectId, projectName, status, nextStep, checkedAt: verification?.checkedAt ?? null,
          ...(delivery ? {operationId:delivery.id,phase:delivery.phase,errorCode:delivery.errorCode}:{}),
          ...(suggestedSiteUrl ? {suggestedSiteUrl}:{}),
        };
      })
    };
  }
  private hasRedirect(instance: SupabaseInstance, siteUrl: string | null) {
    const settings = JSON.parse(instance.settings_json) as SupabaseSettings;
    return (
      !siteUrl ||
      settings.siteUrl === siteUrl ||
      settings.redirectUrls?.includes(siteUrl) === true
    );
  }
  checkRevision(instanceId: string, projectId: string, tokenId?: string, probe?: { id: string; jobId?: string }) {
    if (probe) {
      this.deliveries.assertProbe(projectId, instanceId, tokenId, probe.id, probe.jobId);
    } else if (tokenId) {
      assertActiveGrant(this.db,tokenId,["agent:read","agent:supabase"]);
      assertInstanceGrant(this.db,tokenId,instanceId);
      assertProjectGrant(this.db,tokenId,projectId);
    }
    const link = this.get(projectId);
    const project = this.db.getProject(projectId);
    if (!link || link.instanceId !== instanceId || link.status !== "ready" || !project?.active_deployment_id)
      throw conflict("Connection is not ready", "CONNECTION_NOT_READY");
    const instance = this.store.get(instanceId);
    return revisionOf([this.row(projectId),project.active_deployment_id,instance.generation,instance.encrypted_secrets,instance.settings_json]);
  }
  queueCheck(instanceId: string, projectId: string, tokenId?: string, deliveryId?: string) {
    return this.db.sqlite.transaction(() => {
      if (!deliveryId) this.deliveries.assertIdle(projectId);
      return new SupabaseWorkspace(this.config,this.db).enqueue(instanceId,"connection-check",{
        projectId, tokenId, deliveryId,
        checkRevision: this.checkRevision(instanceId, projectId, tokenId, deliveryId ? { id: deliveryId } : undefined),
      });
    }).immediate();
  }
  private checking(instanceId: string, projectId: string) {
    const jobId = this.db.sqlite.prepare(`
      SELECT j.id FROM supabase_jobs j JOIN supabase_operations o ON o.job_id=j.id
      WHERE j.instance_id=? AND j.status IN ('queued','running') AND o.kind='connection-check'
    `).pluck().get(instanceId) as string | undefined;
    if (!jobId) return false;
    const workspace = new SupabaseWorkspace(this.config, this.db);
    const op = workspace.operation(jobId);
    return !!op && op.phase !== "complete" && workspace.input(op).projectId === projectId;
  }
  recordCheck(projectId: string, deploymentId: string, ok: boolean, expected?: string, tokenId?: string,
    probe?: { id: string; jobId: string }) {
    return this.db.sqlite.transaction(() => {
    const instanceId = this.row(projectId)?.instance_id;
    if (!instanceId || this.db.getProject(projectId)?.active_deployment_id !== deploymentId ||
      (expected && this.checkRevision(instanceId,projectId,tokenId,probe) !== expected))
      throw conflict("Connection has changed", "CONNECTION_CHANGED");
    const row = this.row(projectId);
    if (!row?.applied_hash)
      throw conflict("Connection is not ready", "CONNECTION_NOT_READY");
    const instance = this.store.get(row.instance_id);
    const fingerprint = this.hash([
      row.applied_hash,
      instance.generation,
      instance.encrypted_secrets,
    ]);
    this.db.sqlite
      .prepare(
        "INSERT INTO supabase_connection_checks(project_id,instance_id,deployment_id,fingerprint,checked_at,ok) VALUES(?,?,?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET instance_id=excluded.instance_id,deployment_id=excluded.deployment_id,fingerprint=excluded.fingerprint,checked_at=excluded.checked_at,ok=excluded.ok",
      )
      .run(
        projectId,
        row.instance_id,
        deploymentId,
        fingerprint,
        new Date().toISOString(),
        ok ? 1 : 0,
      );
    }).immediate();
  }
  private present(row: ConnectionRow) {
    const project = this.db.getProject(row.project_id);
    const instance = this.store.get(row.instance_id);
    const actualHash = this.hash(
      this.environment(row.project_id, [row.url_variable, row.key_variable]),
    );
    let status:
      | "pending"
      | "error"
      | "needs_update"
      | "redeploy_required"
      | "ready"
      | "unavailable" =
      row.status === "configured" ? "redeploy_required" : row.status;
    let errorCode = row.error_code;
    if (row.status === "configured") {
      if (actualHash !== row.applied_hash) {
        status = "needs_update";
        errorCode = "ENV_CHANGED";
      } else if (this.hash(this.desired(instance, row.key_variable)) !== row.applied_hash) {
        status = "needs_update";
        errorCode = "KEYS_CHANGED";
      } else if (!this.hasRedirect(instance, row.site_url)) {
        status = "needs_update";
        errorCode = "AUTH_REDIRECT_MISSING";
      } else {
        const active = project?.active_deployment_id
          ? this.db.getDeployment(project.active_deployment_id)
          : undefined;
        if (
          active?.status === "ready" &&
          active.trigger !== "rollback" &&
          row.applied_at &&
          active.created_at >= row.applied_at
        )
          status = "ready";
      }
    }
    if (row.status === "configured" && instance.status !== "running")
      status = "unavailable";
    const check = this.db.sqlite
      .prepare("SELECT * FROM supabase_connection_checks WHERE project_id=?")
      .get(row.project_id) as
      | {
          instance_id: string;
          deployment_id: string;
          fingerprint: string;
          checked_at: string;
          ok: number;
        }
      | undefined;
    const validCheck =
      status === "ready" &&
      check?.instance_id === instance.id &&
      Date.parse(check.checked_at) >= Date.parse(row.updated_at) &&
      check.deployment_id === project?.active_deployment_id &&
      check.fingerprint ===
        this.hash([
          row.applied_hash,
          instance.generation,
          instance.encrypted_secrets,
        ]);
    const website = project ? this.website(project) : null;
    const suggestedSiteUrl = website && !this.hasRedirect(instance, website) ? website : null;
    const verification = validCheck ? { ok: check.ok === 1, checkedAt: check.checked_at } : null;
    const delivery = this.deliveries.present(row.project_id, row.instance_id);
    // Both the panel and scoped agent diagnostics use this decision. An old
    // receipt is never evidence for a new deployment or a changed address.
    const nextStep = () => {
      if (this.store.recheck(instance)) return "rechecking";
      if (delivery?.phase === "preparing") return "wait";
      if (delivery?.phase === "checking" || this.checking(instance.id, row.project_id)) return "checking";
      if (delivery?.phase === "deploying") return "deploying";
      if (status === "pending") return "wait";
      if (status === "unavailable") return "review_service";
      if (status === "redeploy_required" || (status === "needs_update" && errorCode === "KEYS_CHANGED"))
        return this.db.hasActiveProductionDeployment(row.project_id) ? "deploying" : "redeploy";
      if (status !== "ready") return "repair";
      if (!verification) return "test";
      if (!verification.ok) return "review_test";
      return suggestedSiteUrl ? "review_address" : "verified";
    };
    return {
      delivery, nextStep: nextStep(), suggestedSiteUrl, verification,
      siteUrl: row.site_url,
      projectId: row.project_id,
      projectName: project?.name ?? row.project_id,
      instanceId: instance.id,
      instanceName: instance.name,
      apiUrl: `https://${instance.api_hostname}`,
      urlVariable: row.url_variable,
      keyVariable: row.key_variable,
      status,
      errorCode,
      serviceStatus: instance.status,
      updatedAt: row.updated_at,
    };
  }
  preview(instanceId: string | null, input: z.infer<typeof SupabaseConnectionInput>) {
    const project = this.db.getMutableProject(input.projectId);
    if (!project || !this.supportsConnection(project))
      throw conflict("Project is unavailable", "PROJECT_UNAVAILABLE");
    const instance = instanceId ? this.store.get(instanceId) : null;
    const previous = this.row(project.id);
    const defaults = this.defaults(project);
    const keys = [input.urlVariable ?? previous?.url_variable ?? defaults.urlVariable,
      input.keyVariable ?? previous?.key_variable ?? defaults.keyVariable];
    if (keys[0] === keys[1] || keys.some(k => !validEnvironmentKey(k) || ["PORT","HOSTNAME","NODE_ENV"].includes(k)))
      throw badRequest("Invalid variable names", "INVALID_ENV_KEY");
    const siteUrl = input.siteUrl ?? this.website(project);
    const actual = this.environment(project.id,keys);
    const desired = instance ? this.desired(instance, keys[1]!) : [];
    const owned = previous?.instance_id === instanceId && previous.applied_hash === this.hash(actual);
    const conflicts = keys.filter((_,i) => !owned && actual[i] !== null && actual[i] !== desired[i]);
    const changes = keys.filter((_,i) => actual[i] !== desired[i]);
    const app = parseStoredProjectAnalysis(project.source_analysis_json)?.applications
      .find(a => a.rootDirectory === project.root_directory);
    return {
      projectId: project.id, projectName: project.name, siteUrl, instanceId,
      urlVariable: keys[0]!, keyVariable: keys[1]!, conflicts, changes,
      replacement: !!(conflicts.length || (previous && previous.instance_id !== instanceId)),
      unconfirmedVariables: keys.filter(k => !app?.environmentKeys?.includes(k)),
      addRedirect: instance && !this.hasRedirect(instance,siteUrl) ? siteUrl : null,
      source: project.source_type, branch: project.repository_branch,
      liveDeploymentId: project.active_deployment_id,
      busy: this.db.hasActiveProductionDeployment(project.id),
      revision: revisionOf([appRevision(this.db,project.id), project.active_deployment_id, previous,
        instanceId, instance?.generation, instance?.encrypted_secrets, instance?.settings_json, keys,siteUrl,
        this.deliveries.present(project.id,instanceId ?? "")?.id]),
    };
  }
  addPrimaryRedirect(instanceId:string,projectId:string,siteUrl:string,queued?:import("./supabase-store.js").SupabaseJob) {
    return this.db.sqlite.transaction(()=>{
      const preparing=queued && this.db.sqlite.prepare(
        "SELECT id FROM supabase_deliveries WHERE project_id=? AND instance_id=? AND job_id=?"
      ).pluck().get(projectId,instanceId,queued.id);
      if (preparing) {
        const receipt=this.deliveries.beforeApply(projectId);
        const row=this.row(projectId);
        if (!row || row.status!=="pending" || row.site_url!==siteUrl || receipt?.id!==preparing ||
            this.hash(this.environment(projectId,[row.url_variable,row.key_variable]))!==row.expected_hash)
          throw conflict("Connection changed before sign-in update.","CONNECTION_CHANGED");
      } else this.deliveries.assertIdle(projectId);
      const link=this.get(projectId);
      if (!link || link.instanceId!==instanceId || link.suggestedSiteUrl!==siteUrl ||
          (!preparing && !["ready","redeploy_required"].includes(link.status)))
        throw conflict("Review the current app address","CONNECTION_CHANGED");
      const instance=this.store.get(instanceId);
      const settings=JSON.parse(instance.settings_json) as SupabaseSettings;
      if (settings.redirectUrls.length>=20) throw conflict("Review sign-in destinations","REDIRECT_LIMIT");
      const job=queued??this.store.enqueue(instanceId,"start");
      settings.redirectUrls.push(SupabaseSiteUrl.parse(siteUrl));
      settings.authSettingsPending=true;
      settings.authSettingsJobId=job.id;
      settings.authSettingsResumeRunning=true;
      this.store.update(instanceId,{settings_json:JSON.stringify(settings)});
      this.db.sqlite.prepare("UPDATE supabase_connections SET site_url=?,updated_at=? WHERE project_id=?")
        .run(siteUrl,new Date().toISOString(),projectId);
      this.db.sqlite.prepare("DELETE FROM supabase_connection_checks WHERE project_id=?").run(projectId);
      return job;
    }).immediate();
  }
  assertPreview(instanceId: string | null, input: z.infer<typeof SupabaseConnectionInput>) {
    if ((input.publish || input.revision) && this.preview(instanceId,input).revision !== input.revision)
      throw conflict("Review the current connection before publishing", "CONNECTION_CHANGED");
  }
  reserve(instanceId: string, input: z.infer<typeof SupabaseConnectionInput>, tokenId: string | null = null, creating = false) {
    return this.db.sqlite
      .transaction(() => {
        this.deliveries.assertIdle(input.projectId);
        this.assertPreview(creating ? null : instanceId, input);
        const project = this.db.getMutableProject(input.projectId);
        if (!project || !this.supportsConnection(project))
          throw conflict("Project is unavailable", "PROJECT_UNAVAILABLE");
        const instance = this.store.get(instanceId);
        if (instance.status === "archived")
          throw conflict("Reactivate the instance first", "INSTANCE_ARCHIVED");
        const previous = this.row(project.id);
        const defaults = this.defaults(project);
        const keys = [
          input.urlVariable ?? previous?.url_variable ?? defaults.urlVariable,
          input.keyVariable ?? previous?.key_variable ?? defaults.keyVariable,
        ];
        if (
          keys[0] === keys[1] ||
          keys.some(
            (key) =>
              !validEnvironmentKey(key) ||
              ["PORT", "HOSTNAME", "NODE_ENV"].includes(key),
          )
        )
          throw badRequest("Invalid variable names");
        if (
          previous &&
          (previous.url_variable !== keys[0] ||
            previous.key_variable !== keys[1])
        )
          throw conflict(
            "Disconnect before changing variable names",
            "CONNECTION_VARIABLES_CHANGED",
          );
        if (previous && previous.instance_id !== instanceId && !input.replace)
          throw conflict(
            "App is already linked to another instance",
            "CONNECTION_EXISTS",
          );
        const actual = this.environment(project.id, keys);
        const desired = this.desired(instance, keys[1]!);
        const actualHash = this.hash(actual);
        const owned =
          previous?.instance_id === instanceId &&
          previous.applied_hash === actualHash;
        if (
          !input.replace &&
          !owned &&
          actual.some(
            (value, index) => value !== null && value !== desired[index],
          )
        )
          throw conflict(
            "Confirm replacement of existing variables",
            "ENV_EXISTS",
          );
        const retained = this.db
          .listEnvironment(project.id)
          .filter((entry) => !keys.includes(entry.key));
        if (retained.length + 2 > 200)
          throw conflict("Too many app variables", "ENV_LIMIT");
        assertEnvironmentSize([
          ...retained.map((entry) => ({
            key: entry.key,
            value: decryptString(entry.encrypted_value, this.config.APP_SECRET),
          })),
          ...keys.map((key, index) => ({ key, value: desired[index]! })),
        ]);
        const siteUrl =
          input.siteUrl ??
          this.website(project);
        const start = () => {
          if (input.publish || input.revision || tokenId)
            this.deliveries.begin(project.id, instanceId,tokenId,!!input.publish);
        };
        if (
          previous?.instance_id === instanceId &&
          previous.site_url === siteUrl &&
          previous.status === "configured" &&
          previous.applied_hash === actualHash &&
          this.hasRedirect(instance, siteUrl) &&
          actualHash === this.hash(desired)
        ) {
          start();
          return this.present(previous);
        }
        const now = new Date().toISOString();
        this.db.sqlite
          .prepare(
            `INSERT INTO supabase_connections (project_id,instance_id,url_variable,key_variable,status,expected_hash,applied_hash,applied_at,error_code,created_at,updated_at,site_url)
        VALUES (?,?,?,?,'pending',?,NULL,NULL,NULL,?,?,?) ON CONFLICT(project_id) DO UPDATE SET instance_id=excluded.instance_id,url_variable=excluded.url_variable,key_variable=excluded.key_variable,site_url=excluded.site_url,status='pending',expected_hash=excluded.expected_hash,applied_hash=NULL,applied_at=NULL,error_code=NULL,updated_at=excluded.updated_at`,
          )
          .run(
            project.id,
            instanceId,
            keys[0],
            keys[1],
            actualHash,
            now,
            now,
            siteUrl,
          );
        start();
        return this.present(this.row(project.id)!);
      })
      .immediate();
  }
  apply(projectId: string) {
    return this.db.sqlite
      .transaction(() => {
        const row = this.row(projectId);
        if (!row) throw notFound("Connection not found");
        if (row.status !== "pending") return this.present(row);
        const agent=this.deliveries.beforeApply(projectId);
        const instance = this.store.get(row.instance_id);
        if (
          instance.status !== "running" ||
          this.store
            .jobs(instance.id)
            .some((job) => ["queued", "running"].includes(job.status))
        )
          return this.present(row);
        if (!this.db.getMutableProject(projectId))
          throw conflict("Project is unavailable", "PROJECT_UNAVAILABLE");
        if (this.db.hasActiveProductionDeployment(projectId))
          return this.present(row);
        const keys = [row.url_variable, row.key_variable];
        if (this.hash(this.environment(projectId, keys)) !== row.expected_hash)
          throw conflict(
            "App variables changed while the connection was pending",
            "ENV_CHANGED",
          );
        const settings = JSON.parse(instance.settings_json) as SupabaseSettings;
        if (
          row.site_url &&
          settings.siteUrl !== row.site_url &&
          !settings.redirectUrls.includes(row.site_url)
        ) {
          if (settings.redirectUrls.length >= 20)
            throw conflict(
              "Review sign-in destinations before linking another app",
              "REDIRECT_LIMIT",
            );
          if(agent){
            const project=this.db.getMutableProject(projectId);
            if(!project || this.website(project)!==row.site_url || agent.jobId)
              throw conflict("Review the current app address","CONNECTION_CHANGED");
            // Do not write Auth settings until the worker has rechecked both
            // the delegated domain permission and this exact pending delivery.
            const job=this.store.enqueue(instance.id,"start");
            delegateWorkerJob(this.db,job.id,agent.tokenId,
              ["agent:supabase","agent:environment","agent:domains"],
              {projectId,instanceId:instance.id,redirect:row.site_url});
            this.db.sqlite.prepare("UPDATE supabase_deliveries SET job_id=?,updated_at=? WHERE id=?")
              .run(job.id,new Date().toISOString(),agent.id);
            return this.present(row);
          }
          settings.redirectUrls.push(row.site_url);
          settings.authSettingsPending = true;
          settings.authSettingsResumeRunning = true;
          const job = this.store.enqueue(instance.id, "start");
          settings.authSettingsJobId = job.id;
          this.store.update(instance.id, {
            settings_json: JSON.stringify(settings),
          });
          return this.present(row);
        }
        const desired = this.desired(instance, keys[1]!);
        const now = new Date().toISOString();
        const entries = this.db
          .listEnvironment(projectId)
          .filter((entry) => !keys.includes(entry.key));
        keys.forEach((key, index) =>
          entries.push({
            id: newId("env"),
            project_id: projectId,
            key,
            encrypted_value: encryptString(
              desired[index]!,
              this.config.APP_SECRET,
            ),
            created_at: now,
            updated_at: now,
          }),
        );
        if (entries.length > 200)
          throw conflict("Too many app variables", "ENV_LIMIT");
        assertEnvironmentSize(
          entries.map((entry) => ({
            key: entry.key,
            value: decryptString(entry.encrypted_value, this.config.APP_SECRET),
          })),
        );
        if (!this.db.replaceEnvironmentForMutableProject(projectId, entries))
          throw conflict("App is busy", "PROJECT_UNAVAILABLE");
        this.db.sqlite
          .prepare(
            "UPDATE supabase_connections SET status='configured', applied_hash=?, applied_at=?, error_code=NULL, updated_at=? WHERE project_id=?",
          )
          .run(this.hash(desired), now, now, projectId);
        return this.present(this.row(projectId)!);
      })
      .immediate();
  }
  connect(instanceId: string, input: z.infer<typeof SupabaseConnectionInput>, tokenId: string | null = null) {
    return this.db.sqlite
      .transaction(() => {
        this.reserve(instanceId, input, tokenId);
        this.apply(input.projectId);
        this.deliveries.reconcile(this, input.projectId);
        return this.get(input.projectId)!;
      })
      .immediate();
  }
  reconcile() {
    for (const row of this.rows().filter(
      (entry) => entry.status === "pending",
    )) {
      try {
        this.apply(row.project_id);
      } catch (error) {
        const code =
          error instanceof HttpError ? error.code : "CONNECTION_FAILED";
        this.db.sqlite
          .prepare(
            "UPDATE supabase_connections SET status='error',error_code=?,updated_at=? WHERE project_id=? AND status='pending'",
          )
          .run(code, new Date().toISOString(), row.project_id);
      }
    }
    this.deliveries.reconcile(this);
  }
  disconnect(instanceId: string, projectId: string) {
    return this.db.sqlite
      .transaction(() => {
        const row = this.row(projectId);
        if (!row || row.instance_id !== instanceId)
          throw notFound("Connection not found");
        this.deliveries.assertIdle(projectId);
        const keys = [row.url_variable, row.key_variable];
        const owned =
          row.applied_hash !== null &&
          this.hash(this.environment(projectId, keys)) === row.applied_hash;
        if (
          owned &&
          !this.db.replaceEnvironmentForMutableProject(
            projectId,
            this.db
              .listEnvironment(projectId)
              .filter((entry) => !keys.includes(entry.key)),
          )
        )
          throw conflict("App is busy", "PROJECT_UNAVAILABLE");
        this.db.sqlite
          .prepare("DELETE FROM supabase_connections WHERE project_id=?")
          .run(projectId);
        return { environmentRetained: !owned, redeployRequired: owned };
      })
      .immediate();
  }
}
