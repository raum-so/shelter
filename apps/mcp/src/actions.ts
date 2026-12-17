import { realpath, stat } from "node:fs/promises";
import { isAbsolute, parse } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { ApiError } from "@shelter/client/api";
import { readValue } from "./secret.js";
import { cleanText, ToolError } from "./security.js";
import { deploymentId, domainId, instanceId, outcome, tool, type Context } from "./tool.js";
import { envKey, projectId, rootPath, saveLink } from "./workspace.js";

const planSchema = z.object({
  id: z.string().regex(/^plan_[a-f0-9]{32}$/),
  action: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  target: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,63}$/), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  expiresAt: z.iso.datetime()
});
async function perform(context: Context, kind: string, input: object, description: string, provide?: () => Promise<string>) {
  const { client, confirm, signal } = context;
  const requested = { ...input, kind };
  const plan = planSchema.parse(await client.request("/api/agents/plans", { method: "POST", body: requested }));
  // A response cannot extend the operation, obscure its arguments in the form
  // or downgrade a named confirmation to a checkbox.
  const typed = kind === "delete" ? "project" : kind === "domain-remove" ? "hostname"
    : kind === "supabase-restore" ? "instance" : undefined;
  const typeToConfirm = plan.target.typeToConfirm;
  const entries = [...Object.entries(plan.action), ...Object.entries(plan.target)];
  if (Object.keys(plan.action).length !== Object.keys(requested).length ||
      Object.entries(requested).some(([key, val]) => plan.action[key] !== val || Object.hasOwn(plan.target, key)) ||
      entries.some(([, val]) => typeof val === "string" && cleanText(val) !== val) ||
      (typed ? typeof typeToConfirm !== "string" || !typeToConfirm.trim() || typeToConfirm !== plan.target[typed]
        : typeToConfirm !== undefined)) {
    throw new ToolError("PLAN_MISMATCH", "Shelter returned an unexpected or unsafe plan. Check the target.");
  }
  const action = entries.filter(([, val]) => val != null).map(([key, val]) => `${key} = ${val}`).join("\n");
  const path = `/api/agents/plans/${plan.id}/execute`;
  let approved = false;
  let value: string | undefined;
  let refusal: ToolError | undefined;
  try {
    approved = await confirm({ message: `${description}\n${client.serverUrl}\n\n${action}`,
      typeToConfirm: typeof typeToConfirm === "string" ? typeToConfirm : undefined });
    signal.throwIfAborted();
    if (approved && provide) {
      value = await provide();
      if (value.length > 65_536) throw new ToolError("VALUE_TOO_LONG", "The variable exceeds 65,536 characters.");
      signal.throwIfAborted();
    }
  } catch (error) {
    if (error instanceof ToolError) refusal = error;
    approved = false;
  }
  if (!approved) {
    await client.request(path, { method: "POST", body: { approved: false } }).catch(() => undefined);
    throw refusal ?? new ToolError("NOT_CONFIRMED", "The action was not confirmed. No change was submitted.");
  }
  try {
    const response = await client.request(path, { method: "POST", body: { approved: true, confirmation: typeToConfirm, value } });
    const accepted = outcome.parse(response);
    if (accepted.id !== plan.id || accepted.state !== "accepted") throw new Error();
    return accepted;
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) throw error;
    throw new ToolError("CHECK_ACTION", "Outcome uncertain. Check shelter_get_action before any retry.", plan.id);
  }
}

function action<T extends z.ZodObject>(name: string, kind: string, permissions: string[], schema: T, description: string) {
  return tool(name, description, schema, (context, input) => perform(context, kind, input, description),
    { mutation: true, agent: true, permissions });
}

const byProject = z.strictObject({ projectId });
const byDeployment = z.strictObject({ projectId, deploymentId });
const byDomain = z.strictObject({ projectId, domainId });
const byInstance = z.strictObject({ instanceId });
const hostname = z.string().min(3).max(253).regex(/^[a-z0-9.-]+$/);
const name = z.string().min(2).max(80).regex(/^[^\p{C}]+$/u);
const httpsUrl = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && !/[\p{C}]/u.test(value);
});
const connection = { projectId, siteUrl: httpsUrl.max(1500), urlVariable: envKey.optional(), keyVariable: envKey.optional() };

