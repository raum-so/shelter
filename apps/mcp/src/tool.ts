import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Connection, Identity } from "./security.js";

export interface Confirmation {
  message: string;
  typeToConfirm?: string | undefined;
}

export interface ReviewedSource {
  manifest: string;
  size: number;
  fileCount: number;
  excluded: number;
  paths: string[];
}
export interface Context extends Connection {
  assertCurrentLogin: () => Promise<void>;
  reviewedSource?: ReviewedSource;
  rememberSource: (review: ReviewedSource) => void;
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
  name: string,
  description: string,
  schema: T,
  run: (context: Context, input: z.output<T>) => Promise<object>,
  options: {
    feature?: string;
    workspace?: boolean;
    mutation?: boolean;
    local?: boolean;
    agent?: boolean;
    permissions?: string[];
    ui?: { resourceUri: string; preferredModelDisplayMode: "inline" };
  } = {},
): Definition {
  const inputSchema = z.toJSONSchema(schema, { target: "draft-7", io: "input" }) as Tool["inputSchema"];
  return {
    requiresWorkspace: Boolean(options.workspace),
    spec: {
      name: "shelter_" + name,
      description,
      inputSchema,
      ...(options.ui
        ? {
            _meta: {
              ui: { resourceUri: options.ui.resourceUri },
              "openai/ui": { preferredModelDisplayMode: options.ui.preferredModelDisplayMode },
            },
          }
        : {}),
      annotations: {
        readOnlyHint: !options.mutation,
        destructiveHint: Boolean(options.mutation),
        idempotentHint: !options.mutation,
        openWorldHint: true,
      },
    },
    visible: (identity, local) =>
      (!(options.local || options.workspace) || local) &&
      (!options.agent || !identity.legacyRead) &&
      (!options.feature || !!identity.features?.includes(options.feature)) &&
      (options.permissions ?? []).every((scope) => identity.scopes.includes("agent:" + scope)),
    run: (context, args) => run(context, schema.parse(args)),
  };
}

export {
  deploymentId,
  domainId,
  modelId,
  instanceId,
  operationTiming,
  outcome,
} from "../../server/src/lib/agent-outcome.js";
