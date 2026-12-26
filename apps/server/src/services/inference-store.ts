import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { encryptString, newId } from "../lib/security.js";
import type { AgentScope } from "../types/models.js";
import { assertActiveGrant, assertModelGrant, assertProjectGrant } from "./agent-access.js";
import {
  admitModel,
  inspectRepository,
  modelCapacity,
  modelSpec,
  modelSummary,
  type ModelSpec,
} from "./inference-catalog.js";
import { appRevision, SupabaseDeliveries } from "./supabase-delivery.js";

export const modelId = z.string().regex(/^mdl_[a-f0-9]{32}$/);
const projectId = z.string().regex(/^prj_[a-f0-9]{32}$/);
const reviewId = z.string().regex(/^mrv_[a-f0-9]{32}$/);
export const modelActions = [
  z.strictObject({ kind: z.literal("model-create"), reviewId }),
  z.strictObject({ kind: z.literal("model-update"), modelId, reviewId }),
  z.strictObject({ kind: z.literal("model-start"), modelId }),
  z.strictObject({ kind: z.literal("model-stop"), modelId }),
  z.strictObject({
    kind: z.literal("model-test"),
    modelId,
    sample: z.enum(["first", "second"]).default("first"),
  }),
  z.strictObject({ kind: z.literal("model-bind"), modelId, projectId }),
  z.strictObject({ kind: z.literal("model-unbind"), modelId, projectId }),
  z.strictObject({ kind: z.literal("model-delete"), modelId }),
] as const;
export const modelOperation = z.discriminatedUnion("kind", modelActions);
export type ModelAction = z.infer<typeof modelOperation>;
const provision: AgentScope[] = ["agent:model-read", "agent:model-provision"];
const binding: AgentScope[] = ["agent:model-read", "agent:model-bind", "agent:deploy"];
export const modelPermissions: Record<ModelAction["kind"], AgentScope[]> = {
  "model-create": provision,
  "model-update": provision,
  "model-start": provision,
  "model-stop": provision,
  "model-test": ["agent:model-read", "agent:model-invoke"],
  "model-bind": binding,
  "model-unbind": binding,
  "model-delete": ["agent:model-read", "agent:model-delete"],
};
export interface ModelRow {
  id: string;
  desired_json: string;
  active_json: string | null;
  active_job_id: string | null;
  state: string;
  revision: number;
  encrypted_key: string;
  error_code: string | null;
  updated_at: string;
  checked_at: string | null;
  tested_at: string | null;
  metrics_json: string | null;
  example_json: string | null;
}
export interface ModelJob {
  id: string;
  model_id: string;
  kind: ModelAction["kind"];
  token_id: string | null;
  project_id: string | null;
  app_revision: string | null;
  previous_deployment_id: string | null;
  deployment_id: string | null;
  previous_job_id: string | null;
  previous_spec: string | null;
  sample: number;
  phase: string;
  error_code: string | null;
  attempts: number;
  cancel: number;
  created_at: string;
  updated_at: string;
  started_at: string | null;
}
export interface ModelBinding {
  id: string;
  project_id: string;
  model_id: string;
  stage: "pending" | "active" | "removing";
  encrypted_token: string;
  job_id: string;
}
export const pending = "phase NOT IN ('completed','cancelled','failed')";
export function parseSpec(value: string) {
  return modelSpec.parse(JSON.parse(value));
}
export const modelEnv = ["SHELTER_AI_URL", "SHELTER_AI_TOKEN"];
const timestamp = () => new Date().toISOString();
export function presentJob(row: ModelJob) {
  return {
    id: row.id,
    modelId: row.model_id,
    kind: row.kind,
    phase: row.phase,
    errorCode: row.error_code,
    projectId: row.project_id,
    deploymentId: row.deployment_id,
    cancelling: !!row.cancel,
    attempt: row.attempts,
    createdAt: row.created_at,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
  };
}

