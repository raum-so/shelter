import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { newId } from "../src/lib/security.js";
import { createGitProject, deployCurrent } from "../src/routes/projects.js";
import {
  deploymentCapacity,
  deploymentProgress,
  serverActivity,
  workerSummary,
} from "../src/services/worker-progress.js";
import {
  queueReviewedRollback,
  rollbackReview,
  runtimeFingerprint,
} from "../src/services/rollback-review.js";
import { SupabaseStore } from "../src/services/supabase-store.js";
import { DeploymentWorker } from "../src/services/worker.js";
import type { DeploymentRow } from "../src/types/models.js";
import { sample } from "./fixtures/server-sample.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const close of cleanups.splice(0)) close();
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "shelter-progress-"));
  const config = loadConfig({ NODE_ENV: "test", DATA_DIR: dir, APP_SECRET: randomBytes(32).toString("hex") });
  const db = new Database(config);
  cleanups.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const add = (name: string) =>
    createGitProject(config, db, { name, repositoryUrl: "https://github.com/example/" + name + ".git" });
  db.setSetting("worker.heartbeat", new Date().toISOString());
  return { config, db, add };
}

function waitingCandidate() {
  const { config, db, add } = setup();
  add("waiting-app");
  const row = db.claimNextQueuedDeployment()!;
  db.updateDeployment(row.id, { status: "building" });
  vi.useFakeTimers();
  const controller = new AbortController();
  const worker = new DeploymentWorker(config, db) as unknown as {
    waitForCandidateCapacity(row: DeploymentRow, signal: AbortSignal): Promise<void>;
  };
  const status = () => deploymentProgress(db, db.getDeployment(row.id)!);
  const start = () => worker.waitForCandidateCapacity(row, controller.signal);
  return { start, status, db, config, controller };
}

