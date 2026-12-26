import { CommandTimeoutError } from "../lib/command.js";
import { authorizeBackupUpload, authorizeDatabaseJob } from "./agent-worker.js";
import { HttpError } from "../lib/errors.js";
import { runningSupabaseCount, sampleSupabaseNetworks } from "./supabase-readiness.js";
import { SupabaseBackupError, SupabaseBackupPolicy } from "./supabase-backup-policy.js";
import {
  SupabaseOperations,
  SupabaseOperationError,
} from "./supabase-operations.js";
import { SupabaseWorkspace } from "./supabase-workspace.js";
import { SupabaseConnections } from "./supabase-connections.js";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { decryptString, encryptString } from "../lib/security.js";
import { CloudflareService } from "./cloudflare.js";
import { reconcileRouting } from "./routing.js";
import {
  SupabaseStore,
  type SupabaseInstance,
  type SupabaseJob,
  type SupabaseSettings,
} from "./supabase-store.js";
import {
  supabaseServices,
  rotateSupabaseKeys,
  type SupabaseSecrets,
} from "./supabase-template.js";
import {
  SupabaseRuntime,
  SupabaseNetworkCapacityError,
  SupabaseServiceError,
  type SupabaseCommand,
} from "./supabase-runtime.js";
import {
  decryptSupabaseBackup,
  encryptSupabaseBackup,
  supabaseBackupHash,
} from "./supabase-backup.js";

