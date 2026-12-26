import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { badRequest } from "../lib/errors.js";
import { agentOnly } from "../services/agent-access.js";
import { requireSessionAuth, requireSessionMutationAuth } from "../services/auth.js";
import { modelId, modelOperation, ModelStore } from "../services/inference-store.js";
import { playground, playgroundAvailable, playgroundRequest } from "../services/inference-playground.js";
import { modelSummary } from "../services/inference-catalog.js";

export const modelConnectionReview = z.strictObject({
  modelId,
  projectId: z.string().regex(/^prj_[a-f0-9]{32}$/),
  remove: z.boolean(),
});
export const cancelModelJob = z.strictObject({ modelId, jobId: z.string().regex(/^mjb_[a-f0-9]{32}$/) });
export const modelDecision = z.strictObject({
  action: modelOperation,
  revision: z.number().int().positive().optional(),
  appRevision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  deploymentId: z.string().max(80).nullable().optional(),
  confirmation: z.string().max(160).optional(),
});
function privateReply(reply: FastifyReply) {
  reply.header("Cache-Control", "private, no-store");
}
export function registerModelRoutes(app: FastifyInstance, config: AppConfig, db: Database) {
  const store = new ModelStore(config, db);
  const read = { preHandler: requireSessionAuth };
  const write = {
    preHandler: requireSessionMutationAuth,
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  };
  const lookup = { rateLimit: { max: 12, timeWindow: "1 minute" } };
  app.get("/api/models", read, async (_req, reply) => {
    privateReply(reply);
    const available = await playgroundAvailable(config);
    return { models: store.list(null), playgroundAvailable: available };
  });
  app.post("/api/models/inspect", { ...write, config: lookup }, async (req, reply) => {
    privateReply(reply);
    return store.inspect(req.auth!.user.id, req.body);
  });
  app.post("/api/models/connection-preview", write, async (req, reply) => {
    privateReply(reply);
    const input = modelConnectionReview.parse(req.body);
    return store.previewBinding(input.modelId, input.projectId, input.remove);
  });
  app.post("/api/models/actions", write, async (req, reply) => {
    privateReply(reply);
    const { action, confirmation, revision, appRevision, deploymentId } = modelDecision.parse(req.body);
    if (action.kind === "model-delete") {
      const current = store.check(action, req.auth!.user.id, null);
      if (confirmation !== modelSummary(current.spec).repository)
        throw badRequest("Confirm the full repository name.", "MODEL_CONFIRMATION");
    }
    const job = store.enqueue(action, req.auth!.user.id, null, {
      ...(revision ? { revision } : {}),
      ...(appRevision ? { appRevision } : {}),
      ...(deploymentId !== undefined ? { deploymentId } : {}),
    });
    return reply.code(202).send({ job });
  });
  app.post("/api/models/predict", { ...write, bodyLimit: 8192, config: lookup }, async (req, reply) => {
    privateReply(reply);
    return playground(config, playgroundRequest.parse(req.body));
  });
  app.post("/api/models/cancel", write, async (req, reply) => {
    privateReply(reply);
    const { modelId: id, jobId } = cancelModelJob.parse(req.body);
    return { job: store.cancel(id, jobId) };
  });
  app.get("/api/agents/models", async (req, reply) => {
    const auth = agentOnly(req, "agent:model-read");
    privateReply(reply);
    return { models: store.list(auth.apiTokenId), limited: true };
  });
  app.post("/api/agents/models/inspect", { config: lookup }, async (req, reply) => {
    const auth = agentOnly(req, "agent:model-provision");
    agentOnly(req, "agent:model-read");
    privateReply(reply);
    const review = await store.inspect(auth.apiTokenId, req.body);
    if (auth.scopes.includes("agent:host")) return review;
    return {
      ...review,
      capacity: {
        ...review.capacity,
        serverBusy: null,
        availableMemory: null,
        availableDisk: null,
        cores: null,
        measuredAt: null,
      },
    };
  });
}
