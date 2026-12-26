import { isWorkerOnline } from "../lib/worker-heartbeat.js";
import { createHash } from "node:crypto";
import { z } from "zod";
import { parseDockerMemoryBytes, type AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest, conflict, upstreamError } from "../lib/errors.js";
import { effectiveBuildMemory } from "./build-resources.js";

export const nodeImage =
  "node:26-alpine@sha256:e88a35be04478413b7c71c455cd9865de9b9360e1f43456be5951032d7ac1a66";
export const llamaImage =
  "ghcr.io/ggml-org/llama.cpp@sha256:283ed1799f2711361dadd863305ffe31c9fca3321a099712a8cc65061502b523";
export const layaRevision = "e9012d95a9af8ff33cddf5745ab6003a4b5b2557";
export const layaVersion = "laya-0.3.11-cpu-1";
const MiB = 1024 ** 2,
  GiB = 1024 * MiB;
export const layaFiles = [
  ["encoder/config.json", 1938, "83f6916d13ef0f556ac461f28308dc2bffa7ebeadee8ec9e2db5812020ea5bb4"],
  ["rl_agent_config.json", 472, "25061739243b617ad88d1219ba6f8a9c86c5881ca28df024fa2d9b3b2fcc30c6"],
  [
    "tokenizer/tokenizer_config.json",
    524,
    "6c6b2d8e3c84ce0e671c129cd6b374b235d6f9863042a5836358d00a89bbb5a1",
  ],
  ["tokenizer/tokenizer.json", 34363188, "609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f"],
  ["model.safetensors", 643835514, "9d628fd971b700382ac6f65920a86f149777b2e748e0c955fb3b19695aa8f204"],
] as const;
const safePart = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*[a-zA-Z0-9_]$|^[a-zA-Z0-9_]$/;
const repoName = z
  .string()
  .max(160)
  .refine((name) => {
    const parts = name.split("/");
    return (
      parts.length === 2 &&
      parts.every(
        (p) =>
          p.length <= 96 && safePart.test(p) && !p.includes("..") && !p.includes("--") && !p.endsWith(".git"),
      )
    );
  });
function isGguf(file: string) {
  return (
    file.length <= 200 &&
    /\.gguf$/i.test(file) &&
    !/mmproj|projector|adapter|imatrix|vision|[-.]\d{5}-of-\d{5}/i.test(file) &&
    file.split("/").length <= 4 &&
    file.split("/").every((p) => safePart.test(p) && !p.includes(".."))
  );
}
export const inspectInput = z.strictObject({
  repository: z
    .string()
    .trim()
    .max(200)
    .transform((s) => s.replace(/^https:\/\/huggingface\.co\//, "").replace(/\/$/, ""))
    .pipe(repoName),
  file: z.string().refine(isGguf).optional(),
  task: z.enum(["classify", "generate"]).optional(),
});
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const metadata = z.object({
  id: repoName,
  sha: commit,
  private: z.literal(false),
  gated: z.union([z.literal(false), z.null()]),
  disabled: z.literal(false).optional(),
  cardData: z.object({ license: z.unknown() }).nullish(),
  siblings: z
    .array(
      z.object({
        rfilename: z.string(),
        size: z.number().int().nonnegative().optional(),
        lfs: z.object({ sha256: sha, size: z.number().int().positive() }).nullish(),
      }),
    )
    .max(4096),
});

export const modelSpec = z
  .strictObject({
    repository: repoName,
    revision: commit,
    runtime: z.enum([llamaImage, layaVersion]),
    task: z.enum(["classify", "generate"]),
    license: z.string().max(80).nullable(),
    files: z
      .array(
        z.strictObject({
          file: z.string().max(200),
          size: z
            .number()
            .int()
            .positive()
            .max(4 * GiB),
          sha256: sha,
        }),
      )
      .min(1)
      .max(5),
  })
  .refine((spec) =>
    spec.task === "classify"
      ? spec.repository === "Infin8-AI/laya" &&
        spec.revision === layaRevision &&
        spec.runtime === layaVersion &&
        spec.files.length === layaFiles.length &&
        layaFiles.every(([file, size, hash], index) => {
          const row = spec.files[index]!;
          return row.file === "multilingual/" + file && row.size === size && row.sha256 === hash;
        })
      : spec.runtime === llamaImage && spec.files.length === 1 && isGguf(spec.files[0]!.file),
  );
export type ModelSpec = z.infer<typeof modelSpec>;
export function modelDigest(spec: ModelSpec) {
  return createHash("sha256")
    .update(JSON.stringify([spec.repository, spec.revision, spec.runtime, spec.files]))
    .digest("hex");
}
export function modelSummary(spec: ModelSpec) {
  return {
    repository: spec.repository,
    revision: spec.revision,
    task: spec.task,
    license: spec.license,
    file: spec.task === "classify" ? "multilingual" : spec.files[0]!.file,
    bytes: spec.files.reduce((sum, file) => sum + file.size, 0),
    runtime: spec.task === "generate" ? "llama.cpp" : layaVersion,
  };
}

// No model code, user supplied API endpoint, credentials or Open Redirects.
// Set a limit on the decompressed response as well as a wall-clock deadline.
async function readMetadata(path: string, request: typeof fetch) {
  try {
    const reply = await request("https://huggingface.co/api/models/" + path + "?blobs=true", {
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(10_000),
      headers: { accept: "application/json" },
    });
    if ([401, 403, 404].includes(reply.status))
      throw badRequest("Choose a public, unrestricted model.", "MODEL_NOT_PUBLIC");
    if (!reply.ok || !reply.body) throw new Error();
    const reader = reply.body.getReader(),
      chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 2 * MiB) {
        await reader.cancel();
        throw badRequest("Model catalog is too large.", "MODEL_CATALOG_LIMIT");
      }
      chunks.push(value);
    }
    const raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (raw?.private || raw?.gated || raw?.disabled)
      throw badRequest("Choose a public, unrestricted model.", "MODEL_NOT_PUBLIC");
    return metadata.parse(raw);
  } catch (error) {
    if (error instanceof Error && "statusCode" in error) throw error;
    throw upstreamError("Could not verify the repository. Retry later.", "MODEL_HUB_UNAVAILABLE");
  }
}

