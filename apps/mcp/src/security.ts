import { stripVTControlCharacters } from "node:util";
import { ApiError, ShelterClient } from "@shelter/client/api";
import { configPaths, readConfig, resolveCredentials, type Credentials } from "@shelter/client/config";
import { join } from "node:path";
import { z } from "zod";

export class ToolError extends Error {
  constructor(readonly code: string, message: string, readonly planId?: string) {
    super(message);
  }
}

export function agentPaths() {
  const paths = configPaths();
  return { ...paths, file: join(paths.directory, "agent.json") };
}

export async function localCredentials(): Promise<Credentials> {
  try {
    if (process.env.SHELTER_TOKEN || process.env.SHELTER_URL) return await resolveCredentials();
    return await readConfig(agentPaths()) ?? await resolveCredentials();
  } catch {
    throw new ToolError("LOGIN_REQUIRED", "Use shelter_connect or run shelter-mcp login --server <origin> in your terminal.");
  }
}

const identitySchema = z.object({
  authentication: z.object({ type: z.literal("api_token"), token: z.object({
    features:z.array(z.string().regex(/^[a-z0-9-]{1,48}$/)).max(32).optional(),
    allProjects: z.boolean().optional(), allInstances: z.boolean().optional(),
    scopes: z.array(z.string().max(64)).max(32),
    projectIds: z.array(z.string().regex(/^prj_[A-Za-z0-9_-]{1,100}$/)).optional(),
    modelIds:z.array(z.string().regex(/^mdl_[a-f0-9]{32}$/)).max(50).optional(),
    instanceIds: z.array(z.string().regex(/^sb_[a-f0-9]{32}$/)).optional()
  }) })
});

export async function identify(client: ShelterClient) {
  const identity = identitySchema.parse(await client.request("/api/api-tokens/current")).authentication.token;
  const { scopes } = identity;
  const legacyRead = scopes.length === 1 && scopes[0] === "projects:read";
  if (!legacyRead && !(scopes.includes("agent:read") && scopes.every(scope => scope.startsWith("agent:")))) {
    throw new ToolError("UNSAFE_TOKEN", "Use an agent token or a legacy read-only token. Broad management tokens are refused.");
  }
  return { ...identity, serverUrl: client.serverUrl, legacyRead };
}

export type Identity = Awaited<ReturnType<typeof identify>>;
export type Connection = { client: ShelterClient; identity: Identity };

export async function connect(credentials: Credentials): Promise<Connection> {
  const client = new ShelterClient(credentials, fetch, 4 * 1024 * 1024);
  return { client, identity: await identify(client) };
}

const secretLine = /(?:authorization|cookie|password|passwd|secret|(?:api|private|access)[_-]?key|token)["'\s]*[:=]|(?:bearer|basic)\s+\S+|shelter_pat_v1_|-----[A-Z ]*PRIVATE KEY|:\/\/[^/\s]+:[^/\s]+@|gh[pousr]_|github_pat_|eyJ[\w-]+\.[\w-]+\.[\w-]+|[A-Za-z0-9+_-]{48,}/i;
export function cleanText(value: string) {
  const text = stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}]/gu, " ");
  return secretLine.test(text) ? "[REDACTED]" : text.slice(0, 1500);
}

export function result(data: object, isError = false) {
  const text = JSON.stringify(data, (_key, value: unknown) => typeof value === "string" ? cleanText(value) : value);
  if (Buffer.byteLength(text) > 160_000) {
    throw new ToolError("OUTPUT_LIMIT", "Response exceeded the safe size. Request fewer results.");
  }
  return { content: [{ type: "text" as const, text }], structuredContent: JSON.parse(text) as Record<string, unknown>, isError };
}

export function failure(error: unknown) {
  if (error instanceof ToolError) return result({ code: error.code, message: error.message, planId: error.planId }, true);
  if (error instanceof ApiError) {
    return result({ status: error.status, code: error.code?.slice(0, 64) ?? "API_ERROR",
      message: error.status === 401 ? "Sign in again." : error.status === 403 ? "The token does not allow this action or target." :
        "Shelter rejected the request. Check the operation and current target state." }, true);
  }
  if (error instanceof z.ZodError) return result({ code: "INVALID_DATA", message: "Invalid tool arguments or unexpected API response." }, true);
  return result({ code: "CONNECTION_FAILED", message: "Check Shelter connectivity and API compatibility." }, true);
}
