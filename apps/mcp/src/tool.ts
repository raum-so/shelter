import { envKey, projectId } from "./workspace.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Connection, Identity } from "./security.js";

export interface Confirmation {
  message: string;
  typeToConfirm?: string | undefined;
}

export interface Context extends Connection {
  workspace?: string;
  selectWorkspace: (path: string) => void;
  confirm: (request: Confirmation) => Promise<boolean>;
  signal: AbortSignal;
}

export interface Definition {
  spec: Tool;
  requiresWorkspace: boolean;
  visible: (identity: Identity, local: boolean) => boolean;
  run: (context: Context, args: unknown) => Promise<object>;
}

export function tool<T extends z.ZodObject>(
  name: string, description: string, schema: T,
  run: (context: Context, input: z.output<T>) => Promise<object>,
  options: { workspace?: boolean; mutation?: boolean; local?: boolean; agent?: boolean; permissions?: string[] } = {}
): Definition {
  const inputSchema = z.toJSONSchema(schema, { target: "draft-7", io: "input" }) as Tool["inputSchema"];
  return {
    requiresWorkspace: Boolean(options.workspace),
    spec: { name: "shelter_" + name, description, inputSchema,
      annotations: { readOnlyHint: !options.mutation, destructiveHint: Boolean(options.mutation),
        idempotentHint: !options.mutation, openWorldHint: true } },
    visible: (identity, local) => (!(options.local || options.workspace) || local) && (!options.agent || !identity.legacyRead)
      && (options.permissions ?? []).every(scope => identity.scopes.includes("agent:" + scope)),
    run: (context, args) => run(context, schema.parse(args))
  };
}

export const deploymentId = z.string().regex(/^dep_[a-zA-Z0-9_-]{1,100}$/);
export const domainId = z.string().regex(/^dom_[a-f0-9]{32}$/);
export const instanceId = z.string().regex(/^sb_[a-f0-9]{32}$/);

export const outcome = z.object({
  id: z.string(), state: z.enum(["pending","executing","accepted","rejected","expired","failed"]),
  result: z.object({ code: z.string().regex(/^[A-Z0-9_]{1,64}$/).optional(), status: z.string().optional(), projectId: projectId.optional(), deploymentId: deploymentId.optional(),
    instanceId: instanceId.optional(), jobId: z.string().optional(), previewId: z.string().optional(),
    domainId: z.string().nullable().optional(), hostname: z.string().optional(), phase: z.string().optional(), ok: z.boolean().optional(),
    key: envKey.optional(), target: z.string().optional(), redeployRequired: z.boolean().optional(),
    environmentKeys: z.array(envKey).optional(), enabled: z.boolean().optional(), ttlHours: z.number().optional(),
    cancellationRequested: z.boolean().optional() }).nullish()
});
