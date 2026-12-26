import { z } from "zod";

// The packaged MCP allowlist and the server API reference share one receipt.
export const projectId = z.string().regex(/^prj_[A-Za-z0-9_-]{1,100}$/);
export const envKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/);
export const deploymentId = z.string().regex(/^dep_[a-zA-Z0-9_-]{1,100}$/);
export const domainId = z.string().regex(/^dom_[a-f0-9]{32}$/);
export const modelId = z.string().regex(/^mdl_[a-f0-9]{32}$/);
export const instanceId = z.string().regex(/^sb_[a-f0-9]{32}$/);

export const operationTiming = {
  state: z.enum(["waiting", "offline", "capacity", "stalled", "working", "finished"]).optional(),
  reason: z.enum(["memory", "disk", "docker", "measurements"]).nullish(),
  attempt: z.number().int().nonnegative().optional(),
  lastProgressAt: z.string().optional(),
  waitMs: z.number().nonnegative().optional(),
};
export const outcome = z.object({
  id: z.string(),
  state: z.enum(["pending", "executing", "accepted", "rejected", "expired", "failed"]),
  statusPath: z
    .string()
    .regex(/^\/api\/agents\/plans\/plan_[a-f0-9]{32}$/)
    .optional(),
  retry: z.enum(["check_status_before_retry", "review_before_retry"]).optional(),
  progress: z
    .object({
      ...operationTiming,
      step: z
        .string()
        .regex(/^[a-z0-9_-]{1,64}$/)
        .optional(),
      downloadedBytes: z.number().int().nonnegative().optional(),
      cancelling: z.boolean().optional(),
      id: z.string().optional(),
      phase: z.string(),
      errorCode: z.string().nullish(),
      jobId: z.string().nullish(),
      deploymentId: deploymentId.nullish(),
      previousDeploymentId: deploymentId.nullish(),
      updatedAt: z.string().optional(),
    })
    .nullish(),
  result: z
    .object({
      operationId: z.string().optional(),
      environmentRetained: z.boolean().optional(),
      code: z
        .string()
        .regex(/^[A-Z0-9_]{1,64}$/)
        .optional(),
      status: z.string().optional(),
      projectId: projectId.optional(),
      deploymentId: deploymentId.optional(),
      modelId: modelId.optional(),
      instanceId: instanceId.optional(),
      jobId: z.string().optional(),
      previewId: z.string().optional(),
      domainId: z.string().nullable().optional(),
      hostname: z.string().optional(),
      phase: z.string().optional(),
      ok: z.boolean().optional(),
      key: envKey.optional(),
      target: z.string().optional(),
      redeployRequired: z.boolean().optional(),
      environmentKeys: z.array(envKey).optional(),
      enabled: z.boolean().optional(),
      ttlHours: z.number().optional(),
      cancellationRequested: z.boolean().optional(),
    })
    .nullish(),
});
