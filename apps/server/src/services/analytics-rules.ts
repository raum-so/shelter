import { createHash } from "node:crypto";
import { z } from "zod";
import type { Database } from "../lib/database.js";
import type { DomainRow } from "../types/models.js";

// This is a deliberately small literal path grammar. Never accept router
// expressions, encoded data, query parameters, or a full URL from the panel.
const pathSchema = z.string().max(120)
  .regex(/^\/(?:[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?)?$/)
  .refine(path => !/^\/(?:_shelter|_next|healthz?|readyz?|metrics)(?:\/|$)/i.test(path))
  .transform(path => path.replace(/\/$/, "") || "/");
const pageSchema = pathSchema.refine(path => !/^\/api(?:\/|$)/i.test(path));
const name = z.string().trim().min(1).max(60).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const goalSchema = z.discriminatedUnion("method", [
  z.strictObject({ name, path: pageSchema, method: z.literal("GET"), status: z.literal(200) }),
  z.strictObject({ name, path: pathSchema, method: z.literal("POST"), status: z.literal([200, 201, 202, 204]) })
]);

function unique(keys: string[]) {
  return new Set(keys).size === keys.length;
}

export const analyticsConfigSchema = z.strictObject({
  enabled: z.boolean(),
  discovery: z.boolean().optional(),
  pages: z.array(pageSchema).max(12).refine(unique),
  goals: z.array(goalSchema).max(12)
    .refine(goals => unique(goals.map(goal => goal.name.toLowerCase())))
    .refine(goals => unique(goals.map(goal => goal.method + goal.path)))
});
export const analyticsSettingsSchema = analyticsConfigSchema.extend({
  generation: z.string().max(64).regex(/^[a-zA-Z0-9_-]*$/)
});

export type AnalyticsGoal = z.infer<typeof goalSchema>;
export type AnalyticsConfig = z.infer<typeof analyticsConfigSchema>;
export type AnalyticsSettings = z.infer<typeof analyticsSettingsSchema>;
export interface AnalyticsSeries {
  key: string;
  method: "GET" | "POST";
  path: string | null;
  status: number;
  goal: string | null;
}

export function defaultAnalyticsSettings(): AnalyticsSettings {
  return { enabled: false, generation: "", pages: ["/"], goals: [] };
}

export function analyticsEligible(database: Database, domain: DomainRow): boolean {
  if (domain.status !== "active" || domain.password_protection_enabled || domain.redirect_to_domain_id) return false;
  const project = database.getMutableProject(domain.project_id);
  if (!project?.active_deployment_id) return false;
  const deployment = database.getDeployment(project.active_deployment_id);
  return Boolean(deployment?.internal_port && deployment.project_id === project.id
    && deployment.deployment_scope !== "preview" && deployment.runtime_kind !== "files");
}

// Pages and GET goals share a single source counter. Only bounded identifiers
// derived from operator-defined rules can appear as time series labels.
export function analyticsSeries(config: AnalyticsConfig): AnalyticsSeries[] {
  const sources = new Map<string, AnalyticsSeries>();
  function add(method: AnalyticsSeries["method"], path: string | null, status: number, goal: string | null) {
    const key = createHash("sha256").update(JSON.stringify([method, path, status])).digest("hex").slice(0, 24);
    sources.set(key, { key, method, path, status, goal });
  }
  add("GET", null, 200, null);
  for (const path of config.pages) add("GET", path, 200, null);
  for (const goal of config.goals) add(goal.method, goal.path, goal.status, goal.name);
  return [...sources.values()];
}