describe("worker activity", () => {
  it("keeps a built candidate through a missing Docker sample and checks capacity again", async () => {
    const { start, status, db, config } = waitingCandidate();
    db.insertServerMetricSample(sample(Date.now(), { docker_available: 0 }));
    const pending = start();
    expect(status()).toMatchObject({ state: "capacity", reason: "docker", attempt: 1 });
    expect(workerSummary(db, config)).toMatchObject({
      waiting: 1,
      working: 0,
      operations: [{ state: "capacity", reason: "docker" }],
    });
    await vi.advanceTimersByTimeAsync(500);
    db.insertServerMetricSample(sample(Date.now(), { memory_available_bytes: 1 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(status()).toMatchObject({ state: "capacity", reason: "memory" });
    db.insertServerMetricSample(sample(Date.now()));
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(status()).toMatchObject({ state: "working", reason: null, attempt: 1 });
  });
  it("does not start without telemetry and gives other work a turn", async () => {
    const { start, status } = waitingCandidate();
    const result = expect(start()).rejects.toThrow("DEPLOYMENT_CAPACITY_MEASUREMENTS");
    await vi.advanceTimersByTimeAsync(46_000);
    await result;
    expect(status().reason).toBeNull();
  });
  it("cancels the capacity wait immediately", async () => {
    const { start, status, controller } = waitingCandidate();
    const result = expect(start()).rejects.toMatchObject({ name: "DeploymentCancelledError" });
    expect(status().state).toBe("capacity");
    controller.abort();
    await result;
    expect(status().reason).toBeNull();
  });
  it("uses fresh storage and memory data for the current phase", () => {
    const { config, db, add } = setup();
    const { deployment } = add("sample");
    const now = Date.now();
    const admit = (candidate = false) => deploymentCapacity(config, db, deployment, candidate, now);
    expect(admit()).toBe("measurements");
    db.insertServerMetricSample(sample(now - 360000));
    expect(admit()).toBe("measurements");
    db.insertServerMetricSample(sample(now - 3, { docker_available: 0 }));
    expect(admit()).toBe("docker");
    db.insertServerMetricSample(
      sample(now - 2, { storage_available_bytes: 2, memory_available_bytes: 4 * 1024 ** 3 }),
    );
    expect(admit()).toBe("disk");
    db.insertServerMetricSample(sample(now - 1));
    expect(admit()).toBe("memory");
    expect(admit(true)).toBeNull();
    db.insertServerMetricSample(sample(now, { memory_available_bytes: 4 * 1024 ** 3 }));
    expect(admit()).toBeNull();
  });
  it("lets a smaller app proceed and preserves the capacity wait through a restart", () => {
    const { config, db, add } = setup();
    const first = add("private-project"),
      second = add("public-example");
    db.updateProject(first.project.id, { memory_limit: "4g" });
    db.insertServerMetricSample(sample(Date.now(), { memory_available_bytes: 3 * 1024 ** 3 }));
    const claim = db.claimNextQueuedDeployment((row) => deploymentCapacity(config, db, row));
    expect(claim?.id).toBe(second.deployment.id);
    expect(db.claimNextQueuedDeployment()).toBeUndefined();
    const reopened = new Database(config);
    try {
      expect(deploymentProgress(reopened, first.deployment)).toMatchObject({
        state: "capacity",
        reason: "memory",
        attempt: 0,
      });
      const report = workerSummary(reopened, config);
      expect(report).toMatchObject({ connected: true, working: 1, waiting: 1 });
      expect(report.operations[0]).toMatchObject({
        id: claim?.id,
        phase: "preparing",
        attempt: 1,
        state: "working",
      });
      expect(JSON.stringify(report)).not.toContain("private-project");
      expect(serverActivity(reopened, config).operations[0]).toMatchObject({
        resource: { name: "public-example", id: second.project.id },
      });
      reopened.sqlite.prepare("UPDATE worker_progress SET retry_at=0 WHERE id=?").run(first.deployment.id);
      const next = reopened.claimNextQueuedDeployment(() => null)!;
      expect(next.id).toBe(first.deployment.id);
      expect(deploymentProgress(reopened, next)).toMatchObject({
        state: "working",
        reason: null,
        attempt: 1,
      });
    } finally {
      reopened.close();
    }
  });
  it("keeps the newest pending push per app during a cold backup and reports the measured queue wait", () => {
    const { config, db, add } = setup();
    const store = new SupabaseStore(db);
    const id = newId("sb");
    const start = Date.now();
    const now = new Date(start).toISOString();
    store.create({
      id,
      name: "Local DB",
      version: "test",
      api_hostname: "api.example.invalid",
      studio_hostname: "studio.example.invalid",
      settings_json: "{}",
      encrypted_secrets: "",
      generation: newId("gen"),
      status: "running",
      database_port: null,
      error: null,
      created_at: now,
      updated_at: now,
    });
    store.finish(store.claim()!);
    store.enqueue(id, "backup");
    const backup = store.claim()!;
    const apps = [add("alpha"), add("beta")];
    for (const [index, { project, deployment }] of apps.entries()) {
      db.updateDeployment(deployment.id, { status: "ready", finished_at: now });
      db.sqlite
        .prepare(
          "UPDATE projects SET github_installation_id='123',github_repository_id=?,repository_branch='main',auto_deploy=1 WHERE id=?",
        )
        .run(String(index + 1), project.id);
      for (let commit = 1; commit <= 50; commit++) {
        const result = db.queueOrPendGithubPush(project.id, {
          deliveryId: "synthetic-" + index + "-" + commit,
          installationId: "123",
          repositoryId: String(index + 1),
          repositoryFullName: "example/" + project.slug,
          branch: "main",
          commitSha: commit.toString(16).padStart(40, "0"),
          commitMessage: null,
          commitAuthor: null,
          commitUrl: null,
          receivedAt: new Date(start + commit).toISOString(),
        });
        expect(result.kind).toBe(commit === 1 ? "queued" : "pending");
      }
      expect(db.getPendingGithubPush(project.id)?.commit_sha).toBe("32".padStart(40, "0"));
    }
    const sampled = start + 120_000;
    db.setSetting("worker.heartbeat", new Date(sampled).toISOString());
    const report = workerSummary(db, config, sampled);
    expect(report).toMatchObject({ waiting: 2, working: 1 });
    expect(report.operations[0]).toMatchObject({ kind: "backup", state: "working", attempt: 1 });
    expect(serverActivity(db, config, sampled).operations[0]).toMatchObject({
      resource: { id, name: "Local DB" },
    });
    expect(report.oldestWaitMs).toBeGreaterThan(110_000);
    expect(db.materializePendingGithubPush()).toBeUndefined();
    store.finish(backup);
    for (const { project } of apps) {
      const queued = db.listAllDeployments(project.id, 3).find((d) => d.status === "queued")!;
      db.updateDeployment(queued.id, {
        status: "cancelled",
        finished_at: new Date(sampled).toISOString(),
        failure_kind: "superseded",
      });
      expect(db.materializePendingGithubPush(project.id)?.commit_sha).toBe("32".padStart(40, "0"));
      expect(db.getPendingGithubPush(project.id)).toBeUndefined();
    }
    expect(workerSummary(db, config).waiting).toBe(2);
  });
  it("distinguishes a live heartbeat, real progress, offline status and a terminal outcome", () => {
    const { config, db, add } = setup();
    const { deployment } = add("long-build");
    db.claimNextQueuedDeployment();
    db.updateDeployment(deployment.id, { status: "building" });
    db.sqlite
      .prepare("UPDATE worker_progress SET progress_at=? WHERE id=?")
      .run(new Date(Date.now() - 900000).toISOString(), deployment.id);
    const progress = () => deploymentProgress(db, db.getDeployment(deployment.id)!);
    expect(progress().state).toBe("stalled");
    db.addLog(deployment.id, "system", "building dependencies");
    expect(progress().state).toBe("working");
    expect(JSON.stringify(workerSummary(db, config))).not.toContain("dependencies");
    db.setSetting("worker.heartbeat", new Date(0).toISOString());
    expect(progress().state).toBe("offline");
    db.updateDeployment(deployment.id, {
      status: "failed",
      failure_kind: "healthcheck",
      finished_at: new Date().toISOString(),
    });
    expect(progress().state).toBe("finished");
    const now = Date.now();
    for (const [i, low] of [true, true, false, true].entries())
      db.insertServerMetricSample(sample(now - 4 + i, low ? { storage_available_bytes: 1 } : {}));
    expect(workerSummary(db, config, now)).toMatchObject({
      connected: false,
      operations: [],
      failedChecks: 1,
      diskPressure: 2,
    });
    expect(workerSummary(db, config, now + 25 * 3600000)).toMatchObject({ failedChecks: 0, diskPressure: 0 });
  });
  it("rejects a stale rollback review without queuing a duplicate", () => {
    const { db, add } = setup();
    const { project, deployment } = add("rollback-app");
    db.updateDeployment(deployment.id, {
      status: "ready",
      internal_port: 8080,
      runtime_kind: "node",
      image_tag: "example:first",
    });
    const target = db.getDeployment(deployment.id)!;
    db.sqlite
      .prepare("INSERT INTO deployment_runtime_settings VALUES(?,?)")
      .run(target.id, runtimeFingerprint(db, project.id));
    const active = deployCurrent(db, project.id, {});
    db.updateDeployment(active.id, { status: "ready", internal_port: 8080, image_tag: "example:second" });
    db.updateProject(project.id, { active_deployment_id: active.id });
    const old = rollbackReview(db, target)!;
    expect(old).toMatchObject({ activeId: active.id, targetId: target.id, environment: "same" });
    const stamp = new Date().toISOString();
    db.replaceEnvironment(project.id, [
      {
        id: newId("env"),
        project_id: project.id,
        key: "COLOR",
        encrypted_value: "sealed",
        created_at: stamp,
        updated_at: stamp,
      },
    ]);
    expect(() => queueReviewedRollback(db, project.id, target.id, old.revision)).toThrow();
    expect(db.hasActiveProductionDeployment(project.id)).toBe(false);
    const review = rollbackReview(db, target)!;
    expect(review.environment).toBe("changed");
    expect(rollbackReview(db, { ...target, runtime_kind: "static" })?.environment).toBe("built");
    expect(queueReviewedRollback(db, project.id, target.id, review.revision).kind).toBe("queued");
    expect(queueReviewedRollback(db, project.id, target.id, review.revision).kind).toBe("deployment_active");
  });
});