export async function inspectRepository(
  input: unknown,
  request: typeof fetch = fetch,
  fits?: (spec: ModelSpec) => boolean,
) {
  const parsed = inspectInput.safeParse(input);
  if (!parsed.success)
    throw badRequest("Use owner/model or its Hugging Face URL.", "MODEL_REPOSITORY_INVALID");
  const { repository, file, task } = parsed.data;
  const laya = repository.toLowerCase() === "infin8-ai/laya";
  if ((laya && (file || task === "generate")) || (!laya && task === "classify"))
    throw badRequest("Choose Laya for classification or a GGUF for generation.", "MODEL_TASK_UNSUPPORTED");
  const data = await readMetadata(laya ? "Infin8-AI/laya/revision/" + layaRevision : repository, request);
  if (data.id.toLowerCase() !== repository.toLowerCase() || (laya && data.sha !== layaRevision))
    throw conflict("The requested revision is unavailable.", "MODEL_REVISION_CHANGED");
  const license =
    typeof data.cardData?.license === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(data.cardData.license)
      ? data.cardData.license
      : null;
  if (laya) {
    const files = layaFiles.map(([name, size, sha256]) => {
      const file = "multilingual/" + name;
      const row = data.siblings.find((entry) => entry.rfilename === file);
      if (!row || row.size !== size || (row.lfs && row.lfs.sha256 !== sha256))
        throw conflict("The catalog files changed.", "MODEL_REVISION_CHANGED");
      return { file, size, sha256 };
    });
    return {
      spec: modelSpec.parse({
        repository: data.id,
        revision: data.sha,
        runtime: layaVersion,
        license,
        task: "classify",
        files,
      }),
      choices: [],
    };
  }
  const eligible = data.siblings.filter(
    (row) => isGguf(row.rfilename) && row.size === row.lfs?.size && !!row.lfs,
  );
  if (!eligible.length)
    throw badRequest(
      "Choose a repository with a single-file GGUF and SHA-256 metadata.",
      "MODEL_FORMAT_UNSUPPORTED",
    );
  const rank = (name: string) => (/q4_k_m/i.test(name) ? 0 : /q4/i.test(name) ? 1 : /q5/i.test(name) ? 2 : 3);
  const candidates = eligible
    .filter((row) => row.lfs!.size <= 4 * GiB)
    .sort((a, b) => rank(a.rfilename) - rank(b.rfilename) || a.size! - b.size!);
  if (!candidates.length) throw badRequest("Choose a GGUF up to 4 GiB.", "MODEL_FILE_TOO_LARGE");
  const selection = file ? candidates.find((row) => row.rfilename === file) : candidates[0];
  if (!selection) throw badRequest("Select an available file.", "MODEL_FILE_UNAVAILABLE");
  function descriptor(row: (typeof candidates)[number]) {
    return modelSpec.parse({
      repository: data.id,
      revision: data.sha,
      runtime: llamaImage,
      license,
      task: "generate",
      files: [{ file: row.rfilename, sha256: row.lfs!.sha256, size: row.lfs!.size }],
    });
  }
  let chosen = selection;
  // Bound capacity lookups even for repositories containing thousands of
  // variants. Never substitute a different file for an explicit choice.
  if (!file && fits && candidates.length > 1) {
    const smallest = candidates.reduce((a, b) => (b.size! < a.size! ? b : a));
    if (smallest.size! < selection.size! && !fits(descriptor(selection)) && fits(descriptor(smallest))) {
      chosen = smallest;
    }
  }
  const visible = candidates.slice(0, 64);
  if (!visible.includes(chosen)) visible[visible.length - 1] = chosen;
  return {
    spec: descriptor(chosen),
    ...(chosen !== selection ? { suggestedForCapacity: true } : {}),
    choices: visible.map((row) => ({ file: row.rfilename, bytes: row.size! })),
  };
}

