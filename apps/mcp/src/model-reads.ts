import { z } from "zod";
import { cardUi } from "./cards.js";
import { modelId, tool } from "./tool.js";
import { projectId } from "./workspace.js";

const summary = z.object({
  repository: z.string().max(160),
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  task: z.enum(["generate", "classify"]),
  license: z.string().max(80).nullable(),
  file: z.string().max(200),
  bytes: z.number().positive(),
  runtime: z.string().max(64),
});
const metrics = z.object({
  p50: z.number().nullable(),
  p95: z.number().nullable(),
  peakMemory: z.number().nullable(),
  busy: z.number(),
  completed: z.number(),
  failed: z.number(),
});
const text = z.string().max(100).nullish();
const list = z.object({
  limited: z.boolean(),
  models: z
    .array(
      z.object({
        id: modelId,
        state: z.string(),
        errorCode: text,
        desired: summary,
        active: summary.nullable(),
        checkedAt: text,
        testedAt: text,
        metrics: metrics.nullable(),
        limited: z.boolean(),
        bindings: z.array(z.object({ projectId, name: text, stage: z.string() })).max(8),
        job: z
          .object({ id: z.string(), kind: z.string(), phase: z.string(), errorCode: text, updatedAt: text })
          .nullable(),
      }),
    )
    .max(50),
});
const inspect = z.object({
  reviewId: z
    .string()
    .regex(/^mrv_[a-f0-9]{32}$/)
    .nullable(),
  expiresAt: z.number(),
  model: summary,
  choices: z.array(z.object({ file: z.string().max(200), bytes: z.number() })).max(64),
  suggestedForCapacity: z.boolean().optional(),
  capacity: z.object({
    fits: z.boolean(),
    serverBusy: z.boolean().nullish(),
    reason: text,
    requiredDisk: z.number(),
    requiredMemory: z.number(),
    availableDisk: z.number().nullable(),
    availableMemory: z.number().nullable(),
    cores: z.number().nullable(),
    measuredAt: z.number().nullable(),
  }),
});

export const modelReads = [
  tool(
    "list_models",
    "List granted private models, serving and requested revisions, synthetic test times, scoped app access and aggregate performance.",
    z.strictObject({}),
    async ({ client }) => ({ ...list.parse(await client.request("/api/agents/models")), untrusted: true }),
    { agent: true, feature: "models", ui: cardUi("models"), permissions: ["model-read"] },
  ),
  tool(
    "inspect_model",
    "Check a public Hugging Face owner/model or its exact URL. Laya classifies. Single-file GGUF generates. A capacity estimate is not proof of a running model.",
    z.strictObject({
      repository: z
        .string()
        .max(200)
        .regex(/^(?:https:\/\/huggingface\.co\/)?[\w.-]+\/[\w.-]+\/?$/),
      file: z
        .string()
        .max(200)
        .regex(/^[\w.\/-]+\.gguf$/i)
        .optional(),
      task: z.enum(["classify", "generate"]).optional(),
    }),
    async ({ client }, body) => ({
      ...inspect.parse(await client.request("/api/agents/models/inspect", { method: "POST", body })),
      untrusted: true,
    }),
    { agent: true, feature: "models", ui: cardUi("models"), permissions: ["model-read", "model-provision"] },
  ),
];
