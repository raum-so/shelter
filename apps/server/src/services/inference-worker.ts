import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { CommandTimeoutError } from "../lib/command.js";
import { conflict, HttpError } from "../lib/errors.js";
import { decryptString } from "../lib/security.js";
import { deployCurrent } from "../routes/projects.js";
import type { DeploymentRow } from "../types/models.js";
import { appRevision, SupabaseDeliveries } from "./supabase-delivery.js";
import { admitModel, modelCapacity, modelDigest, type ModelSpec } from "./inference-catalog.js";
import {
  modelEnv,
  ModelStore,
  parseSpec,
  pending,
  type ModelBinding,
  type ModelJob,
  type ModelRow,
} from "./inference-store.js";
import { ModelRuntime, relayName } from "./inference-runtime.js";

const now = () => new Date().toISOString();
type Executor = Pick<ModelRuntime, keyof ModelRuntime>;
const installs = new Set(["model-create", "model-start", "model-update"]);
const awaitingSample = new Set(["waiting-metrics", "waiting-activation"]);
const terminal = new Set(["completed", "failed", "cancelled"]);
export class ModelWorker {
  private readonly store: ModelStore;
  private nextMonitor = 0;
  private readonly monitorRetry = new Map<string, number>();
  private observing: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private transfer: Promise<void> | null = null;
  private pausing = false;
  private prepared: { jobId: string; image: string; verified?: { digest: string; at: number } } | undefined;
  async drain() {
    this.pausing = true;
    try {
      this.abort?.abort();
      await Promise.all([this.transfer, this.observing]);
    } finally {
      this.pausing = false;
    }
  }
  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly runtime: Executor = new ModelRuntime(config),
  ) {
    this.store = new ModelStore(config, db);
  }
  stop() {
    this.pausing = true;
    this.abort?.abort();
  }
  private jobs(where: string) {
    return this.db.sqlite
      .prepare(`SELECT * FROM inference_jobs WHERE ${where} ORDER BY rowid`)
      .all() as ModelJob[];
  }
  private key(row: ModelRow) {
    return decryptString(row.encrypted_key, this.config.APP_SECRET);
  }
  private phase(job: ModelJob, phase: string, code: string | null = null) {
    this.db.sqlite.transaction(() => {
      this.db.sqlite
        .prepare("UPDATE inference_jobs SET phase=?,error_code=?,updated_at=? WHERE id=?")
        .run(phase, code, now(), job.id);
      if (["downloading", "preparing-runtime", "verifying", "warming"].includes(phase))
        this.db.sqlite
          .prepare("UPDATE inference_models SET state=?,updated_at=? WHERE id=?")
          .run(phase, now(), job.model_id);
    })();
  }
  private authorize(job: ModelJob) {
    if (this.store.job(job.id).cancel) throw conflict("Model operation cancelled.", "MODEL_CANCELLED");
    this.store.authorize(job);
    if (job.project_id) {
      new SupabaseDeliveries(this.db).assertIdle(job.project_id);
      const project = this.db.getMutableProject(job.project_id);
      if (
        !project ||
        appRevision(this.db, job.project_id) !== job.app_revision ||
        project.active_deployment_id !== job.previous_deployment_id
      )
        throw conflict("The reviewed app changed.", "MODEL_CHANGED");
    }
  }
  beforeBuild(deploymentId: string) {
    const job = this.db.sqlite
      .prepare("SELECT * FROM inference_jobs WHERE deployment_id=?")
      .get(deploymentId) as ModelJob | undefined;
    if (!job) return;
    if (job.phase !== "deploying") throw conflict("Connection is no longer current.", "MODEL_CHANGED");
    this.authorize(job);
  }
  environment(deployment: DeploymentRow | undefined) {
    if (!deployment || deployment.deployment_scope === "preview") return null;
    const link = this.db.sqlite
      .prepare("SELECT * FROM inference_bindings WHERE project_id=?")
      .get(deployment.project_id) as ModelBinding | undefined;
    if (!link) return null;
    if (link.stage !== "active") {
      const job = this.store.job(link.job_id);
      const candidate = job.deployment_id === deployment.id;
      if (candidate) this.beforeBuild(deployment.id);
      if ((link.stage === "pending" && !candidate) || (link.stage === "removing" && candidate)) return null;
    }
    if (!deployment.runtime_kind || ["static", "files"].includes(deployment.runtime_kind))
      throw conflict("A model needs a server runtime.", "MODEL_SERVER_REQUIRED");
    if (this.db.listEnvironment(deployment.project_id).some((e) => modelEnv.includes(e.key)))
      throw conflict("Review the existing model variables.", "MODEL_ENV_CONFLICT");
    return {
      SHELTER_AI_URL: "http://" + relayName(link.id) + ":8700",
      SHELTER_AI_TOKEN: decryptString(link.encrypted_token, this.config.APP_SECRET),
    };
  }
  private async relay(model: ModelRow, link: ModelBinding) {
    const spec = parseSpec(model.active_json ?? model.desired_json);
    await this.runtime.gateway(model.id, spec.task, this.key(model), {
      id: link.id,
      projectId: link.project_id,
      token: decryptString(link.encrypted_token, this.config.APP_SECRET),
    });
  }
  private async prepareApp(job: ModelJob, model: ModelRow) {
    const link = this.store.bindings(model.id).find((b) => b.job_id === job.id);
    if (!link || !job.project_id) throw conflict("Connection changed.", "MODEL_CHANGED");
    if (job.kind === "model-bind") {
      if (!model.active_job_id || model.state !== "ready")
        throw conflict("Start the model first.", "MODEL_NOT_READY");
      if (!model.checked_at || Date.now() - Date.parse(model.checked_at) > 90_000) {
        await this.runtime.probe(model.id, model.active_job_id, AbortSignal.timeout(42_000));
        this.authorize(job);
        await this.runtime.switch(model.id, model.active_job_id);
        this.db.sqlite
          .prepare("UPDATE inference_models SET checked_at=?,tested_at=? WHERE id=?")
          .run(now(), now(), model.id);
      }
      await this.relay(model, link);
    }
    this.db.sqlite
      .transaction(() => {
        this.authorize(job);
        const deployment = deployCurrent(this.db, link.project_id, {});
        this.db.sqlite
          .prepare("UPDATE inference_jobs SET phase='deploying',deployment_id=?,updated_at=? WHERE id=?")
          .run(deployment.id, now(), job.id);
      })
      .immediate();
  }
  private async finishApp(job: ModelJob, success: boolean) {
    const link = this.store.bindings(job.model_id).find((b) => b.job_id === job.id);
    if (!link) return;
    const remove = (job.kind === "model-unbind") === success;
    if (remove) await this.runtime.removeRelay(link.id);
    this.db.sqlite
      .prepare(
        remove
          ? "DELETE FROM inference_bindings WHERE id=?"
          : "UPDATE inference_bindings SET stage='active' WHERE id=?",
      )
      .run(link.id);
  }
  async reconcileApps() {
    for (const job of this.jobs("phase='deploying'")) {
      const deployment = this.db.getDeployment(job.deployment_id!);
      if (deployment && !["ready", "failed", "cancelled"].includes(deployment.status)) continue;
      // Activation and the grant check happened in the deployment transaction.
      // A late revocation cannot rewind a previously approved live deployment.
      const ok = deployment?.status === "ready";
      await this.finishApp(job, ok);
      this.phase(
        job,
        ok ? "completed" : "failed",
        ok ? null : deployment?.status === "cancelled" ? "DEPLOYMENT_CANCELLED" : "DEPLOYMENT_FAILED",
      );
    }
  }
  private inUse(digest: string) {
    const active = this.db.sqlite
      .prepare("SELECT active_json FROM inference_models WHERE active_json IS NOT NULL")
      .pluck()
      .all() as string[];
    return active.some((value) => modelDigest(parseSpec(value)) === digest);
  }
  // An incomplete download or failed integrity check can be retried from
  // scratch. Never disturb the volume under a serving runtime, even if a
  // concurrent start just detected damage.
  private async discardPartial(job: ModelJob, code: string) {
    if (
      !["requested", "downloading", "preparing-runtime", "downloaded", "verifying"].includes(job.phase) &&
      !awaitingSample.has(job.phase)
    )
      return;
    const spec = parseSpec(this.store.get(job.model_id).desired_json);
    const digest = modelDigest(spec);
    if (code === "MODEL_CHECKSUM")
      this.db.sqlite.prepare("UPDATE inference_weights SET verified=0 WHERE digest=?").run(digest);
    const partial = this.db.sqlite
      .prepare("SELECT 1 FROM inference_weights WHERE digest=? AND verified=0")
      .get(digest);
    if (!partial || this.inUse(digest)) return;
    await this.runtime.removeWeights(spec);
    this.db.sqlite.prepare("DELETE FROM inference_weights WHERE digest=? AND verified=0").run(digest);
  }
  private async collect() {
    const refs = new Set<string>();
    const models = this.db.sqlite
      .prepare("SELECT desired_json,active_json FROM inference_models")
      .all() as Pick<ModelRow, "desired_json" | "active_json">[];
    for (const m of models)
      for (const value of [m.active_json, m.desired_json]) if (value) refs.add(modelDigest(parseSpec(value)));
    const weights = this.db.sqlite
      .prepare("SELECT spec_json FROM inference_weights")
      .pluck()
      .all() as string[];
    for (const value of weights) {
      const spec = parseSpec(value),
        digest = modelDigest(spec);
      if (refs.has(digest)) continue;
      await this.runtime.removeWeights(spec);
      this.db.sqlite.prepare("DELETE FROM inference_weights WHERE digest=?").run(digest);
    }
  }
  private async install(job: ModelJob, model: ModelRow, signal: AbortSignal, downloadOnly: boolean) {
    const spec = parseSpec(model.desired_json),
      digest = modelDigest(spec);
    admitModel(this.config, this.db, spec, this.prepared?.jobId === job.id);
    const verified = this.db.sqlite
      .prepare("SELECT verified FROM inference_weights WHERE digest=?")
      .pluck()
      .get(digest);
    if (verified !== 1 && job.phase !== "downloaded") {
      this.phase(job, "downloading");
      this.db.sqlite.prepare("UPDATE worker_progress SET completed_bytes=0 WHERE id=?").run(job.id);
      this.db.sqlite
        .prepare("INSERT OR IGNORE INTO inference_weights VALUES(?,?,0)")
        .run(digest, model.desired_json);
      if (verified === 0) {
        if (this.inUse(digest))
          throw conflict("Stop the affected models before replacing their files.", "MODEL_CHECKSUM");
        await this.runtime.removeWeights(spec);
      }
      await this.runtime.weights(spec, job.id, "download", signal, (bytes) => {
        try {
          this.db.sqlite.transaction(() => {
            this.db.sqlite
              .prepare("UPDATE inference_jobs SET updated_at=? WHERE id=? AND phase='downloading'")
              .run(now(), job.id);
            this.db.sqlite
              .prepare(
                `INSERT INTO worker_progress(id,completed_bytes) VALUES(?,?)
              ON CONFLICT(id) DO UPDATE SET completed_bytes=excluded.completed_bytes`,
              )
              .run(job.id, bytes);
          })();
        } catch {
          /* Progress is advisory. A failed write must not crash the Docker stream. */
        }
      });
    }
    this.authorize(job);
    if (this.prepared?.jobId !== job.id) {
      this.phase(job, "preparing-runtime");
      let lastUpdate = 0;
      const image = await this.runtime.prepare(spec, signal, () => {
        if (Date.now() - lastUpdate < 5_000) return;
        lastUpdate = Date.now();
        try {
          this.db.sqlite
            .prepare("UPDATE inference_jobs SET updated_at=? WHERE id=? AND phase='preparing-runtime'")
            .run(now(), job.id);
        } catch {
          /* Do not abort a build if a progress sample is delayed. */
        }
      });
      this.authorize(job);
      this.prepared = { jobId: job.id, image };
    }
    if (downloadOnly) {
      this.phase(job, "downloaded");
      return;
    }
    const { image, verified: recent } = this.prepared;
    // Verification itself can outlast the host sample on a busy server.
    // Reuse only this worker's just-completed pass for this exact job and
    // immutable digest. Restarting, a long pause or invalidation forces a read.
    const age = recent ? Date.now() - recent.at : Infinity;
    if (verified !== 1 || recent?.digest !== digest || age < 0 || age > 120_000) {
      this.phase(job, "verifying");
      await this.runtime.weights(spec, job.id, "verify", signal);
      this.db.sqlite.prepare("UPDATE inference_weights SET verified=1 WHERE digest=?").run(digest);
      this.prepared.verified = { digest, at: Date.now() };
    }
    this.authorize(job);
    // A long build or checksum pass can outlast the last host sample.
    // Preserve the staged image, but never start it without fresh headroom.
    if (modelCapacity(this.config, this.db, spec, true).reason === "MODEL_METRICS_UNAVAILABLE") {
      this.phase(job, "waiting-activation");
      return;
    }
    admitModel(this.config, this.db, spec, true);
    this.prepared = undefined;
    this.phase(job, "warming");
    await this.runtime.start(spec, model.id, job.id, this.key(model), signal, image);
    const probe = await this.runtime.probe(model.id, job.id, signal, false, true);
    for (const link of this.store.bindings(model.id)) await this.relay(model, link);
    this.db.sqlite
      .transaction(() => {
        this.authorize(job);
        this.phase(job, "switching");
      })
      .immediate();
    await this.runtime.switch(model.id, job.id);
    this.db.sqlite
      .transaction(() => {
        this.authorize(job);
        this.db.sqlite
          .prepare(
            `UPDATE inference_models SET active_job_id=?,active_json=desired_json,
        state='ready',error_code=NULL,checked_at=?,tested_at=?,updated_at=?,example_json=?,metrics_json=NULL WHERE id=?`,
          )
          .run(job.id, now(), now(), now(), JSON.stringify({ ...probe, sample: 1 }), model.id);
        this.phase(job, "cleanup");
      })
      .immediate();
  }
  private async test(job: ModelJob, model: ModelRow, signal: AbortSignal) {
    this.phase(job, "testing");
    const probe = await this.runtime.probe(model.id, model.active_job_id!, signal, job.sample === 2);
    this.authorize(job);
    this.db.sqlite.transaction(() => {
      this.db.sqlite
        .prepare(
          `UPDATE inference_models SET state='ready',checked_at=?,tested_at=?,example_json=?,updated_at=?,error_code=NULL WHERE id=?`,
        )
        .run(now(), now(), JSON.stringify({ ...probe, sample: job.sample }), now(), model.id);
      this.phase(job, "completed");
    })();
  }
  private async cleanup(job: ModelJob) {
    if (job.previous_job_id) await this.runtime.removeRuntime(job.previous_job_id);
    await this.collect();
    this.phase(job, "completed");
  }
  private async retire(job: ModelJob) {
    const id = job.model_id;
    for (const link of this.store.bindings(id)) await this.runtime.removeRelay(link.id);
    await this.runtime.removeRouter(id);
    if (job.previous_job_id) await this.runtime.removeRuntime(job.previous_job_id);
    if (job.kind === "model-delete") await this.runtime.removeNetwork(id);
    this.db.sqlite
      .transaction(() => {
        if (job.kind === "model-delete")
          this.db.sqlite.prepare("DELETE FROM inference_models WHERE id=?").run(id);
        else
          this.db.sqlite
            .prepare(
              `UPDATE inference_models SET state='stopped',active_job_id=NULL,active_json=NULL,
        checked_at=NULL,desired_json=COALESCE(active_json,desired_json),updated_at=? WHERE id=?`,
            )
            .run(now(), id);
        this.phase(job, "cleanup");
      })
      .immediate();
  }
  private async fail(job: ModelJob, code: string) {
    if (installs.has(job.kind)) {
      if (this.prepared?.jobId === job.id) this.prepared = undefined;
      await this.runtime.removeHelper(job.id);
      if (job.previous_job_id && job.phase === "switching")
        await this.runtime.switch(job.model_id, job.previous_job_id);
      await this.runtime.removeRuntime(job.id);
      if (!job.previous_job_id) {
        for (const link of this.store.bindings(job.model_id)) await this.runtime.removeRelay(link.id);
        await this.runtime.removeRouter(job.model_id);
      }
      await this.discardPartial(job, code);
    }
    if (job.project_id) await this.finishApp(job, false);
    const cancelled = code === "MODEL_CANCELLED";
    this.db.sqlite
      .transaction(() => {
        if (
          installs.has(job.kind) ||
          (job.kind === "model-test" && !cancelled && code !== "MODEL_BUSY" && code !== "ACCESS_EXPIRED")
        ) {
          const state = job.previous_job_id
            ? installs.has(job.kind)
              ? "ready"
              : "degraded"
            : cancelled
              ? "stopped"
              : "failed";
          this.db.sqlite
            .prepare("UPDATE inference_models SET state=?,error_code=?,updated_at=? WHERE id=?")
            .run(state, cancelled ? null : code, now(), job.model_id);
        }
        this.phase(job, cancelled ? "cancelled" : "failed", code);
      })
      .immediate();
  }
  private async restore(job: ModelJob) {
    if (job.phase === "deploying" || terminal.has(job.phase)) return;
    if (job.phase === "retiring") {
      await this.retire(job);
      return this.cleanup(job);
    }
    if (job.phase === "cleanup") return this.cleanup(job);
    if (job.phase === "requested" || job.phase === "downloaded" || awaitingSample.has(job.phase)) return;
    if (job.cancel || job.attempts >= 3)
      return this.fail(job, job.cancel ? "MODEL_CANCELLED" : "MODEL_INTERRUPTED");
    if (installs.has(job.kind)) {
      if (this.prepared?.jobId === job.id) this.prepared = undefined;
      await this.runtime.removeHelper(job.id);
      if (job.previous_job_id && job.phase === "switching")
        await this.runtime.switch(job.model_id, job.previous_job_id);
      await this.runtime.removeRuntime(job.id);
    }
    this.phase(job, "requested");
  }
  private async refreshStorage() {
    const known = this.db.sqlite.prepare("SELECT digest FROM inference_weights").pluck().all() as string[];
    if (!known.length) return;
    const present = await this.runtime.storedWeights().catch(() => null);
    if (!present) return;
    const missing = new Set(known.filter(digest => !present.has(digest)));
    if (!missing.size) return;
    this.db.sqlite.transaction(() => {
      const invalidate = this.db.sqlite.prepare("UPDATE inference_weights SET verified=0 WHERE digest=?");
      for (const digest of missing) invalidate.run(digest);
      for (const job of this.jobs("phase IN ('downloaded','waiting-activation')")) {
        const spec = parseSpec(this.store.get(job.model_id).desired_json);
        if (installs.has(job.kind) && missing.has(modelDigest(spec))) this.phase(job, "requested");
      }
    }).immediate();
  }
  async recover() {
    this.prepared = undefined;
    await this.refreshStorage();
    for (const job of this.jobs(pending)) await this.restore(job);
    await this.reconcileApps();
    // Restore in-memory routing one model at a time. A slow cold start
    // must not delay the deployment queue or the analytics receiver.
    this.db.sqlite
      .prepare("UPDATE inference_models SET checked_at=NULL WHERE active_job_id IS NOT NULL")
      .run();
    this.nextMonitor = 0;
    this.monitorRetry.clear();
  }
  async processNext(backgroundDownload = false) {
    if (this.observing || this.pausing) return false;
    if (this.transfer) {
      await this.observe(backgroundDownload);
      return false;
    }
    const job = this.jobs(pending + " AND phase!='deploying'")[0];
    if (!job) {
      await this.observe(backgroundDownload);
      return false;
    }
    if (job.phase !== "requested" && job.phase !== "downloaded" && !awaitingSample.has(job.phase)) {
      await this.restore(job);
      return true;
    }
    if (installs.has(job.kind)) {
      // Metrics collection starts asynchronously on boot. Waiting for the
      // first sample must not count as another interrupted installation.
      const staged = job.phase === "downloaded" || job.phase === "waiting-activation";
      const spec = parseSpec(this.store.get(job.model_id).desired_json);
      if (
        !job.cancel &&
        modelCapacity(this.config, this.db, spec, this.prepared?.jobId === job.id).reason ===
          "MODEL_METRICS_UNAVAILABLE"
      ) {
        try {
          this.authorize(job);
        } catch {
          await this.fail(job, "ACCESS_EXPIRED");
          return true;
        }
        if (!awaitingSample.has(job.phase)) {
          this.phase(job, staged ? "waiting-activation" : "waiting-metrics");
        } else if (
          Date.now() - Date.parse(job.updated_at) >=
          Math.max(120_000, this.config.METRICS_INTERVAL_SECONDS * 3000)
        ) {
          await this.fail(job, "MODEL_METRICS_UNAVAILABLE");
          return true;
        }
        await this.observe(backgroundDownload);
        return false;
      }
      if (awaitingSample.has(job.phase)) {
        job.phase = staged ? "downloaded" : "requested";
        this.phase(job, job.phase);
      }
    }
    if (backgroundDownload && this.prepared?.jobId !== job.id && installs.has(job.kind)) {
      // Weight transfer and managed image preparation may overlap other
      // work. Verification, warm-up and all changes to routing are serialized.
      this.transfer = this.execute(job, true)
        .catch(() => {})
        .finally(() => {
          this.transfer = null;
        });
      return true;
    }
    await this.execute(job, false);
    return true;
  }
  private async execute(job: ModelJob, downloadOnly: boolean) {
    const controller = new AbortController();
    this.abort = controller;
    if (job.phase !== "downloaded")
      this.db.sqlite
        .prepare(
          "UPDATE inference_jobs SET attempts=attempts+1,started_at=COALESCE(started_at,?),updated_at=? WHERE id=?",
        )
        .run(now(), now(), job.id);
    const watch = setInterval(() => {
      try {
        this.authorize(job);
      } catch {
        controller.abort();
      }
    }, 1000);
    watch.unref();
    try {
      this.authorize(job);
      const model = this.store.get(job.model_id);
      if (installs.has(job.kind)) await this.install(job, model, controller.signal, downloadOnly);
      else if (job.kind === "model-test") await this.test(job, model, controller.signal);
      else if (job.project_id) await this.prepareApp(job, model);
      else {
        this.db.sqlite
          .transaction(() => {
            this.authorize(job);
            this.phase(job, "retiring");
          })
          .immediate();
        await this.retire(job);
      }
      if (this.store.job(job.id).phase === "cleanup") await this.cleanup(job);
    } catch (error) {
      const current = this.store.job(job.id);
      if (["cleanup", "retiring", "deploying"].includes(current.phase)) throw error;
      if (this.pausing && !current.cancel && installs.has(job.kind)) {
        await this.restore(current);
        return;
      }
      const code = current.cancel
        ? "MODEL_CANCELLED"
        : controller.signal.aborted
          ? "ACCESS_EXPIRED"
          : error instanceof HttpError
            ? error.code
            : "MODEL_RUNTIME_FAILED";
      await this.fail(current, code);
    } finally {
      clearInterval(watch);
      this.abort = null;
    }
  }
  private async observe(background: boolean) {
    if (!background) return this.monitor();
    // A cold gateway may need to load, perform a prediction and restore its
    // routes. Keep this single-flight with other model work, without blocking
    // the app queue. drain() still waits for the check before an update.
    this.observing = this.monitor()
      .catch(() => {
        this.nextMonitor = Date.now() + 10_000;
      })
      .finally(() => {
        this.observing = null;
      });
  }
  private async monitor() {
    const at = Date.now();
    if (at < this.nextMonitor) return;
    // A busy or slow model must not monopolize checks for all other apps.
    for (const [id, retry] of this.monitorRetry) if (retry <= at) this.monitorRetry.delete(id);
    const candidates = this.db.sqlite
      .prepare(
        `SELECT id FROM inference_models WHERE active_job_id IS NOT NULL
      AND (checked_at IS NULL OR checked_at<?) AND id NOT IN (SELECT model_id FROM inference_jobs WHERE ${pending})
      ORDER BY checked_at,id LIMIT 50`,
      )
      .all(new Date(at - 30_000).toISOString()) as { id: string }[];
    const candidate = candidates.find(({ id }) => !this.monitorRetry.has(id));
    const row = candidate ? this.store.get(candidate.id) : undefined;
    this.nextMonitor = Date.now() + (row ? 500 : 5_000);
    if (row) {
      try {
        const links = this.store.bindings(row.id);
        const sample = () =>
          this.runtime.sample(
            row.id,
            row.active_job_id!,
            links.map((b) => b.id),
          );
        const { selected, ...metrics } = await sample().catch(async (error) => {
          // A gateway is stateless and can be recreated. A missing runtime
          // or unowned resource needs an explicit repair decision.
          if (!(error instanceof HttpError) || error.code !== "MODEL_GATEWAY_UNAVAILABLE") throw error;
          const current = this.store.get(row.id);
          if (current.revision !== row.revision || !row.active_json) throw error;
          await this.runtime.gateway(row.id, parseSpec(row.active_json).task, this.key(row));
          for (const link of links) await this.relay(row, link);
          return sample();
        });
        if (
          !selected ||
          row.state === "degraded" ||
          !row.tested_at ||
          Date.now() - Date.parse(row.tested_at) > 300_000
        ) {
          // The gateway allows a 30s CPU prediction. Its outer deadline
          // must also cover the Docker control call and cold DNS resolution.
          const deadline = AbortSignal.timeout(42_000);
          try {
            await this.runtime.probe(row.id, row.active_job_id!, deadline, false, !selected);
          } catch (error) {
            if (deadline.aborted) throw new CommandTimeoutError("docker", 42_000);
            throw error;
          }
          if (this.store.get(row.id).revision !== row.revision) return;
          if (!selected) await this.runtime.switch(row.id, row.active_job_id!);
          this.db.sqlite
            .prepare(
              `UPDATE inference_models SET state='ready',tested_at=?,
            error_code=CASE WHEN state='degraded' THEN NULL ELSE error_code END WHERE id=? AND revision=?`,
            )
            .run(now(), row.id, row.revision);
        }
        this.db.sqlite
          .prepare("UPDATE inference_models SET metrics_json=?,checked_at=? WHERE id=? AND revision=?")
          .run(JSON.stringify(metrics), now(), row.id, row.revision);
      } catch (error) {
        // A missing telemetry sample is not a failed inference. Retain the
        // last real check, which naturally expires, and give the queue a turn.
        if (
          error instanceof CommandTimeoutError ||
          (error instanceof HttpError &&
            ["MODEL_METRICS_UNAVAILABLE", "MODEL_DOCKER_UNAVAILABLE"].includes(error.code))
        ) {
          this.monitorRetry.set(row.id, Date.now() + 10_000);
          return;
        }
        if (error instanceof HttpError && error.code === "MODEL_BUSY") {
          this.monitorRetry.set(row.id, Date.now() + 5_000);
          return;
        }
        this.db.sqlite
          .prepare(
            `UPDATE inference_models SET state='degraded',error_code='MODEL_PREDICTION',checked_at=?
          WHERE id=? AND revision=? AND state IN ('ready','degraded')`,
          )
          .run(now(), row.id, row.revision);
      }
    }
  }
}
