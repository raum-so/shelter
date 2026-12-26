import { readFile } from "node:fs/promises";
import { parseOptions, requirePositionals, requiredOption } from "./arguments.js";
import type { ApiRequestOptions, ShelterClient } from "@shelter/client/api";

type Method = NonNullable<ApiRequestOptions["method"]>;
interface Command {
  method: Method;
  path: string;
  body?: true;
  scope: string;
  description: string;
}

// Paths and scopes mirror the token-authenticated server routes. Bodies retain
// the server's schema so new configuration fields do not require CLI flags.
export const agentCommands: Record<string, Command> = {
  "agent-identity": {method:"GET",path:"/api/api-tokens/current",scope:"authenticated",description:"Inspect the token's capabilities and current resource selection"},
  "agent-databases": {method:"GET",path:"/api/agents/supabase",scope:"agent:read",description:"List granted Supabase instances without credentials"},
  "agent-models": {method:"GET",path:"/api/agents/models",scope:"agent:model-read",description:"List granted models, private app connections and health"},
  "agent-model-inspect": {method:"POST",path:"/api/agents/models/inspect",body:true,scope:"agent:model-read + agent:model-provision",description:"Check a Hugging Face repository and available server capacity"},
  "agent-diagnose": {method:"GET",path:"/api/agents/projects/{projectId}/diagnosis",scope:"agent:read",description:"Diagnose the active route, current version, worker and any granted runtime signals"},
  "agent-traffic": {method:"GET",path:"/api/agents/projects/{projectId}/traffic?domainId={domainId}",scope:"agent:analytics",description:"Read opted-in aggregate page requests"},
  "agent-plan": {method:"POST",path:"/api/agents/plans",body:true,scope:"agent:read + action grants",description:"Review an operation and its exact impact before approval"},
  "agent-execute": {method:"POST",path:"/api/agents/plans/{planId}/execute",body:true,scope:"agent:read + action grants",description:"Submit one explicit approval or rejection for a reviewed plan. Check agent-action before retrying."},
  "agent-action": {method:"GET",path:"/api/agents/plans/{planId}",scope:"agent:read",description:"Track the outcome and current step without replaying a change"},
  "agent-supabase": {method:"GET",path:"/api/agents/supabase/{instanceId}",scope:"agent:read",description:"Read granted app links, backup tests and pending operations"},
  "supabase-review": {method:"POST",path:"/api/supabase/connection-preview",scope:"environment:write + projects:write",body:true,description:"Preview changed variable names and review a production connection"},
  "supabase-list": { method: "GET", path: "/api/supabase", scope: "projects:read", description: "List managed Supabase instances without secrets" },
  "supabase-instance": { method: "GET", path: "/api/supabase/{instanceId}", scope: "projects:read", description: "Read Supabase status, jobs and backup metadata" },
  "supabase-create": { method: "POST", path: "/api/supabase", body: true, scope: "projects:write + domains:write", description: "Install a pinned Supabase stack" },
  "supabase-action": { method: "POST", path: "/api/supabase/{instanceId}/actions", body: true, scope: "deployments:write", description: "Start, stop, back up, restore, rotate Studio password, or archive Supabase" },
  "supabase-connect": { method: "POST", path: "/api/supabase/{instanceId}/connections", body: true, scope: "environment:write + projects:write + deployments:write", description: "Connect an app and optionally deploy with a matching review revision" },
  overview: { method: "GET", path: "/api/overview", scope: "projects:read", description: "Inspect the installation overview" },
  schema: { method: "GET", path: "/api/openapi.json", scope: "none", description: "Read the installed server's OpenAPI contract" },
  analyze: { method: "POST", path: "/api/projects/analyze", body: true, scope: "projects:read", description: "Analyze bounded file facts supplied as JSON" },
  "project-update": { method: "PATCH", path: "/api/projects/{projectId}", body: true, scope: "projects:write", description: "Update project configuration" },
  "project-delete": { method: "DELETE", path: "/api/projects/{projectId}", body: true, scope: "projects:write", description: "Delete a project; body requires confirmation matching its name" },
  environment: { method: "PUT", path: "/api/projects/{projectId}/environment", body: true, scope: "environment:write", description: "Replace production environment variables" },
  deployment: { method: "GET", path: "/api/deployments/{deploymentId}", scope: "projects:read", description: "Inspect deployment state" },
  zones: { method: "GET", path: "/api/settings/cloudflare/zones", scope: "domains:write", description: "List connected Cloudflare zones" },
  "domain-access": { method: "PUT", path: "/api/projects/{projectId}/domains/{domainId}/access", body: true, scope: "domains:write", description: "Configure password protection and search visibility" },
  "domain-revoke": { method: "POST", path: "/api/projects/{projectId}/domains/{domainId}/access/revoke", scope: "domains:write", description: "Revoke domain visitor sessions" },
  previews: { method: "GET", path: "/api/projects/{projectId}/previews", scope: "projects:read", description: "List preview settings and lifecycle state" },
  "preview-settings": { method: "PUT", path: "/api/projects/{projectId}/previews/settings", body: true, scope: "projects:write", description: "Configure pull-request previews" },
  "preview-environment": { method: "PUT", path: "/api/projects/{projectId}/previews/environment", body: true, scope: "environment:write", description: "Replace isolated preview environment variables" },
  "preview-delete": { method: "DELETE", path: "/api/projects/{projectId}/previews/{previewId}", scope: "deployments:write", description: "Remove a preview and its owned resources" }
};

export async function readJsonInput(source: string): Promise<unknown> {
  const limit = 4 * 1024 * 1024;
  let raw: string;
  if (source === "-") {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      const buffer = Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > limit) throw new Error("JSON input exceeds 4 MiB.");
      chunks.push(buffer);
    }
    raw = Buffer.concat(chunks).toString("utf8");
  } else {
    raw = await readFile(source, "utf8");
  }
  if (Buffer.byteLength(raw) > limit) throw new Error("JSON input exceeds 4 MiB.");
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    // JSON parser messages can include secrets from the request body.
    throw new Error("Input must be a valid JSON object.");
  }
}

export async function runAgentCommand(
  name: string, args: string[], client: ShelterClient
): Promise<unknown> {
  if (name === "api") {
    const options = parseOptions(args, ["input"]);
    const [method, path] = requirePositionals(options, 2);
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method ?? "")) throw new Error("Unsupported API method.");
    if (method === "GET" && options.values.input) throw new Error("GET requests cannot have an input body.");
    return client.request(path ?? "", {
      method: method as Method,
      ...(options.values.input ? { body: await readJsonInput(options.values.input) } : {})
    });
  }
  const command = agentCommands[name];
  if (!command) throw new Error("Unknown agent command.");
  const options = parseOptions(args, command.body ? ["input"] : []);
  const placeholders = command.path.match(/\{\w+\}/g) ?? [];
  const values = requirePositionals(options, placeholders.length);
  let path = command.path;
  placeholders.forEach((placeholder, index) => {
    const value = values[index] ?? "";
    if (!/^[a-zA-Z0-9_-]+$/.test(value)) throw new Error("Invalid resource ID.");
    path = path.replace(placeholder, value);
  });
  const body=command.body ? await readJsonInput(requiredOption(options,"input")) : undefined;
  if (name==="agent-execute" && (typeof body!=="object" || body===null || !("approved" in body) || typeof body.approved!=="boolean")) {
    throw new Error("Provide an explicit approved boolean for the reviewed plan.");
  }
  return client.request(path, {
    method: command.method,
    ...(command.body ? { body } : {})
  });
}