export class ModelStore {
  constructor(
    readonly config: AppConfig,
    readonly db: Database,
  ) {}
  get(id: string) {
    const row = this.db.sqlite.prepare("SELECT * FROM inference_models WHERE id=?").get(id) as
      | ModelRow
      | undefined;
    if (!row) throw notFound("Model not found.", "MODEL_NOT_FOUND");
    return row;
  }
  job(id: string) {
    const row = this.db.sqlite.prepare("SELECT * FROM inference_jobs WHERE id=?").get(id) as
      | ModelJob
      | undefined;
    if (!row) throw notFound("Operation not found.");
    return row;
  }
  bindings(id: string) {
    return this.db.sqlite
      .prepare("SELECT * FROM inference_bindings WHERE model_id=? ORDER BY id")
      .all(id) as ModelBinding[];
  }
  list(tokenId: string | null) {
    const rows = this.db.sqlite
      .prepare(
        `SELECT * FROM inference_models WHERE ? IS NULL OR id IN
      (SELECT model_id FROM agent_models WHERE token_id=?) ORDER BY created_at DESC LIMIT 50`,
      )
      .all(tokenId, tokenId) as ModelRow[];
    return rows.map((row) => this.present(row, tokenId));
  }
  present(row: ModelRow, tokenId: string | null) {
    const canSee = (id: string) => {
      if (!tokenId) return true;
      try {
        assertProjectGrant(this.db, tokenId, id);
        return true;
      } catch {
        return false;
      }
    };
    const links = this.bindings(row.id);
    const visible = links.filter((link) => canSee(link.project_id));
    const job = this.db.sqlite
      .prepare("SELECT * FROM inference_jobs WHERE model_id=? ORDER BY rowid DESC LIMIT 1")
      .get(row.id) as ModelJob | undefined;
    return {
      id: row.id,
      state: row.state,
      revision: row.revision,
      errorCode: row.error_code,
      desired: modelSummary(parseSpec(row.desired_json)),
      active: row.active_json ? modelSummary(parseSpec(row.active_json)) : null,
      checkedAt: row.checked_at,
      testedAt: row.tested_at,
      updatedAt: row.updated_at,
      example:
        !tokenId && row.example_json
          ? (JSON.parse(row.example_json) as { sample: number; result: number | string; latency: number })
          : null,
      metrics: row.metrics_json ? (JSON.parse(row.metrics_json) as Record<string, number | null>) : null,
      bindings: visible.map((b) => ({
        projectId: b.project_id,
        name: this.db.getProject(b.project_id)?.name,
        stage: b.stage,
      })),
      limited: visible.length < links.length,
      job:
        job && (!job.project_id || canSee(job.project_id))
          ? {
              ...presentJob(job),
              downloadedBytes:
                job.phase === "downloading"
                  ? Number(
                      this.db.sqlite
                        .prepare("SELECT completed_bytes FROM worker_progress WHERE id=?")
                        .pluck()
                        .get(job.id) ?? 0,
                    )
                  : null,
            }
          : null,
    };
  }
  async inspect(actor: string, input: unknown, request?: typeof fetch) {
    const { spec, ...options } = await inspectRepository(
      input,
      request,
      (candidate) => modelCapacity(this.config, this.db, candidate).fits,
    );
    const capacity = modelCapacity(this.config, this.db, spec);
    const id = newId("mrv"),
      expiresAt = Date.now() + 900_000;
    this.db.sqlite
      .transaction(() => {
        this.db.sqlite.prepare("DELETE FROM inference_reviews WHERE expires_at<=?").run(Date.now());
        this.db.sqlite
          .prepare(
            `DELETE FROM inference_reviews WHERE actor=? AND id NOT IN
        (SELECT id FROM inference_reviews WHERE actor=? ORDER BY rowid DESC LIMIT 19)`,
          )
          .run(actor, actor);
        if (capacity.fits)
          this.db.sqlite
            .prepare("INSERT INTO inference_reviews VALUES(?,?,?,?)")
            .run(id, actor, JSON.stringify(spec), expiresAt);
      })
      .immediate();
    return {
      reviewId: capacity.fits ? id : null,
      expiresAt,
      model: modelSummary(spec),
      ...options,
      capacity,
    };
  }
  review(actor: string, id: string) {
    const value = this.db.sqlite
      .prepare("SELECT spec_json FROM inference_reviews WHERE id=? AND actor=? AND expires_at>?")
      .pluck()
      .get(id, actor, Date.now()) as string | undefined;
    if (!value) throw conflict("Check the repository again.", "MODEL_REVIEW_EXPIRED");
    const spec = parseSpec(value);
    admitModel(this.config, this.db, spec);
    return spec;
  }
  previewBinding(id: string, projectId: string, remove: boolean) {
    const project = this.db.getMutableProject(projectId);
    if (!project) throw conflict("App unavailable.", "PROJECT_UNAVAILABLE");
    const deployment = project.active_deployment_id
      ? this.db.getDeployment(project.active_deployment_id)
      : null;
    const link = this.db.sqlite
      .prepare("SELECT * FROM inference_bindings WHERE project_id=?")
      .get(projectId) as ModelBinding | undefined;
    if (remove ? link?.model_id !== id || link.stage !== "active" : !!link)
      throw conflict("Review the existing model connection.", "MODEL_BINDING_CHANGED");
    if (!remove) {
      if (
        !deployment?.runtime_kind ||
        ["files", "static"].includes(deployment.runtime_kind) ||
        project.build_type === "static"
      )
        throw badRequest("Choose a deployed app with a server runtime.", "MODEL_SERVER_REQUIRED");
      if (this.db.listEnvironment(projectId).some((e) => modelEnv.includes(e.key)))
        throw conflict("The app already defines model variables.", "MODEL_ENV_CONFLICT");
      if (this.bindings(id).length >= 8) throw conflict("Model app limit reached.", "MODEL_BINDING_LIMIT");
      const row = this.get(id);
      if (row.state !== "ready" || !row.active_job_id)
        throw conflict("Start the model first.", "MODEL_NOT_READY");
      const age = Date.now() - Date.parse(row.checked_at ?? "");
      if (!Number.isFinite(age) || age < -5000 || age > 90_000)
        throw conflict("Run a fresh model test before connecting an app.", "MODEL_CHECK_STALE");
    }
    new SupabaseDeliveries(this.db).assertIdle(projectId);
    if (this.db.hasActiveProductionDeployment(projectId))
      throw conflict("Wait for the current deployment.", "DEPLOYMENT_ACTIVE");
    return {
      projectId,
      name: project.name,
      activeDeploymentId: project.active_deployment_id,
      branch: project.repository_branch,
      revision: appRevision(this.db, projectId),
      variables: modelEnv,
    };
  }
  authorize(job: Pick<ModelJob, "kind" | "token_id" | "model_id" | "project_id">) {
    const token = job.token_id;
    if (!token) return;
    assertActiveGrant(this.db, token, ["agent:read", ...modelPermissions[job.kind]]);
    assertModelGrant(this.db, token, job.model_id);
    if (job.project_id) assertProjectGrant(this.db, token, job.project_id);
    if (["model-update", "model-stop", "model-start", "model-delete"].includes(job.kind)) {
      for (const binding of this.bindings(job.model_id))
        assertProjectGrant(this.db, token, binding.project_id);
    }
  }
  check(action: ModelAction, actor: string, tokenId: string | null) {
    if (tokenId) {
      assertActiveGrant(this.db, tokenId, ["agent:read", ...modelPermissions[action.kind]]);
      if ("modelId" in action)
        this.authorize({
          kind: action.kind,
          model_id: action.modelId,
          token_id: tokenId,
          project_id: "projectId" in action ? action.projectId : null,
        });
    }
    const model = "modelId" in action ? this.get(action.modelId) : null;
    if (
      model &&
      this.db.sqlite.prepare(`SELECT 1 FROM inference_jobs WHERE model_id=? AND ${pending}`).get(model.id)
    )
      throw conflict("Wait for the model operation.", "MODEL_BUSY");
    const spec =
      "reviewId" in action
        ? this.review(actor, action.reviewId)
        : parseSpec(model!.active_json ?? model!.desired_json);
    const links = model ? this.bindings(model.id) : [];
    if (
      action.kind === "model-create" &&
      Number(this.db.sqlite.prepare("SELECT count(*) FROM inference_models").pluck().get()) >= 50
    )
      throw conflict("Model limit reached.", "MODEL_LIMIT");
    if (action.kind === "model-delete" && links.length)
      throw conflict("Disconnect the apps first.", "MODEL_BOUND");
    if (action.kind === "model-start" && model?.active_job_id)
      throw conflict("Model is already running.", "MODEL_RUNNING");
    if (action.kind === "model-start") admitModel(this.config, this.db, spec);
    if (action.kind === "model-test" && !model?.active_job_id)
      throw conflict("Start the model first.", "MODEL_NOT_READY");
    if (action.kind === "model-update" && model && spec.task !== parseSpec(model.desired_json).task)
      throw conflict("Choose the same task.", "MODEL_TASK_UNSUPPORTED");
    const app =
      "projectId" in action
        ? this.previewBinding(action.modelId, action.projectId, action.kind === "model-unbind")
        : null;
    return { model, spec, app, links };
  }
  enqueue(
    action: ModelAction,
    actor: string,
    tokenId: string | null,
    expected?: { revision?: number; appRevision?: string; deploymentId?: string | null },
  ) {
    return this.db.sqlite
      .transaction(() => {
        const { model, spec, app } = this.check(action, actor, tokenId);
        if (
          expected &&
          ((model && model.revision !== expected.revision) ||
            (app &&
              (app.revision !== expected.appRevision || app.activeDeploymentId !== expected.deploymentId)))
        )
          throw conflict("The reviewed settings changed.", "MODEL_CHANGED");
        const id = model?.id ?? newId("mdl"),
          job = newId("mjb"),
          now = timestamp();
        if (!model) {
          this.db.sqlite
            .prepare(
              `INSERT INTO inference_models
          (id,desired_json,state,encrypted_key,revision,created_at,updated_at) VALUES(?,?,'requested',?,1,?,?)`,
            )
            .run(
              id,
              JSON.stringify(spec),
              encryptString(randomBytes(32).toString("hex"), this.config.APP_SECRET),
              now,
              now,
            );
          if (tokenId) this.db.sqlite.prepare("INSERT INTO agent_models VALUES(?,?)").run(tokenId, id);
        } else {
          const creating = ["model-start", "model-update"].includes(action.kind);
          this.db.sqlite
            .prepare(
              `UPDATE inference_models SET revision=revision+1,updated_at=?,state=?,desired_json=?,error_code=NULL WHERE id=?`,
            )
            .run(
              now,
              creating ? "requested" : model.state,
              creating ? JSON.stringify(spec) : model.desired_json,
              id,
            );
        }
        if ("reviewId" in action)
          this.db.sqlite.prepare("DELETE FROM inference_reviews WHERE id=?").run(action.reviewId);
        this.db.sqlite
          .prepare(
            `INSERT INTO inference_jobs
        (id,model_id,kind,token_id,project_id,app_revision,previous_deployment_id,previous_job_id,previous_spec,sample,phase,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,'requested',?,?)`,
          )
          .run(
            job,
            id,
            action.kind,
            tokenId,
            app?.projectId ?? null,
            app?.revision ?? null,
            app?.activeDeploymentId ?? null,
            model?.active_job_id ?? null,
            model?.active_json ?? model?.desired_json ?? null,
            action.kind === "model-test" && action.sample === "second" ? 2 : 1,
            now,
            now,
          );
        if (action.kind === "model-bind") {
          const key = "shelter_ai_" + randomBytes(32).toString("hex");
          this.db.sqlite
            .prepare("INSERT INTO inference_bindings VALUES(?,?,?,?,'pending',?,?)")
            .run(newId("mbd"), action.projectId, id, encryptString(key, this.config.APP_SECRET), job, now);
        }
        if (action.kind === "model-unbind")
          this.db.sqlite
            .prepare("UPDATE inference_bindings SET stage='removing',job_id=? WHERE project_id=?")
            .run(job, action.projectId);
        return presentJob(this.job(job));
      })
      .immediate();
  }
  cancel(id: string, job: string) {
    const updated = this.db.sqlite
      .prepare(
        `UPDATE inference_jobs SET cancel=1 WHERE id=? AND model_id=? AND
      phase IN ('requested','waiting-metrics','waiting-activation','downloading','preparing-runtime','downloaded','verifying','warming','testing')`,
      )
      .run(job, id);
    if (!updated.changes) throw conflict("The operation is no longer cancellable.", "MODEL_CHANGED");
    return presentJob(this.job(job));
  }
}