export const actions = [
  tool("use_workspace", "Select the current local repository folder for this MCP session. Requires interactive approval before reading its manifests.",
    z.strictObject({ path: z.string().min(1).max(1024).regex(/^[^\p{C}]+$/u).refine(isAbsolute) }),
    async ({ confirm, selectWorkspace, client }, { path }) => {
      const root = await realpath(path).catch(() => undefined);
      if (!root || parse(root).root === root || root === homedir() || /[\p{C}]/u.test(root) || root.length > 1024) {
        throw new ToolError("INVALID_WORKSPACE", "Choose an individual project directory.");
      }
      if (!await confirm({ message: `Use ${root} for this Shelter session? The plugin may inspect Git metadata and supported manifests. Analysis sends reduced package facts and variable names to ${client.serverUrl}.` })) {
        throw new ToolError("NOT_CONFIRMED", "Workspace access declined.");
      }
      if (!(await stat(root)).isDirectory()) throw new ToolError("INVALID_WORKSPACE", "Expected a project directory.");
      selectWorkspace(root);
      return { selected: true };
    }, { mutation: true, local: true }),
  tool("link_project", "Save an origin-specific local workspace mapping. This replaces any previous local link.", byProject,
    async ({ workspace, client, confirm }, { projectId }) => {
      const row = z.object({ project: z.object({ id: z.string(), name: z.string() }) })
        .parse(await client.request("/api/projects/" + projectId));
      if (row.project.id !== projectId || !await confirm({
        message: `Link ${workspace!} to ${cleanText(row.project.name)} (${projectId}) on ${client.serverUrl}?`
      })) throw new ToolError("NOT_CONFIRMED", "Link cancelled.");
      await saveLink(workspace!, client.serverUrl, projectId);
      return { projectId, linked: true };
    }, { mutation: true, workspace: true }),
  action("deploy", "deploy", ["deploy"], byProject,
    "Deploy the latest remote branch or existing uploaded source to production. Local changes are not included."),
  action("cancel_deployment", "cancel", ["cancel"], byDeployment,
    "Stop the specified queued or running deployment. A running build may take time to stop."),
  action("rollback", "rollback", ["rollback"], byDeployment,
    "Restore this ready image as a new production deployment. This does not roll back database changes."),
  action("create_project", "create", ["create","deploy"], z.strictObject({
    name, repositoryUrl: httpsUrl.max(1024), branch: z.string().min(1).max(160), rootDirectory: rootPath.default("."),
    buildType: z.enum(["auto","static","node","dockerfile"]).default("auto"), port: z.number().int().min(1).max(65535).default(3000)
  }), "Create a public HTTPS Git project, grant this agent access and queue its first production deployment."),
  action("delete_project", "delete", ["delete"], byProject,
    "Delete this project, its deployments, variables and owned domain bindings. This cannot be undone."),
  action("configure_previews", "preview-settings", ["preview"], byProject.extend({
    enabled: z.boolean(), domainId: domainId.optional(), ttlHours: z.number().int().min(1).max(168).default(72)
  }), "Configure GitHub PR previews. Enabling requires an active domain. Disabling closes all existing previews."),
  action("close_preview", "preview-close", ["preview"], byProject.extend({ previewId: z.string().regex(/^prv_[a-f0-9]{32}$/) }),
    "Close this preview and remove its owned DNS and runtime resources."),
  action("add_domain", "domain-add", ["domains"], byProject.extend({
    hostname, connection: z.enum(["cloudflare","external"]), zoneId: z.string().regex(/^[a-f0-9]{32}$/i).optional()
  }), "Add a project domain. Cloudflare provisioning can publish DNS. External domains require ownership verification."),
  action("verify_domain", "domain-verify", ["domains"], byDomain,
    "Verify the external domain and provision its custom hostname and TLS when ready."),
  action("remove_domain", "domain-remove", ["domains"], byDomain,
    "Remove this binding and its owned DNS record or custom hostname. This can interrupt traffic."),
  tool("set_environment", "Set one key using a local hidden prompt or a preconfigured MCP variable. Never pass a value in chat.",
    byProject.extend({ key: envKey, target: z.enum(["preview","production"]) }), async (context, input) => {
      const variable = "SHELTER_MCP_VALUE_" + input.key;
      const source = process.env[variable] === undefined ? "a separate hidden desktop prompt" : variable;
      return perform(context, "environment", input, `Set one variable from ${source}. Other keys will be preserved.`,
        () => readValue(context.client.serverUrl, input, context.signal));
    }, { mutation: true, permissions: ["environment"], local: true }),
  action("create_supabase", "supabase-create", ["supabase","domains","environment"], z.strictObject({
    ...connection, name, apiHostname: hostname, studioHostname: hostname
  }), "Provision Supabase, publish API and protected Studio hostnames, grant agent access and connect the app using public keys."),
  action("connect_supabase", "supabase-connect", ["supabase","environment"], byInstance.extend(connection),
    "Connect this app to Supabase and set its public URL and anon-key variables. A redeploy may be required."),
  action("start_supabase", "supabase-start", ["supabase"], byInstance, "Start this managed Supabase instance."),
  action("stop_supabase", "supabase-stop", ["supabase"], byInstance, "Stop this Supabase instance. All connected apps may lose access."),
  action("backup_supabase", "supabase-backup", ["supabase"], byInstance,
    "Create an encrypted cold backup. This interrupts all apps using this instance until it restarts."),
  action("restore_supabase", "supabase-restore", ["supabase","restore"],
    byInstance.extend({ backupId: z.string().regex(/^sbb_[a-f0-9]{32}$/) }),
    "Replace this database and storage with the chosen backup. Later changes can be lost.")
];
