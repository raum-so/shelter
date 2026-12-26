import { SupabaseBackupError, SupabaseBackupPolicy } from "./supabase-backup-policy.js";
import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { decryptString } from "../lib/security.js";
import {assertActiveGrant,assertInstanceGrant} from "./agent-access.js";
import {compareInventory,ImportReportInput} from "./supabase-import.js";
import { appPublicKey } from "./supabase-app-keys.js";
import { SupabaseConnections } from "./supabase-connections.js";
import {
  SupabaseStore,
  type SupabaseInstance,
  type SupabaseJob,
} from "./supabase-store.js";
import {
  SupabaseWorkspace,
  functionHash,
  type WorkspaceOperation,
} from "./supabase-workspace.js";
import { runningSupabaseCount } from "./supabase-readiness.js";
import { SupabaseNetworkCapacityError, SupabaseServiceError, SupabaseRuntime } from "./supabase-runtime.js";
import {
  decryptSupabaseBackup,
  supabaseBackupHash,
} from "./supabase-backup.js";
import type { SupabaseSecrets } from "./supabase-template.js";

export class SupabaseOperationError extends Error {
  constructor(
    readonly code: string,
    readonly preserved = true,
  ) {
    super(code);
  }
}
export class SupabaseOperations {
  private readonly workspace: SupabaseWorkspace;
  private readonly store: SupabaseStore;
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly runtime: SupabaseRuntime,
  ) {
    this.workspace = new SupabaseWorkspace(config, db);
    this.store = new SupabaseStore(db);
  }
  private secrets(instance: SupabaseInstance) {
    return JSON.parse(
      decryptString(instance.encrypted_secrets, this.config.APP_SECRET),
    ) as SupabaseSecrets;
  }
  async sync(instance: SupabaseInstance) {
    const files = await this.runtime.functionFiles(instance);
    this.db.sqlite.transaction(() => {
      for (const [name, source] of files)
        this.workspace.record(instance, name, source, "imported");
      for (const head of this.workspace.catalog(instance).functions)
        if (!files.has(head.name))
          this.workspace.removeHead(instance, head.name);
    })();
    return files;
  }
  async run(
    instance: SupabaseInstance,
    job: SupabaseJob,
    op: WorkspaceOperation,
  ) {
    const input = this.workspace.input(op),
      phase = (value: string) => this.workspace.phase(job.id, value);
    phase("checking");
    if (op.kind === "backup-upload") {
      const backup = this.store
        .backups(instance.id)
        .find((b) => b.id === input.backupId && b.status === "ready");
      if (input.tokenId) {
        assertActiveGrant(this.db, input.tokenId, ["agent:read", "agent:supabase", "agent:backup-copy"]);
        assertInstanceGrant(this.db, input.tokenId, instance.id);
      }
      // An interrupted legacy job has no approved destination. Require a
      // new review instead of sending the archive to a possibly new target.
      if (!input.storageRevision) throw new SupabaseOperationError("BACKUP_DESTINATION_CHANGED");
      if (!backup?.sha256 || backup.sha256 !== input.expectedHash)
        throw new SupabaseOperationError("BACKUP_SOURCE_UNAVAILABLE");
      phase("uploading");
      try {
        await new SupabaseBackupPolicy(this.config, this.db).upload(
          instance.id, backup.id, backup.sha256, input.storageRevision,
        );
      } catch (error) {
        throw new SupabaseOperationError(error instanceof SupabaseBackupError ? error.code : "BACKUP_UPLOAD_FAILED");
      }
      return { ok: true };
    }
    if (op.kind === "backup-destination-check") {
      const policy = new SupabaseBackupPolicy(this.config, this.db);
      if (!input.storageRevision)
        throw new SupabaseOperationError("BACKUP_DESTINATION_CHANGED");
      try {
        await policy.verifyDestination(instance.id, input.storageRevision);
      } catch (error) {
        throw new SupabaseOperationError(error instanceof SupabaseBackupError ? error.code : "BACKUP_DESTINATION_FAILED");
      }
      return { ok: true };
    }
    if (op.kind === "import-review") {
      const inventory = ImportReportInput.parse(input.inventory);
      const target = await this.runtime.inventory(instance);
      const settings = JSON.parse(instance.settings_json);
      const functions = settings.functionsEnabled ? (await this.runtime.functionFiles(instance)).size : 0;
      const linked = Boolean(this.db.sqlite.prepare("SELECT 1 FROM supabase_connections WHERE instance_id=?").get(instance.id));
      return compareInventory(inventory,target,settings,functions,linked);
    }
    if (op.kind === "functions-sync") {
      await this.sync(instance);
      return { ok: true };
    }
    if (op.kind === "function-deploy" || op.kind === "function-delete") {
      if (!input.name) throw new SupabaseOperationError("FUNCTION_INVALID");
      const files = await this.sync(instance),
        previous = files.get(input.name);
      // A worker may stop after the atomic file switch but before committing its result.
      if (
        ["activating", "health"].includes(op.phase) &&
        ((op.kind === "function-deploy" && previous === input.source) ||
          (op.kind === "function-delete" && previous === undefined))
      ) {
        await this.runtime.healthy(instance, "functions");
        return { ok: true };
      }
      if (
        (previous !== undefined ? functionHash(previous) : null) !==
        (input.expectedHash ?? null)
      )
        throw new SupabaseOperationError("FUNCTION_CHANGED");
      const settings = JSON.parse(instance.settings_json) as {
        functionsEnabled?: boolean;
      };
      if (!settings.functionsEnabled) {
        settings.functionsEnabled = true;
        instance = { ...instance, settings_json: JSON.stringify(settings) };
        this.store.update(instance.id, {
          settings_json: instance.settings_json,
        });
      }
      const secrets = this.secrets(instance);
      // Upgrade the stateless router first; no DNS operation or database restart is needed.
      await this.runtime.start(instance, secrets);
      if (op.kind === "function-deploy") {
        if (!input.source) throw new SupabaseOperationError("FUNCTION_INVALID");
        phase("validating");
        try {
          await this.runtime.validateFunction(
            instance,
            input.source,
            job.id,
            secrets,
          );
        } catch {
          throw new SupabaseOperationError("FUNCTION_VALIDATION_FAILED");
        }
      }
      phase("activating");
      try {
        if (op.kind === "function-delete")
          await this.runtime.removeFunction(instance, input.name);
        else
          await this.runtime.writeFunction(
            instance,
            input.name,
            input.source!,
            job.id,
          );
        phase("health");
        await this.runtime.healthy(instance, "functions");
      } catch {
        phase("rolling-back");
        try {
          if (previous !== undefined)
            await this.runtime.writeFunction(
              instance,
              input.name,
              previous,
              job.id,
            );
          else await this.runtime.removeFunction(instance, input.name);
          await this.runtime.healthy(instance, "functions");
        } catch {
          throw new SupabaseOperationError("FUNCTION_ROLLBACK_FAILED", false);
        }
        throw new SupabaseOperationError("FUNCTION_ACTIVATION_FAILED");
      }
      if (op.kind === "function-delete")
        this.workspace.removeHead(instance, input.name);
      else
        this.workspace.record(instance, input.name, input.source!, "deployed");
      return { ok: true };
    }
    if (op.kind === "function-invoke") {
      if (!input.name || !/^[a-z][a-z0-9_-]{0,62}$/.test(input.name))
        throw new SupabaseOperationError("FUNCTION_INVALID");
      phase("request");
      const secrets = this.secrets(instance);
      const startedAt = new Date().toISOString();
      const result = await this.runtime.request(instance, {
        url: `http://functions:9000/${input.name}${input.query ? `?${new URLSearchParams(input.query).toString()}` : ""}`,
        method: input.method,
        body: ["GET", "HEAD"].includes(input.method ?? "")
          ? undefined
          : input.body,
        token: input.auth === "none" ? undefined : secrets.anonKey,
      });
      let body = result.body;
      let logs = await this.runtime.functionLogs(instance, startedAt);
      for (const secret of Object.values(secrets))
        if (typeof secret === "string" && secret.length >= 8) {
          body = body.replaceAll(secret, "[redacted]");
          logs = logs.replaceAll(secret, "[redacted]");
        }
      return { ...result, body, logs, auth: input.auth };
    }
    if (op.kind === "connection-check") {
      const connections = new SupabaseConnections(this.config, this.db),
        link = input.projectId ? connections.get(input.projectId) : null;
      const project = input.projectId
        ? this.db.getProject(input.projectId)
        : undefined;
      const deployment = project?.active_deployment_id
        ? this.db.getDeployment(project.active_deployment_id)
        : undefined;
      if (!link || link.instanceId !== instance.id || link.status !== "ready" || !deployment?.runtime_container)
        throw new SupabaseOperationError("CONNECTION_NOT_READY");
      const probe = input.deliveryId ? { id: input.deliveryId, jobId: job.id } : undefined;
      const current = () => connections.checkRevision(instance.id, link.projectId, input.tokenId, probe);
      const revision = current();
      if (input.checkRevision && input.checkRevision !== revision)
        throw new SupabaseOperationError("CONNECTION_CHANGED");
      // Check ownership before entering an app's network namespace.
      const inspection = await this.runtime.command("docker", [
        "inspect",
        "--format",
        '{{index .Config.Labels "shelter.project"}}|{{index .Config.Labels "shelter.deployment"}}',
        deployment.runtime_container,
      ]);
      if (inspection.stdout.trim() !== `${project!.id}|${deployment.id}`)
        throw new SupabaseOperationError("CONNECTION_NOT_READY");
      if (current() !== revision) throw new SupabaseOperationError("CONNECTION_CHANGED");
      phase("request");
      let ok = false;
      try {
        const response = await this.runtime.request(instance, {
          url: `https://${instance.api_hostname}/auth/v1/health`,
          token: appPublicKey(this.secrets(instance), link.keyVariable),
          network: `container:${deployment.runtime_container}`,
        });
        ok = response.status === 200;
      } catch {
        /* A failed probe is a connection result, not a database failure. */
      }
      connections.recordCheck(project!.id, deployment.id, ok, revision, input.tokenId, probe);
      return { ok };
    }
    if (op.kind==="backup-verify" && input.tokenId) {
      assertActiveGrant(this.db,input.tokenId,["agent:read","agent:supabase"]);
      assertInstanceGrant(this.db,input.tokenId,instance.id);
    }
    if (op.kind === "backup-verify") return this.verifyBackup(instance,job,input.backupId,phase);
    throw new SupabaseOperationError("OPERATION_FAILED");
  }
  async verifyBackup(instance:SupabaseInstance,job:SupabaseJob,backupId:string | undefined,phase:(value:string)=>unknown) {
      const backup = this.store
        .backups(instance.id)
        .find((b) => b.id === backupId && b.status === "ready");
      if (!backup || backup.version !== instance.version)
        throw new SupabaseOperationError("BACKUP_INVALID");
      const file = path.join(
          this.config.DATA_DIR,
          "supabase-backups",
          instance.id,
          `${backup.id}.enc`,
        ),
        temporary = `${file}.${job.id}.verify`;
      const candidate = {
        ...instance,
        // Container and network names are based on instance ID, not generation.
        // A verification must have its own identity as well as its own volumes.
        id: job.id.replace(/^sbj_/, "sb_"),
        generation: job.id.replace(/^sbj_/, "gen_"),
        encrypted_secrets: backup.encrypted_secrets,
        settings_json: backup.settings_json ?? instance.settings_json,
      };
      if (candidate.id === instance.id || !/^sb_[a-f0-9]{32}$/.test(candidate.id) || !/^sbb_[a-f0-9]{32}$/.test(backup.id) ||
        this.db.sqlite.prepare("SELECT 1 FROM supabase_instances WHERE id=?").get(candidate.id))
        throw new SupabaseOperationError("BACKUP_INVALID");
      const cleanup = async () => {
        await this.runtime.stop(candidate, true);
        await this.runtime.discardVolumes(candidate);
        await this.runtime.discardNetworks(candidate);
        this.db.sqlite.prepare("DELETE FROM supabase_verification_cleanup WHERE job_id=?").run(job.id);
      };
      let created = false;
      fs.rmSync(temporary,{force:true});
      try {
        phase("verifying");
        if ((await supabaseBackupHash(file)) !== backup.sha256)
          throw new Error("Invalid checksum");
        try {
          await this.runtime.diskBudget(Math.max(20 * 1024 ** 3, (backup.size_bytes ?? 0) * 4));
          await this.runtime.preflight(candidate, runningSupabaseCount(this.db) + 1);
        } catch (error) {
          // A blocked test says nothing about the health of the last verified archive.
          throw new SupabaseOperationError(error instanceof SupabaseServiceError ? error.code : "CAPACITY_CHECK_FAILED");
        }
        await decryptSupabaseBackup(
          file,
          temporary,
          this.config.APP_SECRET,
          `${instance.id}:${instance.version}:${backup.id}`,
        );
        phase("test-restore");
        // Record ownership before creating even the first temporary network.
        this.db.sqlite.prepare("INSERT OR IGNORE INTO supabase_verification_cleanup(job_id) VALUES(?)").run(job.id);
        created = true;
        await this.runtime.stop(candidate, true);
        await this.runtime.discardVolumes(candidate);
        // Restored cron jobs and webhooks must never call the live app or external services.
        await this.runtime.ensureTestNetworks(candidate);
        await this.runtime.snapshot(candidate, temporary, true);
        await this.runtime.startIsolated(candidate, this.secrets(candidate), instance.id);
        const response = await this.runtime.request(candidate, {
          url: "http://auth:9999/health",
          token: this.secrets(candidate).anonKey,
        });
        if (response.status !== 200) throw new Error("Restore probe failed");
        phase("testing-data");
        const checks = await this.runtime.verifyIsolatedData(candidate, this.secrets(candidate));
        await cleanup();
        created = false;
        const now = new Date().toISOString();
        this.db.sqlite.transaction(() => {
        this.db.sqlite
          .prepare(
            "INSERT INTO supabase_backup_checks(backup_id,checked_at,restored_at) VALUES(?,?,?) ON CONFLICT(backup_id) DO UPDATE SET checked_at=excluded.checked_at,restored_at=excluded.restored_at,error=CASE WHEN error='BACKUP_VERIFY_FAILED' THEN NULL ELSE error END",
          )
          .run(backup.id, now, now);
        this.db.sqlite.prepare(`INSERT INTO supabase_backup_evidence(backup_id,verified_sha,sampled_file) VALUES(?,?,?)
          ON CONFLICT(backup_id) DO UPDATE SET verified_sha=excluded.verified_sha,sampled_file=excluded.sampled_file,restore_error=NULL`)
          .run(backup.id,backup.sha256,Number(checks.restoredFile));
        }).immediate();
        return { ok: true, restoredAt: now, checks };
      } catch (error) {
        if (error instanceof SupabaseOperationError) throw error;
        if (error instanceof SupabaseNetworkCapacityError) throw new SupabaseOperationError("SUPABASE_NETWORK_CAPACITY");
        this.db.sqlite
          .prepare(
            "INSERT INTO supabase_backup_checks(backup_id,error) VALUES(?,'BACKUP_VERIFY_FAILED') ON CONFLICT(backup_id) DO UPDATE SET error=excluded.error",
          )
          .run(backup.id);
        this.db.sqlite.prepare("INSERT INTO supabase_backup_evidence(backup_id,restore_error) VALUES(?,'BACKUP_VERIFY_FAILED') ON CONFLICT(backup_id) DO UPDATE SET restore_error=excluded.restore_error")
          .run(backup.id);
        throw new SupabaseOperationError("BACKUP_VERIFY_FAILED");
      } finally {
        fs.rmSync(temporary, { force: true });
        if (created) await cleanup();
      }
  }
}