export function modelMemoryMiB(spec: ModelSpec) {
  // Budget includes a bounded 2k context, a single slot and loading overhead.
  return spec.task === "classify"
    ? 4096
    : Math.ceil(((modelSummary(spec).bytes * 1.35) / MiB + 1024) / 256) * 256;
}
export function modelCapacity(config: AppConfig, db: Database, spec: ModelSpec, prepared = false) {
  const sample = db.latestServerMetricSample(),
    now = Date.now();
  const fresh =
    !!sample &&
    isWorkerOnline(db.getSetting("worker.heartbeat"), now) &&
    sample.docker_available === 1 &&
    sample.sampled_at <= now &&
    now - sample.sampled_at <= config.METRICS_INTERVAL_SECONDS * 2500;
  const memory =
    (modelMemoryMiB(spec) + 1024) * MiB + parseDockerMemoryBytes(effectiveBuildMemory(config, db));
  const cached =
    prepared ||
    !!db.sqlite
      .prepare("SELECT 1 FROM inference_weights WHERE digest=? AND verified=1")
      .get(modelDigest(spec));
  // Once the worker has staged both the runtime and weights, the fresh
  // free-space sample already reflects their size.
  const disk =
    config.BUILD_MIN_FREE_GB * GiB +
    (cached ? 0 : modelSummary(spec).bytes) +
    (prepared ? 0 : (spec.task === "classify" ? 6 : 2) * GiB);
  const reason = !fresh
    ? "MODEL_METRICS_UNAVAILABLE"
    : !["x64", "amd64", "x86_64", "arm64", "aarch64"].includes(sample.host_architecture.toLowerCase())
      ? "MODEL_ARCH_UNSUPPORTED"
      : sample.cpu_logical_cores < 2
        ? "MODEL_CPU_LOW"
        : sample.memory_available_bytes < memory
          ? "MODEL_MEMORY_LOW"
          : sample.storage_available_bytes < disk
            ? "MODEL_DISK_LOW"
            : null;
  return {
    fits: reason === null,
    // Load is a momentary scheduling hint. A busy runner can still have
    // sufficient headroom, so only a real prediction determines readiness.
    serverBusy:
      fresh && sample.cpu_logical_cores > 0
        ? sample.cpu_usage_percent >= 90 ||
          (sample.load_one >= 1.25 * sample.cpu_logical_cores && sample.load_five >= sample.cpu_logical_cores)
        : null,
    reason,
    requiredMemory: memory,
    requiredDisk: disk,
    availableMemory: fresh ? sample.memory_available_bytes : null,
    availableDisk: fresh ? sample.storage_available_bytes : null,
    cores: fresh ? sample.cpu_logical_cores : null,
    measuredAt: sample?.sampled_at ?? null,
  };
}
export function admitModel(config: AppConfig, db: Database, spec: ModelSpec, prepared = false) {
  const result = modelCapacity(config, db, spec, prepared);
  if (result.reason) throw conflict("Check the current server capacity.", result.reason);
  return result;
}
