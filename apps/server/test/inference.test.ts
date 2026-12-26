import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { CommandTimeoutError } from "../src/lib/command.js";
import { conflict } from "../src/lib/errors.js";
import { Database } from "../src/lib/database.js";
import { newId } from "../src/lib/security.js";
import { createGitProject } from "../src/routes/projects.js";
import {
  inspectRepository,
  layaFiles,
  layaRevision,
  modelCapacity,
  modelDigest,
} from "../src/services/inference-catalog.js";
import { playground, startPlayground } from "../src/services/inference-playground.js";
import { ModelRuntime } from "../src/services/inference-runtime.js";
import { ModelStore } from "../src/services/inference-store.js";
import { ModelWorker } from "../src/services/inference-worker.js";
import { redactRuntimeLog } from "../src/services/project-observability.js";
import { sample } from "./fixtures/server-sample.js";
import { capacity, query, repository, fakeRuntime, fixtureFile } from "./fixtures/inference.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
  vi.restoreAllMocks();
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "shelter-model-"));
  const config = loadConfig({ NODE_ENV: "test", DATA_DIR: dir, APP_SECRET: randomBytes(32).toString("hex") });
  const db = new Database(config);
  cleanup.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  capacity(db);
  const api = new ModelStore(config, db),
    runtime = fakeRuntime(),
    worker = new ModelWorker(config, db, runtime);
  const request = async (actor = "admin") => {
    const review = await api.inspect(actor, { repository }, query());
    return { kind: "model-create" as const, reviewId: review.reviewId! };
  };
  const submit = async () => api.enqueue(await request(), "admin", null);
  return { config, db, api, runtime, worker, request, submit };
}
describe("Hugging Face model inspection", () => {
  it.each([
    "../private",
    "localhost",
    "https://127.0.0.1/x/y",
    "https://huggingface.co@elsewhere.org/me/test",
    "https://huggingface.co/owner/name/resolve/main",
    "file:///tmp/task",
    "me/repo?token=redacted",
    "org%2fother/repo",
    "org/../name",
    "org/model.git",
    "org//model",
  ])("rejects invalid input %s without requesting it", async (value) => {
    const fetcher = query();
    await expect(inspectRepository({ repository: value }, fetcher)).rejects.toMatchObject({
      code: "MODEL_REPOSITORY_INVALID",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("pins Laya and consumes build events without treating a log line as the runtime identity", async () => {
    const { config } = setup();
    const id = "Infin8-AI/laya";
    const siblings = layaFiles.map(([file, size, sha256]) => ({
      rfilename: "multilingual/" + file,
      size,
      lfs: { size, sha256 },
    }));
    const data = { id, sha: layaRevision, siblings };
    const request = query(data);
    const { spec } = await inspectRepository({ repository: "https://huggingface.co/" + id }, request);
    expect(spec.task).toBe("classify");
    expect(request).toHaveBeenCalledWith(
      "https://huggingface.co/api/models/" + id + "/revision/" + layaRevision + "?blobs=true",
      expect.anything(),
    );
    await expect(
      inspectRepository({ repository: id }, query({ ...data, siblings: siblings.slice(1) })),
    ).rejects.toMatchObject({ code: "MODEL_REVISION_CHANGED" });
    const progress = vi.fn();
    const digest = "sha256:" + "1".repeat(64);
    let outputPath = "";
    let write = true;
    const runtime = new ModelRuntime(config, async (_command, args, options) => {
      expect(args).not.toContain("--quiet");
      expect(args).toContain("--iidfile");
      expect(args).toContain("plain");
      outputPath = args[args.indexOf("--iidfile") + 1]!;
      if (write) writeFileSync(outputPath, digest + "\n");
      options?.onStderr?.("installing");
      options?.onStdout?.("exporting");
      return { stdout: "sha256:" + "2".repeat(64), stderr: "", exitCode: 0 };
    });
    const prepare = () => runtime.prepare(spec, new AbortController().signal, progress);
    expect(await prepare()).toBe(digest);
    expect(progress.mock.calls).toEqual([[], []]);
    expect(existsSync(outputPath)).toBe(false);
    write = false;
    await expect(prepare()).rejects.toMatchObject({ code: "MODEL_IMAGE" });
  });

  it("uses only the Hub metadata endpoint, selects a small GGUF and allows explicit supported files", async () => {
    const fetcher = query();
    const { spec, choices } = await inspectRepository(
      { repository: "https://huggingface.co/" + repository + "/" },
      fetcher,
    );
    expect(fetcher).toHaveBeenCalledWith(
      "https://huggingface.co/api/models/" + repository + "?blobs=true",
      expect.objectContaining({ redirect: "error", credentials: "omit" }),
    );
    expect(choices.map((c) => c.file)).toEqual(["model.Q4_K_M.gguf", "model.Q8.gguf"]);
    expect(spec.files[0]?.file).toBe("model.Q4_K_M.gguf");
    expect(
      (await inspectRepository({ repository, file: "model.Q8.gguf" }, fetcher)).spec.files[0]?.size,
    ).toBe(640000000);
    await expect(inspectRepository({ repository, file: "other.gguf" }, fetcher)).rejects.toMatchObject({
      code: "MODEL_FILE_UNAVAILABLE",
    });
    await expect(inspectRepository({ repository, task: "classify" }, fetcher)).rejects.toMatchObject({
      code: "MODEL_TASK_UNSUPPORTED",
    });
  });
  it("suggests a smaller GGUF when needed and binds only the selected artifact to its review", async () => {
    const { api, db } = setup();
    vi.spyOn(db, "latestServerMetricSample").mockReturnValue(
      sample(Date.now(), { memory_available_bytes: 6 * 1024 ** 3 }),
    );
    const large = fixtureFile("large.Q4_K_M.gguf", 3 * 1024 ** 3);
    const small = fixtureFile("small.Q3.gguf", 390000000);
    const request = query({ siblings: [large, small] });
    const automatic = await api.inspect("admin", { repository }, request);
    expect(automatic).toMatchObject({
      suggestedForCapacity: true,
      model: { file: small.rfilename },
      capacity: { fits: true },
    });
    expect(api.review("admin", automatic.reviewId!).files[0]?.file).toBe(small.rfilename);
    const manual = await api.inspect("admin", { repository, file: large.rfilename }, request);
    expect(manual).toMatchObject({
      reviewId: null,
      model: { file: large.rfilename },
      capacity: { reason: "MODEL_MEMORY_LOW" },
    });
    expect(manual).not.toHaveProperty("suggestedForCapacity");
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("keeps a requested variant visible beyond the first 64 files", async () => {
    const siblings = Array.from({ length: 80 }, (_, i) => fixtureFile("model-" + i + ".gguf", 400000000 + i));
    const named = siblings[79]!.rfilename;
    const { spec, choices } = await inspectRepository({ repository, file: named }, query({ siblings }));
    expect(spec.files[0]?.file).toBe(named);
    expect(choices).toHaveLength(64);
    expect(choices.some((c) => c.file === named)).toBe(true);
  });
  it.each([
    { private: true },
    { gated: "auto" },
    { disabled: true },
    { id: "different/name" },
    { siblings: [fixtureFile("x-00001-of-00002.gguf"), fixtureFile("mmproj.gguf")] },
    { siblings: [{ rfilename: "x.gguf", size: 12 }] },
    { siblings: [fixtureFile("../other.gguf")] },
    { siblings: [fixtureFile("tooBig.gguf", 5 * 1024 ** 3)] },
    { siblings: [fixtureFile("config.py"), fixtureFile("model.safetensors")] },
  ])("blocks incompatible metadata before downloading", async (metadata) => {
    await expect(inspectRepository({ repository }, query(metadata))).rejects.toThrow();
  });
  it("warns about a busy CPU without hiding a hard limit or implying a successful test", async () => {
    const { config, db } = setup();
    const { spec } = await inspectRepository({ repository }, query());
    const live = db.latestServerMetricSample()!;
    const metrics = vi.spyOn(db, "latestServerMetricSample");
    expect(modelCapacity(config, db, spec)).toMatchObject({ fits: true, serverBusy: false });
    metrics.mockReturnValue({ ...live, cpu_usage_percent: 94 });
    expect(modelCapacity(config, db, spec)).toMatchObject({ fits: true, serverBusy: true });
    metrics.mockReturnValue({ ...live, load_one: 4, load_five: 2.5 });
    expect(modelCapacity(config, db, spec)).toMatchObject({ fits: true, serverBusy: true });
    metrics.mockReturnValue({ ...live, cpu_usage_percent: 99, storage_available_bytes: 1 });
    expect(modelCapacity(config, db, spec)).toMatchObject({ fits: false, reason: "MODEL_DISK_LOW" });
    metrics.mockReturnValue({ ...live, cpu_usage_percent: 99, docker_available: 0 });
    expect(modelCapacity(config, db, spec)).toMatchObject({ fits: false, serverBusy: null });
  });
  it("rejects unavailable or unbounded metadata and stale or tight server samples", async () => {
    const { config, db } = setup();
    await expect(
      inspectRepository({ repository }, async () => new Response(null, { status: 404 })),
    ).rejects.toMatchObject({ code: "MODEL_NOT_PUBLIC" });
    await expect(
      inspectRepository({ repository }, async () => new Response(" ".repeat(2 * 1024 ** 2 + 1))),
    ).rejects.toMatchObject({ code: "MODEL_CATALOG_LIMIT" });
    const { spec } = await inspectRepository({ repository }, query());
    expect(modelCapacity(config, db, spec).fits).toBe(true);
    const latest = vi.spyOn(db, "latestServerMetricSample");
    for (const [changes, reason] of [
      [{ sampled_at: Date.now() - 1e6 }, "MODEL_METRICS_UNAVAILABLE"],
      [{ docker_available: 0 }, "MODEL_METRICS_UNAVAILABLE"],
      [{ host_architecture: "sparc" }, "MODEL_ARCH_UNSUPPORTED"],
      [{ cpu_logical_cores: 1 }, "MODEL_CPU_LOW"],
      [{ memory_available_bytes: 1000 }, "MODEL_MEMORY_LOW"],
      [{ storage_available_bytes: 1 }, "MODEL_DISK_LOW"],
    ] as const) {
      latest.mockReturnValue(sample(Date.now(), { memory_available_bytes: 10 * 1024 ** 3, ...changes }));
      expect(modelCapacity(config, db, spec).reason).toBe(reason);
    }
  });
});
describe("worker-owned private inference", () => {
  it("pins and consumes a review once, rechecks capacity and never reports readiness without a probe", async () => {
    const { api, runtime, request, worker, db } = setup();
    const action = await request();
    expect(() => api.enqueue(action, "other", null)).toThrow();
    const job = api.enqueue(action, "admin", null);
    expect(() => api.enqueue(action, "admin", null)).toThrow();
    expect(api.get(job.modelId).active_json).toBeNull();
    db.setSetting("worker.heartbeat", "stale");
    expect(await worker.processNext()).toBe(false);
    expect(api.job(job.id)).toMatchObject({ phase: "waiting-metrics", attempts: 0, error_code: null });
    expect(runtime.weights).not.toHaveBeenCalled();
    db.setSetting("worker.heartbeat", new Date().toISOString());
    await worker.processNext();
    expect(runtime.weights).toHaveBeenCalledTimes(2);
    expect(runtime.probe.mock.invocationCallOrder[0]).toBeLessThan(
      runtime.switch.mock.invocationCallOrder[0]!,
    );
    expect(api.list(null)[0]).toMatchObject({
      state: "ready",
      example: { result: 12 },
      job: { phase: "completed" },
    });
    expect(JSON.stringify(api.list(null))).not.toContain(api.get(job.modelId).encrypted_key);
  });
  it("waits for measurements after a cold restart and reuses the accepted job", async () => {
    const { api, runtime, submit, worker, db } = setup();
    const job = await submit();
    db.sqlite.prepare("UPDATE inference_jobs SET phase='downloading', attempts=1 WHERE id=?").run(job.id);
    const latest = vi.spyOn(db, "latestServerMetricSample").mockReturnValue(sample(Date.now() - 120_000));
    await worker.recover();
    expect(await worker.processNext(true)).toBe(false);
    await worker.recover();
    expect(await worker.processNext(true)).toBe(false);
    expect(api.job(job.id)).toMatchObject({ phase: "waiting-metrics", attempts: 1, error_code: null });
    expect(runtime.weights).not.toHaveBeenCalled();
    latest.mockRestore();
    await worker.processNext();
    expect(api.job(job.id)).toMatchObject({ attempts: 2, phase: "completed" });
    expect(api.get(job.modelId).active_job_id).toBe(job.id);
  });
  it("rechecks capacity after slow verification without a second download", async () => {
    const { api, runtime, submit, worker, db } = setup();
    const job = await submit();
    runtime.weights.mockImplementation(async (_spec, _job, mode) => {
      if (mode === "verify") db.setSetting("worker.heartbeat", "stale");
    });
    await worker.processNext();
    expect(api.job(job.id)).toMatchObject({ attempts: 1, phase: "waiting-activation" });
    expect(runtime.start).not.toHaveBeenCalled();
    expect(await worker.processNext()).toBe(false);
    runtime.weights.mockResolvedValue(undefined);
    db.setSetting("worker.heartbeat", new Date().toISOString());
    await worker.processNext();
    expect(api.job(job.id)).toMatchObject({ attempts: 1, phase: "completed" });
    expect(runtime.prepare).toHaveBeenCalledTimes(1);
    expect(runtime.weights.mock.calls.filter((call) => call[2] === "download")).toHaveLength(1);
    expect(runtime.weights.mock.calls.filter((call) => call[2] === "verify")).toHaveLength(1);
  });
  it.each(["restart", "delay", "invalidated"])(
    "repeats offline verification after %s before activation",
    async (reason) => {
      const { api, runtime, submit, worker, db } = setup();
      const job = await submit();
      runtime.weights.mockImplementation(async (_spec, _job, mode) => {
        if (mode === "verify") db.setSetting("worker.heartbeat", "stale");
      });
      await worker.processNext();
      expect(api.job(job.id).phase).toBe("waiting-activation");
      expect(runtime.start).not.toHaveBeenCalled();
      runtime.weights.mockResolvedValue(undefined);
      if (reason === "restart") await worker.recover();
      if (reason === "invalidated") db.sqlite.prepare("UPDATE inference_weights SET verified=0").run();
      const at = Date.now() + (reason === "delay" ? 121_000 : 0);
      if (reason === "delay") vi.spyOn(Date, "now").mockReturnValue(at);
      db.setSetting("worker.heartbeat", new Date(at).toISOString());
      db.sqlite.prepare("UPDATE server_metric_samples SET sampled_at=?").run(at);
      await worker.processNext();
      expect(api.get(job.modelId).state).toBe("ready");
      expect(runtime.weights.mock.calls.filter((call) => call[2] === "verify")).toHaveLength(2);
      expect(runtime.start).toHaveBeenCalledTimes(1);
    },
  );
  it("keeps a wait cancellable and bounds it if host data never returns", async () => {
    const { api, runtime, submit, worker, db } = setup();
    const first = await submit(),
      next = await submit();
    db.setSetting("worker.heartbeat", "stale");
    await worker.processNext();
    api.cancel(first.modelId, first.id);
    await worker.processNext();
    expect(api.job(first.id).phase).toBe("cancelled");
    await worker.processNext();
    db.sqlite
      .prepare("UPDATE inference_jobs SET updated_at=? WHERE id=?")
      .run(new Date(Date.now() - 300_000).toISOString(), next.id);
    await worker.processNext();
    expect(api.job(next.id)).toMatchObject({ phase: "failed", error_code: "MODEL_METRICS_UNAVAILABLE" });
    expect(runtime.start).not.toHaveBeenCalled();
  });
  it("preserves the serving revision after a failed candidate, and handles cancellation and recovery", async () => {
    const { api, runtime, submit, worker, db } = setup();
    const { modelId, id } = await submit();
    await worker.processNext();
    const review = await api.inspect("admin", { repository }, query({ sha: "b".repeat(40) }));
    const update = api.enqueue({ kind: "model-update", modelId, reviewId: review.reviewId! }, "admin", null);
    runtime.probe.mockRejectedValueOnce(new Error("untrusted response"));
    await worker.processNext();
    expect(api.job(update.id).error_code).toBe("MODEL_RUNTIME_FAILED");
    expect(api.get(modelId).active_job_id).toBe(id);
    expect(api.list(null)[0]).toMatchObject({
      state: "ready",
      active: { revision: "a".repeat(40) },
      desired: { revision: "b".repeat(40) },
    });
    expect(runtime.removeRuntime).toHaveBeenCalledWith(update.id);
    expect(runtime.removeRuntime).not.toHaveBeenCalledWith(id);
    const next = await submit();
    api.cancel(next.modelId, next.id);
    await worker.processNext();
    expect(api.job(next.id).phase).toBe("cancelled");
    const interrupted = await submit();
    db.sqlite.prepare("UPDATE inference_jobs SET phase='warming',attempts=1 WHERE id=?").run(interrupted.id);
    await worker.recover();
    expect(api.job(interrupted.id).phase).toBe("requested");
    await worker.processNext();
    expect(api.job(interrupted.id)).toMatchObject({ attempts: 2, phase: "completed" });
  });
  it("reports progress, pauses a background transfer for an update and resumes the same operation", async () => {
    const { api, runtime, submit, worker, config, db } = setup();
    const job = await submit();
    runtime.weights.mockImplementationOnce(async (_spec, _job, _mode, signal, progress) => {
      progress?.(65536);
      await new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("paused")), { once: true }),
      );
    });
    expect(await worker.processNext(true)).toBe(true);
    expect(await worker.processNext(true)).toBe(false);
    expect(api.list(null)[0]?.job).toMatchObject({
      phase: "downloading",
      downloadedBytes: 65536,
      attempt: 1,
    });
    const { deployment } = createGitProject(config, db, {
      name: "other",
      repositoryUrl: "https://github.com/example/other.git",
    });
    expect(db.claimNextQueuedDeployment()?.id).toBe(deployment.id);
    expect(runtime.switch).not.toHaveBeenCalled();
    await worker.drain();
    expect(api.job(job.id)).toMatchObject({ phase: "requested", attempts: 1 });
    await worker.processNext(true);
    await vi.waitFor(() => expect(api.job(job.id).phase).toBe("downloaded"));
    expect(runtime.start).not.toHaveBeenCalled();
    await worker.processNext(true);
    expect(api.job(job.id)).toMatchObject({ phase: "completed", attempts: 2 });
    expect(runtime.start).toHaveBeenCalledOnce();
  });
  it("prepares the pinned runtime in the background, rechecks disk and never starts a cancelled build", async () => {
    const { api, runtime, submit, worker, db, config } = setup();
    const job = await submit();
    let done!: (image: string) => void;
    runtime.prepare.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          done = resolve;
        }),
    );
    await worker.processNext(true);
    await vi.waitFor(() => expect(api.job(job.id).phase).toBe("preparing-runtime"));
    expect(await worker.processNext(true)).toBe(false);
    expect(runtime.start).not.toHaveBeenCalled();
    api.cancel(job.modelId, job.id);
    done("prepared");
    await vi.waitFor(() => expect(api.job(job.id).phase).toBe("cancelled"));
    expect(runtime.start).not.toHaveBeenCalled();
    expect(runtime.removeWeights).toHaveBeenCalledTimes(1);
    const next = await submit();
    await worker.processNext(true);
    await vi.waitFor(() => expect(api.job(next.id).phase).toBe("downloaded"));
    db.insertServerMetricSample(
      sample(Date.now(), {
        memory_available_bytes: 10 * 1024 ** 3,
        storage_available_bytes: (config.BUILD_MIN_FREE_GB - 1) * 1024 ** 3,
      }),
    );
    await worker.processNext(true);
    expect(api.job(next.id).error_code).toBe("MODEL_DISK_LOW");
    expect(runtime.start).not.toHaveBeenCalled();
  });
  it("discards cancelled partial files but keeps referenced model weights intact", async () => {
    const { api, runtime, submit, worker } = setup();
    const cancelled = await submit();
    runtime.weights.mockImplementationOnce(async () => {
      api.cancel(cancelled.modelId, cancelled.id);
    });
    await worker.processNext();
    expect(api.job(cancelled.id).phase).toBe("cancelled");
    expect(runtime.removeWeights).toHaveBeenCalledOnce();
    const first = await submit();
    await worker.processNext();
    const shared = await submit();
    runtime.weights.mockRejectedValueOnce(conflict("invalid data", "MODEL_CHECKSUM"));
    await worker.processNext();
    expect(api.job(shared.id).error_code).toBe("MODEL_CHECKSUM");
    expect(api.get(first.modelId).active_job_id).toBe(first.id);
    expect(runtime.removeWeights).toHaveBeenCalledOnce();
    api.enqueue({ kind: "model-stop", modelId: first.modelId }, "admin", null);
    await worker.processNext();
    api.enqueue({ kind: "model-start", modelId: shared.modelId }, "admin", null);
    await worker.processNext();
    expect(runtime.removeWeights).toHaveBeenCalledTimes(2);
    expect(api.get(shared.modelId).state).toBe("ready");
  });
  it("restores volatile routing in the background without blocking app work and drains the check before an update", async () => {
    const { api, runtime, submit, worker, db, config } = setup();
    const { modelId, id } = await submit();
    await worker.processNext();
    await worker.recover();
    runtime.switch.mockClear();
    runtime.probe.mockClear();
    runtime.sample.mockResolvedValueOnce({
      selected: false,
      completed: 0,
      busy: 0,
      failed: 0,
      p50: 0,
      p95: 0,
      peakMemory: 0,
    });
    let resolve!: () => void;
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    runtime.probe.mockImplementationOnce(async () => {
      await pending;
      return { result: 3, latency: 13500 };
    });
    expect(await worker.processNext(true)).toBe(false);
    await vi.waitFor(() =>
      expect(runtime.probe).toHaveBeenCalledWith(modelId, id, expect.any(AbortSignal), false, true),
    );
    expect(await worker.processNext(true)).toBe(false);
    expect(runtime.sample).toHaveBeenCalledTimes(1);
    expect(runtime.switch).not.toHaveBeenCalled();
    const { deployment } = createGitProject(config, db, {
      name: "other",
      repositoryUrl: "https://github.com/example/other.git",
    });
    expect(db.claimNextQueuedDeployment()?.id).toBe(deployment.id);
    expect(api.get(modelId).checked_at).toBeNull();
    let done = false;
    const drained = worker.drain().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    resolve();
    await drained;
    expect(runtime.switch).toHaveBeenCalledWith(modelId, id);
    expect(api.get(modelId).checked_at).toBeTruthy();
    expect(api.get(modelId).state).toBe("ready");
  });
  it("waits for the private listener after a restart without replacing a slow gateway", async () => {
    const { config } = setup();
    const id = newId("mdl");
    let running = false,
      checks = 0,
      starts = 0;
    const runtime = new ModelRuntime(config, async (_command, args) => {
      const success = (stdout: string) => ({ stdout, stderr: "", exitCode: 0 });
      if (args[3] === "{{.Internal}}") return success("true");
      if (args[3] === "{{.State.Running}}") return success(String(running));
      if (args[0] === "start") {
        starts++;
        running = true;
        return success("");
      }
      if (args[0] === "exec") {
        expect(args[2]).toBe("CONTROL=stats");
        if (++checks === 1) return { stdout: "", stderr: "", exitCode: 4 };
        return success(JSON.stringify({ active: null, busy: 0, failed: 0, completed: 0, latencies: [] }));
      }
      if (args[1] === "inspect") return success(args.at(-1)!);
      throw new Error("unexpected command");
    });
    await runtime.gateway(id, "generate", randomBytes(32).toString("hex"));
    expect(starts).toBe(1);
    expect(checks).toBe(2);
  });
  it("keeps playground content on stdin and checks the chosen runtime in a single exec", async () => {
    const { config } = setup();
    const id = newId("mdl"),
      job = newId("mjb");
    const input = { text: "private example only", maxTokens: 12 };
    let executions = 0;
    const runtime = new ModelRuntime(config, async (_command, args, options) => {
      if (args[0] === "container") return { stdout: args.at(-1)!, stderr: "", exitCode: 0 };
      expect(args.slice(0, 4)).toEqual(["exec", "-i", "-e", "EXPECTED=shelter-ai-run-" + job.slice(4)]);
      expect(args.join(" ")).not.toContain(input.text);
      expect(options?.stdin === JSON.stringify(input)).toBe(true);
      executions++;
      return { stdout: JSON.stringify({ text: "example" }), stderr: "", exitCode: executions === 1 ? 0 : 21 };
    });
    expect(await runtime.predict(id, job, "generate", input)).toEqual({ text: "example" });
    expect(executions).toBe(1);
    await expect(runtime.predict(id, job, "generate", input)).rejects.toMatchObject({
      code: "MODEL_CHANGED",
    });
  });

  it("requests a fresh check when the playground loses its route but keeps a busy model available", async () => {
    const { config, api, db, worker, submit, runtime } = setup();
    const { modelId } = await submit();
    await worker.processNext();
    const server = await startPlayground(config, db, runtime);
    try {
      const current = api.get(modelId);
      const predict = () =>
        playground(config, { modelId, revision: current.revision, input: { text: "test", maxTokens: 12 } });
      runtime.predict.mockRejectedValueOnce(conflict("Busy", "MODEL_BUSY"));
      await expect(predict()).rejects.toMatchObject({ code: "MODEL_BUSY" });
      expect(api.get(modelId).checked_at).toBe(current.checked_at);
      runtime.predict.mockRejectedValueOnce(conflict("Route", "MODEL_GATEWAY_UNAVAILABLE"));
      await expect(predict()).rejects.toMatchObject({ code: "MODEL_PLAYGROUND_UNAVAILABLE" });
      expect(api.get(modelId).checked_at).toBeNull();
      expect(api.get(modelId).tested_at).toBe(current.tested_at);
      await worker.processNext();
      expect(api.get(modelId).checked_at).toBeTruthy();
    } finally {
      server.close();
    }
  });

  it("recognizes a stopped gateway separately from a slow process", async () => {
    const { config } = setup();
    const id = newId("mdl");
    const router = "shelter-ai-router-" + id.slice(4);
    for (const running of [true, false]) {
      const runtime = new ModelRuntime(config, async (_command, args) => {
        if (args[0] === "exec") return { stdout: "", stderr: "", exitCode: 1 };
        if (args[3] === "{{.State.Running}}")
          return { stdout: args[4] === router ? String(running) : "true", stderr: "", exitCode: 0 };
        return { stdout: args.at(-1)!, stderr: "", exitCode: 0 };
      });
      await expect(runtime.sample(id, newId("mjb"), [])).rejects.toMatchObject({
        code: running ? "MODEL_METRICS_UNAVAILABLE" : "MODEL_GATEWAY_UNAVAILABLE",
      });
    }
  });
  it("restores volatile routing only after a healthy check and treats a busy model separately", async () => {
    const { api, runtime, submit, worker, db } = setup();
    const { modelId, id } = await submit();
    await worker.processNext();
    runtime.switch.mockClear();
    const check = async () => {
      db.sqlite.prepare("UPDATE inference_models SET checked_at=NULL,tested_at=NULL").run();
      await worker.recover();
      await worker.processNext();
    };
    runtime.probe.mockRejectedValueOnce(conflict("busy", "MODEL_BUSY"));
    await check();
    expect(api.get(modelId).state).toBe("ready");
    runtime.sample.mockResolvedValueOnce({
      selected: false,
      completed: 0,
      busy: 0,
      failed: 0,
      p50: 0,
      p95: 0,
      peakMemory: 0,
    });
    runtime.probe.mockRejectedValueOnce(new Error());
    await check();
    expect(api.get(modelId).state).toBe("degraded");
    expect(runtime.switch).not.toHaveBeenCalled();
    runtime.sample.mockResolvedValueOnce({
      selected: false,
      completed: 0,
      busy: 0,
      failed: 0,
      p50: 0,
      p95: 0,
      peakMemory: 0,
    });
    await check();
    expect(api.get(modelId).state).toBe("ready");
    expect(runtime.switch).toHaveBeenCalledWith(modelId, id);
  });
  it("does not turn a Docker measurement gap into a prediction failure or a fresh result", async () => {
    const { api, runtime, submit, worker, db, config } = setup();
    const { modelId } = await submit();
    await worker.processNext();
    const stamp = new Date(Date.now() - 110_000).toISOString();
    db.sqlite.prepare("UPDATE inference_models SET checked_at=?").run(stamp);
    for (const error of [
      new CommandTimeoutError("docker", 8000),
      conflict("Offline", "MODEL_DOCKER_UNAVAILABLE"),
      conflict("Stats", "MODEL_METRICS_UNAVAILABLE"),
    ]) {
      runtime.sample.mockRejectedValueOnce(error);
      const restarted = new ModelWorker(config, db, runtime);
      await restarted.processNext();
      expect(api.get(modelId)).toMatchObject({ state: "ready", checked_at: stamp, error_code: null });
    }
    await worker.processNext();
    expect(api.get(modelId).checked_at).not.toBe(stamp);
  });
  it("checks a second model while one status query is unavailable", async () => {
    const { api, runtime, submit, worker, db } = setup();
    await submit();
    await worker.processNext();
    await submit();
    await worker.processNext();
    await worker.recover();
    const [first, second] = db.sqlite
      .prepare("SELECT id FROM inference_models ORDER BY id")
      .pluck()
      .all() as string[];
    const clock = vi.spyOn(Date, "now");
    const start = Date.now();
    runtime.sample.mockRejectedValueOnce(new CommandTimeoutError("docker", 8000));
    await worker.processNext();
    clock.mockReturnValue(start + 1000);
    await worker.processNext();
    expect(api.get(first!).checked_at).toBeNull();
    expect(api.get(second!).checked_at).toBeTruthy();
  });
  it("recreates a missing private gateway after a restart without taking over unowned resources", async () => {
    const { api, runtime, submit, worker } = setup();
    const { modelId, id } = await submit();
    await worker.processNext();
    const missing = conflict("Missing", "MODEL_GATEWAY_UNAVAILABLE");
    runtime.gateway.mockClear();
    runtime.switch.mockClear();
    runtime.sample.mockRejectedValueOnce(missing).mockResolvedValueOnce({
      selected: false,
      completed: 0,
      busy: 0,
      failed: 0,
      p50: 0,
      p95: 0,
      peakMemory: 0,
    });
    await worker.recover();
    await worker.processNext();
    expect(runtime.gateway).toHaveBeenCalledTimes(1);
    expect(runtime.switch).toHaveBeenCalledWith(modelId, id);
    expect(api.get(modelId).state).toBe("ready");
    runtime.sample.mockRejectedValueOnce(conflict("Unknown", "MODEL_OWNERSHIP"));
    await worker.recover();
    await worker.processNext();
    expect(api.get(modelId).state).toBe("degraded");
    expect(runtime.gateway).toHaveBeenCalledTimes(1);
    expect(runtime.switch).toHaveBeenCalledTimes(1);
  });
  it("rechecks missing weights after a move before reusing a cached disk estimate", async () => {
    const { api, worker, submit, runtime, db, config } = setup();
    const first = await submit();
    await worker.processNext();
    api.enqueue({ kind: "model-stop", modelId: first.modelId }, "admin", null);
    await worker.processNext();
    const { spec } = await inspectRepository({ repository }, query());
    const cached = modelCapacity(config, db, spec).requiredDisk;
    for (const mode of ["present", "unknown", "timeout"]) {
      if (mode === "timeout") runtime.storedWeights.mockRejectedValueOnce(new Error("Docker offline"));
      else
        runtime.storedWeights.mockResolvedValueOnce(mode === "present" ? new Set([modelDigest(spec)]) : null);
      await worker.recover();
      expect(modelCapacity(config, db, spec).requiredDisk).toBe(cached);
    }
    runtime.storedWeights.mockResolvedValueOnce(new Set());
    await worker.recover();
    expect(runtime.removeWeights).not.toHaveBeenCalled();
    expect(modelCapacity(config, db, spec).requiredDisk).toBe(cached + spec.files[0]!.size);
    const latest = db.latestServerMetricSample()!;
    const metrics = vi
      .spyOn(db, "latestServerMetricSample")
      .mockReturnValue({ ...latest, storage_available_bytes: cached });
    expect(() => api.enqueue({ kind: "model-start", modelId: first.modelId }, "admin", null)).toThrow(
      expect.objectContaining({ code: "MODEL_DISK_LOW" }),
    );
    metrics.mockRestore();
    runtime.weights.mockClear();
    const restart = api.enqueue({ kind: "model-start", modelId: first.modelId }, "admin", null);
    await worker.processNext();
    expect(api.job(restart.id).phase).toBe("completed");
    expect(runtime.weights.mock.calls.map((call) => call[2])).toEqual(["download", "verify"]);
  });

  it("restarts preparation after a move loses a staged model volume", async () => {
    const { api, worker, submit, runtime } = setup();
    const job = await submit();
    await worker.processNext(true);
    await vi.waitFor(() => expect(api.job(job.id).phase).toBe("downloaded"));
    runtime.storedWeights.mockResolvedValueOnce(new Set());
    runtime.weights.mockClear();
    await worker.recover();
    expect(api.job(job.id).phase).toBe("requested");
    expect(runtime.switch).not.toHaveBeenCalled();
    await worker.processNext();
    expect(api.job(job.id).phase).toBe("completed");
    expect(runtime.weights.mock.calls.map((call) => call[2])).toEqual(["download", "verify"]);
  });

  it("uses only a complete Docker inventory to infer missing downloads", async () => {
    const { config } = setup();
    const digest = "a".repeat(64);
    const name = "shelter-ai-data-" + digest;
    const execute = vi.fn(async () => ({ stdout: name + "\t" + name, stderr: "", exitCode: 0 }));
    const runtime = new ModelRuntime(config, execute);
    expect(await runtime.storedWeights()).toEqual(new Set([digest]));
    execute.mockResolvedValueOnce({ stdout: "backup-volume\t" + name, stderr: "", exitCode: 0 });
    expect(await runtime.storedWeights()).toEqual(new Set());
    for (const line of ["bad", " ".repeat(65536), name + "\tunknown"]) {
      execute.mockResolvedValueOnce({ stdout: line, stderr: "", exitCode: 0 });
      expect(await runtime.storedWeights()).toBeNull();
    }
    execute.mockResolvedValueOnce({ stdout: "", stderr: "missing", exitCode: 1 });
    expect(await runtime.storedWeights()).toBeNull();
    expect(execute).toHaveBeenCalledWith(
      "docker",
      expect.arrayContaining(["volume", "ls", "label=shelter.inference"]),
      expect.any(Object),
    );
  });

  it("shares verified weights until the last reference is removed", async () => {
    const { api, runtime, submit, worker } = setup();
    const first = await submit(),
      other = await submit();
    await worker.processNext();
    await worker.processNext();
    expect(runtime.weights).toHaveBeenCalledTimes(3);
    for (const [i, job] of [first, other].entries()) {
      api.enqueue({ kind: "model-delete", modelId: job.modelId }, "admin", null);
      await worker.processNext();
      expect(runtime.removeWeights).toHaveBeenCalledTimes(i);
      expect(() => api.get(job.modelId)).toThrow();
    }
  });
  it.each([
    [43, "MODEL_CHECKSUM"],
    [44, "MODEL_DISK_LOW"],
    [42, "MODEL_DOCKER_UNAVAILABLE"],
    [125, "MODEL_DOCKER_UNAVAILABLE"],
    [137, "MODEL_DOCKER_UNAVAILABLE"],
  ] as const)(
    "distinguishes a verification helper exit %i from a proven integrity failure",
    async (exitCode, code) => {
      const { config } = setup();
      const { spec } = await inspectRepository({ repository }, query());
      const runtime = new ModelRuntime(config, async (_command, args) =>
        args[0] === "volume"
          ? { stdout: args.at(-1)!, stderr: "", exitCode: 0 }
          : { stdout: "", stderr: "", exitCode },
      );
      await expect(
        runtime.weights(spec, newId("mjb"), "verify", new AbortController().signal),
      ).rejects.toMatchObject({ code });
    },
  );
  it("never deletes objects with an absent or conflicting ownership label", async () => {
    const { config } = setup();
    const command = vi.fn(async () => ({ stdout: "different", stderr: "", exitCode: 0 }));
    await expect(new ModelRuntime(config, command).removeRouter(newId("mdl"))).rejects.toMatchObject({
      code: "MODEL_OWNERSHIP",
    });
    expect(command).toHaveBeenCalledOnce();
  });
  it("binds only a server-side production candidate, revokes after detach and leaves a failed candidate disconnected", async () => {
    const { config, api, db, submit, worker, runtime } = setup();
    const { modelId } = await submit();
    await worker.processNext();
    const { project, deployment } = createGitProject(config, db, {
      name: "Test app",
      repositoryUrl: "https://github.com/example/sample.git",
    });
    db.updateDeployment(deployment.id, { status: "ready", runtime_kind: "files" });
    db.updateProject(project.id, { active_deployment_id: deployment.id });
    const bind = { kind: "model-bind", modelId, projectId: project.id } as const;
    expect(() => api.enqueue(bind, "admin", null)).toThrow();
    db.updateDeployment(deployment.id, { runtime_kind: "node" });
    db.sqlite.prepare("UPDATE inference_models SET checked_at=NULL").run();
    expect(() => api.previewBinding(modelId, project.id, false)).toThrow("fresh");
    await worker.processNext();
    for (const ok of [false, true]) {
      const job = api.enqueue(bind, "admin", null);
      expect(db.prepareProjectDeletion(project.id, project.name).kind).toBe("model_bound");
      expect(db.getProjectDeletion(project.id)).toBeUndefined();
      await worker.processNext();
      const next = api.job(job.id).deployment_id!;
      db.updateDeployment(next, { runtime_kind: "node" });
      const candidate = db.getDeployment(next)!;
      expect(worker.environment({ ...candidate, deployment_scope: "preview" })).toBeNull();
      expect(worker.environment(db.getDeployment(deployment.id))).toBeNull();
      const env = worker.environment(candidate)!;
      expect(env.SHELTER_AI_URL.startsWith("http://shelter-ai-app-")).toBe(true);
      expect(redactRuntimeLog("test " + env.SHELTER_AI_TOKEN, [])).toBe("test [REDACTED]");
      expect(db.listEnvironment(project.id)).toEqual([]);
      expect(() => api.enqueue({ kind: "model-delete", modelId }, "admin", null)).toThrow();
      db.updateDeployment(next, { status: ok ? "ready" : "failed" });
      if (ok) db.updateProject(project.id, { active_deployment_id: next });
      await worker.reconcileApps();
      expect(api.bindings(modelId).length).toBe(Number(ok));
    }
    const job = api.enqueue({ ...bind, kind: "model-unbind" }, "admin", null);
    await worker.processNext();
    const id = api.job(job.id).deployment_id!;
    expect(worker.environment(db.getDeployment(id))).toBeNull();
    db.updateDeployment(id, { status: "ready" });
    db.updateProject(project.id, { active_deployment_id: id });
    await worker.reconcileApps();
    expect(api.bindings(modelId)).toEqual([]);
    expect(runtime.removeRelay).toHaveBeenCalledTimes(2);
  });
});