export class SupabaseWorker {
  private readonly store: SupabaseStore;
  private readonly connections: SupabaseConnections;
  private readonly runtime: SupabaseRuntime;
  private readonly cloudflare: CloudflareService;
  private lastReconcile = 0;
  private readonly missingSamples = new Map<string, string>();
  private lastCapacitySample = 0;
  constructor(
    private readonly config: AppConfig,
    private readonly database: Database,
    command?: SupabaseCommand,
  ) {
    this.store = new SupabaseStore(database);
    this.connections = new SupabaseConnections(config, database);
    this.runtime = new SupabaseRuntime(config, command, database);
    this.cloudflare = new CloudflareService(config, database);
  }
  private removeInterruptedArchives() {
    // A crash can leave a decrypted archive behind. Clean only known temporary
    // names derived from our own restore jobs, before considering a retry.
    const root=path.join(this.config.DATA_DIR,"supabase-backups");
    if(!fs.existsSync(root) || !fs.lstatSync(root).isDirectory())return;
    for(const instance of this.store.list()) {
      if(!/^sb_[a-f0-9]{32}$/.test(instance.id))continue;
      const dir=path.join(root,instance.id);
      if(!fs.existsSync(dir) || !fs.lstatSync(dir).isDirectory())continue;
      for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
        if(!entry.isFile())continue;
        const snapshot=/^(sbb_[a-f0-9]{32})\.tmp$/.exec(entry.name);
        if(snapshot) {
          const owned=this.database.sqlite.prepare(`
            SELECT 1 FROM supabase_jobs j JOIN supabase_backups b ON b.instance_id=j.instance_id
            WHERE j.id=? AND b.id=? AND j.instance_id=? AND j.action='backup'
          `).get(snapshot[1]!.replace(/^sbb_/,"sbj_"),snapshot[1],instance.id);
          if(owned)fs.rmSync(path.join(dir,entry.name),{force:true});
          continue;
        }
        const match=/^(sbb_[a-f0-9]{32})\.enc\.(sbj_[a-f0-9]{32})\.(verify|tmp)$/.exec(entry.name);
        if(!match)continue;
        const owned=this.database.sqlite.prepare(`
          SELECT 1 FROM supabase_jobs j JOIN supabase_backups b ON b.instance_id=j.instance_id
          LEFT JOIN supabase_operations o ON o.job_id=j.id WHERE j.id=? AND b.id=? AND j.instance_id=?
            AND (o.kind='backup-verify' OR (j.action='restore' AND j.backup_id=b.id))
        `).get(match[2],match[1],instance.id);
        if(owned)fs.rmSync(path.join(dir,entry.name),{force:true});
      }
    }
  }
  async recover() {
    this.removeInterruptedArchives();
    const verificationCandidates = (
      this.database.sqlite
        .prepare(
          `SELECT j.id,j.instance_id FROM supabase_verification_cleanup c JOIN supabase_jobs j ON j.id=c.job_id
            WHERE NOT EXISTS (SELECT 1 FROM supabase_instances i WHERE i.id=replace(j.id,'sbj_','sb_'))`,
        )
        .all() as { id: string; instance_id: string }[]
    ).map((job) => ({
      ...this.store.get(job.instance_id),
      id: job.id.replace(/^sbj_/, "sb_"),
      generation: job.id.replace(/^sbj_/, "gen_"),
    }));
    await this.runtime.recoverHelpers([
      ...this.store.list(),
      ...verificationCandidates,
    ]);
    for (const candidate of verificationCandidates) {
      await this.runtime.stop(candidate, true);
      await this.runtime.discardVolumes(candidate);
      await this.runtime.discardNetworks(candidate);
      this.database.sqlite.prepare("DELETE FROM supabase_verification_cleanup WHERE job_id=?")
        .run(candidate.id.replace(/^sb_/,"sbj_"));
    }
    // Remove only the worker's generated private temporary directories.
    for (const entry of fs.readdirSync(this.config.DATA_DIR))
      if (/^supabase-(request|validate|function)-[A-Za-z0-9]{6}$/.test(entry))
        fs.rmSync(path.join(this.config.DATA_DIR, entry), {
          recursive: true,
          force: true,
        });
    // A test request may mutate application data. Never replay an interrupted HTTP request.
    for (const row of this.database.sqlite
      .prepare(
        "SELECT j.id FROM supabase_jobs j JOIN supabase_operations o ON o.job_id=j.id WHERE j.status='running' AND o.kind='function-invoke'",
      )
      .all() as { id: string }[]) {
      this.database.sqlite
        .prepare(
          "UPDATE supabase_jobs SET status='failed',error='REQUEST_INTERRUPTED',updated_at=? WHERE id=?",
        )
        .run(new Date().toISOString(), row.id);
      const workspace = new SupabaseWorkspace(this.config, this.database);
      workspace.result(row.id, { error: "REQUEST_INTERRUPTED" });
      workspace.phase(row.id, "failed");
    }
    this.store.recover();
    fs.rmSync(path.join(this.config.DATA_DIR, "supabase-work"), {
      recursive: true,
      force: true,
    });
  }
  private secrets(instance: SupabaseInstance) {
    return JSON.parse(
      decryptString(instance.encrypted_secrets, this.config.APP_SECRET),
    ) as SupabaseSecrets;
  }
  private async ready(instance: SupabaseInstance, connectRouter = true) {
    const port = await this.runtime.start(
      instance,
      this.secrets(instance),
      connectRouter,
    );
    return port;
  }
  private async domains(instance: SupabaseInstance) {
    for (const host of [instance.api_hostname, instance.studio_hostname]) {
      // require ownership when recovering a partially provisioned DNS operation.
      const result = await this.cloudflare.ensurePreviewDnsRecord(host);
      this.store.saveDomain(host, result.zoneId, result.recordId);
    }
  }
  async processNext(): Promise<boolean> {
    if (Date.now() - this.lastCapacitySample >= 30_000) {
      this.lastCapacitySample = Date.now();
      await sampleSupabaseNetworks(this.config, this.database, this.runtime.command);
    }
    new SupabaseBackupPolicy(this.config, this.database).schedule();
    const job = this.store.claim();
    if (!job) {
      await this.reconcile();
      this.connections.reconcile();
      return false;
    }
    let instance = this.store.get(job.instance_id);
    const workspace = new SupabaseWorkspace(this.config, this.database);
    const operation = workspace.operation(job.id);
    let lastPhase = "checking";
    const phase = (value: string) => {
      lastPhase = value;
      return this.database.sqlite
        .prepare(
          "INSERT INTO supabase_job_progress VALUES(?,?) ON CONFLICT(job_id) DO UPDATE SET phase=excluded.phase",
        )
        .run(job.id, value);
    };
    const authorized=(start=false)=>{
      try {
        authorizeDatabaseJob(this.database,job,this.connections,start);
        instance=this.store.get(job.instance_id);
        return true;
      } catch(error) {
        const code=error instanceof HttpError?error.code:"ACCESS_EXPIRED";
        if(instance.status==="queued")this.store.update(instance.id,{status:"error",error:code});
        phase("failed");
        this.store.finish(job,code);
        this.connections.reconcile();
        return false;
      }
    };
    try {
      if(!authorized())return true;
      if (operation) {
        const result = await new SupabaseOperations(
          this.config,
          this.database,
          this.runtime,
        ).run(instance, job, operation);
        workspace.result(job.id, result);
        this.store.finish(job);
        this.connections.reconcile();
        return true;
      }
      phase("checking");
      if (job.action === "restore" && instance.generation !== job.id.replace(/^sbj_/,"gen_") &&
          !this.store.backupCheck(job.backup_id!)?.coverage) {
        try {
          // Keep the live routes in place until the selected archive has passed a full isolated test.
          await new SupabaseOperations(this.config,this.database,this.runtime)
            .verifyBackup(instance,job,job.backup_id!,phase);
        } catch (error) {
          phase("failed");
          this.store.finish(job,error instanceof SupabaseOperationError ? error.code : "BACKUP_VERIFY_FAILED");
          return true;
        }
      }
      if (job.action === "backup" && instance.status !== "provisioning") {
        const archive = this.backupFor(job);
        if (archive?.status === "ready" && instance.status === (job.resume_running ? "running" : "stopped")) {
          // A restart after the database resumed only needs to finish the copy.
          phase("uploading");
          await this.finishBackupJob(job);
          phase("complete");
          this.store.finish(job);
          this.connections.reconcile();
          return true;
        }
      }
      // Reject a queued backup that has already missed its window before
      // probing Docker, then check the clock again just before pausing service.
      if (job.action === "backup" && !this.maintenanceAllowed(job, false)) {
        phase("failed");
        this.store.finish(job, "BACKUP_WINDOW_MISSED");
        return true;
      }
      if (["start", "rotate", "rotate-keys", "backup"].includes(job.action)) {
        // Check before withdrawing routes, removing Auth or rotating credentials.
        // The snapshot repeats the check once the database has stopped.
        try {
          await this.runtime.checkDataVolumes(instance, job.action === "backup");
        } catch (error) {
          const code = error instanceof SupabaseServiceError ? error.code : "SUPABASE_STATUS_UNAVAILABLE";
          phase("failed");
          if (instance.status !== "running" && job.action === "start")
            this.store.update(instance.id, { status: "error", error: code });
          this.store.finish(job, code);
          this.connections.reconcile();
          return true;
        }
      }
      const settings = JSON.parse(instance.settings_json) as SupabaseSettings;
      const start = job.action === "start" && !settings.smtpPending && !settings.authSettingsPending;
      const restore = job.action === "restore" && instance.generation !== job.id.replace(/^sbj_/,"gen_");
      if (start || restore || job.action === "backup") {
        try {
          if (start || restore)
            await this.runtime.preflight(instance, runningSupabaseCount(this.database,instance.id)+1);
          if (restore || (job.action === "backup" && !this.backupFor(job)?.sha256))
            await this.runtime.diskBudget(20 * 1024 ** 3);
          if (job.action === "backup" && instance.status !== "provisioning" &&
              (this.store.backupIntent(job.id) ?? null) !== this.store.storageRevision(instance.id))
            throw new SupabaseBackupError("BACKUP_DESTINATION_CHANGED");
        } catch (error) {
          if (instance.status === "provisioning" && (restore || job.action === "backup")) throw error;
          const code = error instanceof SupabaseServiceError || error instanceof SupabaseBackupError ? error.code : "CAPACITY_CHECK_FAILED";
          phase("failed");
          if (start && instance.status !== "running")
            this.store.update(instance.id,{status:"error",error:code});
          this.store.finish(job, code);
          this.connections.reconcile();
          return true;
        }
      }
      if(!authorized(true))return true;
      if(job.action==="backup" && !this.maintenanceAllowed(job, true)) {
        phase("failed");
        this.store.finish(job,"BACKUP_WINDOW_MISSED");
        return true;
      }
      this.store.update(instance.id, { status: "provisioning", error: null });
      reconcileRouting(this.config, this.database);
      if (
        job.action === "start" &&
        (settings.smtpPending || settings.authSettingsPending)
      ) {
        await this.runtime.removeAuth(instance);
        if (
          (settings.authSettingsJobId ?? settings.smtpJobId) !== job.id ||
          (settings.authSettingsPending
            ? settings.authSettingsResumeRunning
            : settings.smtpResumeRunning)
        )
          this.store.update(instance.id, {
            status: "running",
            database_port: await this.ready(instance),
          });
        else this.store.update(instance.id, { status: "stopped" });
        if (settings.smtpPending)
          settings.smtpAppliedRevision = settings.smtpRevision ?? null;
        settings.smtpPending = false;
        settings.authSettingsPending = false;
        delete settings.authSettingsJobId;
        delete settings.authSettingsResumeRunning;
        delete settings.smtpResumeRunning;
        delete settings.smtpJobId;
        this.store.update(instance.id, {
          settings_json: JSON.stringify(settings),
        });
      } else if (job.action === "start") {
        const functionJob = this.database.sqlite
          .prepare(
            "SELECT name, encrypted_source FROM supabase_function_jobs WHERE job_id = ?",
          )
          .get(job.id) as
          { name: string; encrypted_source: string } | undefined;
        if (functionJob)
          await this.runtime.writeFunction(
            instance,
            functionJob.name,
            decryptString(functionJob.encrypted_source, this.config.APP_SECRET),
            job.id,
          );
        phase("starting");
        const port = await this.ready(instance);
        phase("routing");
        // A function update uses the instance's already-provisioned hostnames.
        // Like SMTP updates, it must not depend on refreshing provider credentials.
        if (
          !settings.functionsPending ||
          ![instance.api_hostname, instance.studio_hostname].every(
            (host) => this.store.domain(host).record_id,
          )
        )
          await this.domains(instance);
        settings.functionsPending = false;
        this.store.update(instance.id, {
          status: "running",
          database_port: port,
          settings_json: JSON.stringify(settings),
        });
      } else if (job.action === "stop" || job.action === "archive") {
        await this.runtime.stop(instance);
        if (job.action === "archive") {
          for (const host of [
            instance.api_hostname,
            instance.studio_hostname,
          ]) {
            const domain = this.store.domain(host);
            if (domain.record_id)
              await this.cloudflare.deleteDnsRecord(
                domain.zone_id,
                domain.record_id,
                host,
              );
          }
        }
        this.store.update(instance.id, {
          status: job.action === "archive" ? "archived" : "stopped",
        });
      } else if (job.action === "backup") {
        phase("backup");
        await this.backup(instance, job);
        phase("starting");
        if (job.resume_running === 1)
          this.store.update(instance.id, {
            status: "running",
            database_port: await this.ready(instance),
          });
        else this.store.update(instance.id, { status: "stopped" });
      } else if (job.action === "restore") {
        phase("restoring");
        instance = await this.restore(instance, job);
        await new SupabaseOperations(
          this.config,
          this.database,
          this.runtime,
        ).sync(instance);
        this.store.update(instance.id, {
          status: "running",
          database_port: await this.ready(instance),
        });
      } else if (job.action === "rotate-keys") {
        await this.runtime.revokeSessions(instance);
        const secrets = this.secrets(instance);
        rotateSupabaseKeys(secrets);
        this.store.update(instance.id, {
          encrypted_secrets: encryptString(
            JSON.stringify(secrets),
            this.config.APP_SECRET,
          ),
        });
        instance = this.store.get(instance.id);
        await this.runtime.stop(instance, true);
        if (job.resume_running === 1)
          this.store.update(instance.id, {
            status: "running",
            database_port: await this.ready(instance),
          });
        else this.store.update(instance.id, { status: "stopped" });
      } else if (job.action === "rotate") {
        const secrets = this.secrets(instance);
        secrets.studioPassword = randomBytes(24).toString("hex");
        this.store.update(instance.id, {
          encrypted_secrets: encryptString(
            JSON.stringify(secrets),
            this.config.APP_SECRET,
          ),
        });
        instance = this.store.get(instance.id);
        await this.runtime.removeGateway(instance);
        if (job.resume_running === 1)
          this.store.update(instance.id, {
            status: "running",
            database_port: await this.ready(instance),
          });
        else {
          await this.runtime.stop(instance);
          this.store.update(instance.id, { status: "stopped" });
        }
      }
      if (job.action === "backup") {
        phase("uploading");
        await this.finishBackupJob(job);
      }
      phase("complete");
      this.store.finish(job);
      this.connections.reconcile();
    } catch (error) {
      // Provider output, Docker errors and SQL can contain connection secrets.
      // Keep public errors bounded and free of subprocess output.
      if (operation) {
        const code =
          error instanceof SupabaseOperationError
            ? error.code
            : "OPERATION_FAILED";
        workspace.result(job.id, { ok: false, error: code });
        workspace.phase(job.id, "failed");
        if (error instanceof SupabaseOperationError && !error.preserved)
          this.store.update(instance.id, { status: "error", error: code });
        this.store.finish(job, code);
        return true;
      }
      if (
        ["backup", "restore"].includes(job.action) &&
        lastPhase !== "uploading" && job.resume_running === 1
      ) {
        try {
          this.store.update(instance.id, {
            status: "running",
            database_port: await this.ready(this.store.get(instance.id)),
          });
        } catch {
          /* Availability is not assumed after a failed recovery. */
        }
      }
      const message =
        lastPhase === "uploading" && error instanceof HttpError ? error.code :
        error instanceof SupabaseBackupError || (error instanceof SupabaseServiceError &&
            (error.code.startsWith("SUPABASE_DATA_") || error.code === "SUPABASE_DISK_REQUIRED"))
          ? error.code
          : error instanceof SupabaseNetworkCapacityError
          ? "SUPABASE_NETWORK_CAPACITY"
          : lastPhase === "uploading"
            ? "BACKUP_UPLOAD_FAILED"
            : lastPhase === "routing"
              ? "DOMAIN_SETUP_FAILED"
              : job.action === "backup"
                ? "BACKUP_CREATE_FAILED"
                : job.action === "restore"
                  ? "BACKUP_RESTORE_FAILED"
                  : lastPhase === "checking"
                    ? "CAPACITY_CHECK_FAILED"
                    : error instanceof SupabaseServiceError
                      ? error.code
                      : "SERVICE_START_FAILED";
      phase("failed");
      if (
        !["backup", "restore"].includes(job.action) ||
        this.store.get(instance.id).status === "provisioning"
      )
        this.store.update(instance.id, { status: "error", error: message });
      this.store.finish(job, message);
    } finally {
      this.database.sqlite
        .prepare("DELETE FROM supabase_function_jobs WHERE job_id = ?")
        .run(job.id);
      reconcileRouting(this.config, this.database);
      if (job.action === "backup") {
        if (this.store.get(job.instance_id).status === "running") this.finishMaintenance(job);
        this.scheduleVerification(job);
      }
    }
    return true;
  }
  private backupFor(job: SupabaseJob) {
    const backupId = job.id.replace(/^sbj_/, "sbb_");
    return this.store.backups(job.instance_id).find(b => b.id === backupId);
  }
  private finishMaintenance(job: SupabaseJob) {
    this.database.sqlite.prepare("UPDATE supabase_maintenance SET finished_at=? WHERE job_id=? AND finished_at IS NULL")
      .run(Date.now(), job.id);
  }
  private async finishBackupJob(job: SupabaseJob) {
    // Restore traffic before waiting for a potentially slow object store.
    reconcileRouting(this.config, this.database);
    this.finishMaintenance(job);
    const backup = this.backupFor(job), revision = this.store.backupIntent(job.id);
    if (!backup?.sha256 || backup.status !== "ready") throw new SupabaseBackupError("BACKUP_SOURCE_UNAVAILABLE");
    if (!revision) {
      if (this.store.storageRevision(job.instance_id)) throw new SupabaseBackupError("BACKUP_DESTINATION_CHANGED");
      return;
    }
    const evidence = this.store.backupCheck(backup.id);
    if (evidence?.currentDestination && !evidence.uploadError && revision === this.store.storageRevision(job.instance_id)) return;
    authorizeBackupUpload(this.database, job);
    await new SupabaseBackupPolicy(this.config, this.database).upload(job.instance_id, backup.id, backup.sha256, revision);
  }
  private scheduleVerification(job: SupabaseJob) {
    // Another request may have been accepted since the backup finished.
    // Automatic checks must yield without changing the outcome of that backup.
    this.database.sqlite.transaction(() => {
      const instanceId = job.instance_id;
      const instance = this.store.get(instanceId);
      if (instance.status !== "running" || this.store.hasActiveJob(instanceId)) return;
      const backup = this.backupFor(job);
      if (backup?.status !== "ready" || instance.version !== backup.version) return;
      if (new SupabaseBackupPolicy(this.config, this.database).verificationDue(instanceId)) {
        new SupabaseWorkspace(this.config, this.database).enqueue(instanceId, "backup-verify", { backupId: backup.id });
      }
    }).immediate();
  }
  private maintenanceAllowed(job: SupabaseJob, start: boolean) {
    return this.database.sqlite.transaction(()=>{
      const window=this.database.sqlite.prepare("SELECT ends_at,started_at FROM supabase_schedule_windows WHERE job_id=?")
        .get(job.id) as {ends_at:number;started_at:number|null}|undefined;
      if(!window || window.started_at!==null)return true;
      const now=Date.now();
      if (now >= window.ends_at || now < window.ends_at - 3600_000) {
        new SupabaseBackupPolicy(this.config, this.database)
          .recordMissedWindow(job.instance_id, window.ends_at - 3600_000);
        return false;
      }
      if (start) this.database.sqlite.prepare("UPDATE supabase_schedule_windows SET started_at=? WHERE job_id=?").run(now,job.id);
      return true;
    }).immediate();
  }
  private async backup(instance: SupabaseInstance, job: SupabaseJob) {
    const id = job.id.replace(/^sbj_/, "sbb_");
    const previous = this.backupFor(job);
    if (previous?.status === "ready") return;
    const directory = path.join(
      this.config.DATA_DIR,
      "supabase-backups",
      instance.id,
    );
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const source = path.join(directory, `${id}.tmp`);
    const target = path.join(directory, `${id}.enc`);
    if (previous) this.store.resumeBackup(id, instance);
    else
      this.store.addBackup({
        id,
        instance_id: instance.id,
        version: instance.version,
        generation: instance.generation,
        status: "creating",
        encrypted_secrets: instance.encrypted_secrets,
        settings_json: instance.settings_json,
        size_bytes: null,
        sha256: null,
        created_at: new Date().toISOString(),
      });
    try {
      fs.rmSync(source, { force: true });
      fs.rmSync(target, { force: true });
      await this.runtime.diskBudget(20 * 1024 ** 3);
      if (job.resume_running)
        this.database.sqlite.prepare("INSERT OR IGNORE INTO supabase_maintenance(job_id,started_at) VALUES(?,?)")
          .run(job.id, Date.now());
      await this.runtime.stop(instance);
      await this.runtime.snapshot(instance, source);
      await this.runtime.diskBudget(fs.statSync(source).size);
      await encryptSupabaseBackup(
        source,
        target,
        this.config.APP_SECRET,
        `${instance.id}:${instance.version}:${id}`,
      );
      this.store.finishBackup(
        id,
        fs.statSync(target).size,
        await supabaseBackupHash(target),
      );
    } catch (error) {
      this.store.failBackup(id);
      throw error;
    } finally {
      fs.rmSync(source, { force: true });
    }
  }
  private async restore(
    instance: SupabaseInstance,
    job: SupabaseJob,
  ): Promise<SupabaseInstance> {
    const backup = this.store
      .backups(instance.id)
      .find(
        (b) =>
          b.id === job.backup_id &&
          b.status === "ready" &&
          b.version === instance.version,
      );
    if (!backup || !/^sbb_[a-f0-9]{32}$/.test(backup.id))
      throw new Error("Invalid backup");
    const generation = job.id.replace(/^sbj_/, "gen_");
    if (instance.generation === generation) return instance;
    const file = path.join(
      this.config.DATA_DIR,
      "supabase-backups",
      instance.id,
      `${backup.id}.enc`,
    );
    if ((await supabaseBackupHash(file)) !== backup.sha256)
      throw new Error("Backup checksum mismatch");
    await this.runtime.diskBudget(
      Math.max(20 * 1024 ** 3, (backup.size_bytes ?? 0) * 4),
    );
    const temporary = `${file}.${job.id}.tmp`;
    fs.rmSync(temporary, { force: true });
    const restoredSettings = JSON.parse(
      backup.settings_json ?? instance.settings_json,
    ) as SupabaseSettings;
    const restoredSecrets = JSON.parse(
      decryptString(backup.encrypted_secrets, this.config.APP_SECRET),
    ) as SupabaseSecrets;
    if (!backup.settings_json) {
      // Legacy snapshots did not capture SMTP metadata. Never combine old credentials with a new provider.
      delete restoredSettings.smtp;
      restoredSettings.smtpSource = "disabled";
      restoredSecrets.smtpPassword = "";
    }
    restoredSettings.smtpPending = false;
    restoredSettings.authSettingsPending = false;
    delete restoredSettings.authSettingsJobId;
    delete restoredSettings.authSettingsResumeRunning;
    delete restoredSettings.smtpResumeRunning;
    delete restoredSettings.smtpJobId;
    const candidate = {
      ...instance,
      generation,
      settings_json: JSON.stringify(restoredSettings),
      encrypted_secrets: encryptString(
        JSON.stringify(restoredSecrets),
        this.config.APP_SECRET,
      ),
    };
    // Authenticate the entire archive before any container or persistent volume changes.
    await decryptSupabaseBackup(
      file,
      temporary,
      this.config.APP_SECRET,
      `${instance.id}:${instance.version}:${backup.id}`,
    );
    try {
      await this.runtime.stop(instance, true);
      await this.runtime.discardVolumes(candidate);
      await this.runtime.snapshot(candidate, temporary, true);
      await this.ready(candidate, false);
      this.store.update(instance.id, {
        generation,
        encrypted_secrets: candidate.encrypted_secrets,
        settings_json: candidate.settings_json,
      });
      return candidate;
    } catch (error) {
      await this.runtime.stop(candidate, true);
      // Old volumes were never modified; make the previous generation available again.
      await this.ready(instance);
      throw error;
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  private async observe(instance: SupabaseInstance, recovering: boolean) {
    if (recovering) await this.runtime.checkDataVolumes(instance, true);
    let gateway: string | undefined;
    for (const service of supabaseServices(instance)) {
      const container = await this.runtime.inspect(instance, service);
      if (!container?.State.Running || container.State.Health?.Status === "unhealthy")
        throw new Error("Unhealthy service");
      if (recovering) {
        if (container.Config.Labels["shelter.generation"] !== instance.generation)
          throw new Error("Supabase generation mismatch");
        if (container.State.Status === "restarting" ||
            (container.State.Health && container.State.Health.Status !== "healthy"))
          throw new SupabaseServiceError("SUPABASE_STATUS_UNAVAILABLE");
        if (service === "api-gw") gateway = container.Id;
      }
    }
    if (recovering && !gateway) throw new Error("Missing Supabase gateway");
    await this.runtime.connectRouter(instance, gateway);
  }

  private async reconcile() {
    if (Date.now() - this.lastReconcile < 15_000) return;
    this.lastReconcile = Date.now();
    for (const instance of this.store.list()) {
      if (instance.status !== "running") this.missingSamples.delete(instance.id);
      // Only a monitoring outage can schedule recovery. Never retry a failed
      // start, user stop, restore or other operation just because its code matches.
      const retry = this.store.recheck(instance);
      if (retry ? retry.next_at > Date.now() : instance.status !== "running") continue;
      if (this.store.hasActiveJob(instance.id)) continue;
      let failure: string | null = null;
      try {
        await this.observe(instance, !!retry);
        this.missingSamples.delete(instance.id);
        if (!retry) continue;
      } catch (error) {
        const missing = error instanceof CommandTimeoutError ||
          (error instanceof SupabaseServiceError && error.code === "SUPABASE_STATUS_UNAVAILABLE");
        const sample = instance.generation + ":" + instance.updated_at;
        if (!retry && missing && this.missingSamples.get(instance.id) !== sample) {
          this.missingSamples.set(instance.id, sample);
          continue;
        }
        this.missingSamples.delete(instance.id);
        failure = missing ? "SUPABASE_STATUS_UNAVAILABLE"
          : error instanceof SupabaseServiceError ? error.code : "SERVICE_START_FAILED";
      }
      this.database.sqlite.transaction(() => {
        const current = this.store.get(instance.id);
        if (current.status !== instance.status || current.generation !== instance.generation ||
            current.updated_at !== instance.updated_at || this.store.hasActiveJob(instance.id) ||
            this.store.recheck(current)?.next_at !== retry?.next_at) return;
        if (retry && !this.store.ownsDomains(current)) failure = "SERVICE_START_FAILED";
        this.store.update(instance.id, { status: failure ? "error" : "running", error: failure });
        if (!retry) this.database.sqlite.prepare(
          "DELETE FROM supabase_connection_checks WHERE instance_id=?",
        ).run(instance.id);
        if (failure === "SUPABASE_STATUS_UNAVAILABLE") {
          const delay = retry ? Math.min(120_000, retry.delay_ms * 2) : 15_000;
          this.database.sqlite.prepare(
            "INSERT INTO supabase_rechecks(instance_id,generation,next_at,delay_ms) VALUES(?,?,?,?)",
          ).run(instance.id, instance.generation, Date.now() + delay, delay);
        }
        if (!retry || !failure) reconcileRouting(this.config, this.database);
      }).immediate();
    }
    this.lastReconcile = Date.now();
  }
}
