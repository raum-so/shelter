import { realpath, stat } from "node:fs/promises";
import { isAbsolute, parse } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";
import { ApiError } from "@shelter/client/api";
import { collectLocalSource } from "./local-publish.js";
import type { LocalFile } from "../../server/src/lib/local-publish.js";
import { readValue } from "./secret.js";
import { cleanText, ToolError } from "./security.js";
import { deploymentId, domainId, instanceId, modelId, outcome, tool, type Context } from "./tool.js";
import { envKey, projectId, rootPath, saveLink } from "./workspace.js";

const planSchema = z.object({
  id: z.string().regex(/^plan_[a-f0-9]{32}$/),
  action: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  target: z.record(
    z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,63}$/),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ),
  expiresAt: z.iso.datetime(),
});
async function perform(
  context: Context,
  kind: string,
  input: object,
  description: string,
  provide?: () => Promise<string | LocalFile[]>,
) {
  const { client, confirm, signal } = context;
  const requested = { ...input, kind };
  const plan = planSchema.parse(
    await client.request("/api/agents/plans", { method: "POST", body: requested }),
  );
  // A response cannot extend the operation, obscure its arguments in the form
  // or downgrade a named confirmation to a checkbox.
  const typed =
    kind === "delete"
      ? "project"
      : kind === "domain-remove"
        ? "hostname"
        : kind === "supabase-restore"
          ? "instance"
          : kind === "model-delete"
            ? "model"
            : undefined;
  const typeToConfirm = plan.target.typeToConfirm;
  const entries = [...Object.entries(plan.action), ...Object.entries(plan.target)];
  if (
    (kind === "supabase-copy" && (typeof plan.target.storageTarget !== "string" ||
      !plan.target.storageTarget.trim() || typeof plan.target.backupCreatedAt !== "string" ||
      !Number.isFinite(Date.parse(plan.target.backupCreatedAt)))) ||
    Object.keys(plan.action).length !== Object.keys(requested).length ||
    Object.entries(requested).some(
      ([key, val]) => plan.action[key] !== val || Object.hasOwn(plan.target, key),
    ) ||
    entries.some(([, val]) => typeof val === "string" && cleanText(val) !== val) ||
    (typed
      ? typeof typeToConfirm !== "string" || !typeToConfirm.trim() || typeToConfirm !== plan.target[typed]
      : typeToConfirm !== undefined)
  ) {
    throw new ToolError("PLAN_MISMATCH", "Shelter returned an unexpected or unsafe plan. Check the target.");
  }
  // Keep the readable target and production impact first. Every supplied
  // argument stays visible, including the exact resource IDs for disambiguation.
  const internal = new Set([
    "appState",
    "serviceState",
    "connectionState",
    "mappingState",
    "linkState",
    "revision",
    "generation",
    "keyRevision",
    "modelState",
    "rollbackState",
    "backupState",
    "storageRevision",
    "typeToConfirm",
  ]);
  const main = [
    "kind",
    "project",
    "instance",
    "model",
    "name",
    "hostname",
    "environmentName",
    "availabilityImpact",
    "recovery",
  ];
  const priority = (key: string) =>
    main.includes(key) ? main.indexOf(key) : key.endsWith("Id") || key === "manifest" ? 100 : 50;
  const labels = new Map([
    ["kind", "Action"],
    ["environmentName", "Environment"],
    ["availabilityImpact", "Availability"],
    ["recovery", "Recovery"],
    ["signInDestination", "New sign-in destination"],
    ["modelRevision", "Model revision"],
    ["sourceBranch", "Source"],
    ["unconfirmedVariables", "Check in app code"],
    ["overwritten", "Replaced variables"],
    ["size", "Upload bytes"],
    ["storageTarget", "External destination"],
    ["backupCreatedAt", "Backup created"],
    ["activeDeploymentId", "Live deployment ID"],
  ]);
  const action = entries
    .filter(([key, val]) => val != null && (!internal.has(key) || Object.hasOwn(requested, key)))
    .sort(([a], [b]) => priority(a) - priority(b))
    .map(([key, val]) => {
      const label =
        labels.get(key) ??
        key
          .replace(/^[a-z]/, (letter) => letter.toUpperCase())
          .replace(/[A-Z]/g, (letter, index) => (index ? " " + letter.toLowerCase() : letter))
          .replace(/ id$/, " ID");
      const display = typeof val === "boolean" ? (val ? "yes" : "no") : String(val);
      return label + " · " + display;
    })
    .join("\n");
  const path = `/api/agents/plans/${plan.id}/execute`;
  let approved = false;
  let value: string | undefined;
  let files: LocalFile[] | undefined;
  let refusal: ToolError | undefined;
  try {
    approved = await confirm({
      message: `${description}\n${client.serverUrl}\n\n${action}`,
      typeToConfirm: typeof typeToConfirm === "string" ? typeToConfirm : undefined,
    });
    signal.throwIfAborted();
    if (approved && provide) {
      const provided = await provide();
      if (typeof provided === "string") value = provided;
      else files = provided;
      if (value && value.length > 65_536)
        throw new ToolError("VALUE_TOO_LONG", "The variable exceeds 65,536 characters.");
      signal.throwIfAborted();
    }
    // Reading the selected files or waiting for the hidden prompt can outlive
    // the login that opened the review.
    if (approved) {
      await context.assertCurrentLogin();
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
    const response = await client.request(path, {
      method: "POST",
      body: { approved: true, confirmation: typeToConfirm, value, files },
    });
    const accepted = outcome.parse(response);
    if (accepted.id !== plan.id || accepted.state !== "accepted") throw new Error();
    return accepted;
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) throw error;
    throw new ToolError(
      "CHECK_ACTION",
      "Outcome uncertain. Check shelter_get_action before any retry.",
      plan.id,
    );
  }
}

function action<T extends z.ZodObject>(
  name: string,
  kind: string,
  permissions: string[],
  schema: T,
  description: string,
  feature?: string,
) {
  return tool(name, description, schema, (context, input) => perform(context, kind, input, description), {
    mutation: true,
    agent: true,
    permissions,
    ...(feature ? { feature } : {}),
  });
}

const byProject = z.strictObject({ projectId });
const byDeployment = z.strictObject({ projectId, deploymentId });
const byDomain = z.strictObject({ projectId, domainId });
const byInstance = z.strictObject({ instanceId });
const hostname = z
  .string()
  .min(3)
  .max(253)
  .regex(/^[a-z0-9.-]+$/);
const name = z
  .string()
  .min(2)
  .max(80)
  .regex(/^[^\p{C}]+$/u);
const httpsUrl = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    !/[\p{C}]/u.test(value)
  );
});
const connection = {
  projectId,
  siteUrl: httpsUrl.max(1500),
  urlVariable: envKey.optional(),
  keyVariable: envKey.optional(),
};

async function submitSource(
  context: Context,
  input: { manifest: string; name?: string; projectId?: string },
) {
  const review = context.reviewedSource;
  if (!review || review.manifest !== input.manifest)
    throw new ToolError("REVIEW_REQUIRED", "Preview the current folder using shelter_preview_local_upload.");
  const paths = review.paths.join("\n");
  if (paths.length > 7500 || review.paths.some((path) => cleanText(path) !== path))
    throw new ToolError("SOURCE_LIMIT", "Review a smaller app folder or exclude files in .shelterignore.");
  const { size, fileCount } = review;
  const kind = input.projectId ? "upload-publish" : "upload-create";
  return perform(
    context,
    kind,
    { ...input, size, fileCount },
    `Send these local files from ${context.workspace} for a production deployment? Check every name for private files.\n${paths}\nDestination`,
    async () => {
      const next = await collectLocalSource(context.workspace!);
      if (next.preview.manifest !== input.manifest)
        throw new ToolError("SOURCE_CHANGED", "The files changed. Preview the upload again.");
      return next.files;
    },
  );
}
const manifest = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const reviewId = z.string().regex(/^mrv_[a-f0-9]{32}$/);
const byModel = z.strictObject({ modelId });
const linkModel = z.strictObject({ modelId, projectId });
const provision = ["model-read", "model-provision"];
const bind = ["model-read", "model-bind", "deploy"];
export const actions = [
  action(
    "create_model",
    "model-create",
    provision,
    z.strictObject({ reviewId }),
    "After review, download the inspected revision to this server and run a synthetic prediction. Use shelter_inspect_model first.",
    "models",
  ),
  action(
    "update_model",
    "model-update",
    provision,
    z.strictObject({ reviewId, modelId }),
    "After approval, warm a replacement for the same task and switch all affected apps only after a successful prediction.",
    "models",
  ),
  action(
    "start_model",
    "model-start",
    provision,
    byModel,
    "Start a stopped model and verify a local prediction after approval.",
    "models",
  ),
  action(
    "stop_model",
    "model-stop",
    provision,
    byModel,
    "Stop a private model after approval. Connected apps lose inference until restart.",
    "models",
  ),
  action(
    "test_model",
    "model-test",
    ["model-read", "model-invoke"],
    z.strictObject({ modelId, sample: z.enum(["first", "second"]).default("first") }),
    "After approval, run one built-in synthetic example. Never send prompts, app content or secrets.",
    "models",
  ),
  action(
    "connect_model",
    "model-bind",
    bind,
    linkModel,
    "After approval, give a server-side production app its own runtime credentials and deploy. No preview access.",
    "models",
  ),
  action(
    "disconnect_model",
    "model-unbind",
    bind,
    linkModel,
    "After approval, deploy the app without its model and retire the private connection after activation.",
    "models",
  ),
  action(
    "delete_model",
    "model-delete",
    ["model-read", "model-delete"],
    byModel,
    "After named confirmation, delete an unbound model and remove unreferenced weights.",
    "models",
  ),
  tool(
    "preview_local_upload",
    "Inspect eligible local source after approval. Return only file names, excluded count, bytes and a manifest ID. No upload.",
    z.strictObject({}),
    async ({ workspace, rememberSource, confirm }) => {
      if (
        !(await confirm({
          message: `Scan ordinary application source files in ${workspace} to prepare a local upload? File names will be visible to the agent. Source stays local until a second approval.`,
        }))
      )
        throw new ToolError("NOT_CONFIRMED", "Local source review declined.");
      const { preview } = await collectLocalSource(workspace!);
      rememberSource(preview);
      return preview;
    },
    { workspace: true, agent: true, permissions: ["upload", "deploy"], feature: "local-publish" },
  ),
  tool(
    "create_local_project",
    "Publish a reviewed local manifest as a new project after exact file approval. Use shelter_preview_local_upload first.",
    z.strictObject({ name, manifest }),
    submitSource,
    {
      workspace: true,
      mutation: true,
      agent: true,
      permissions: ["create", "deploy", "upload"],
      feature: "local-publish",
    },
  ),
  tool(
    "publish_local_project",
    "Replace an upload project's current source and deploy only the reviewed local files. Use shelter_preview_local_upload first.",
    z.strictObject({ projectId, manifest }),
    submitSource,
    {
      workspace: true,
      mutation: true,
      agent: true,
      permissions: ["deploy", "upload"],
      feature: "local-publish",
    },
  ),
  tool(
    "use_workspace",
    "Select the current local repository folder for this MCP session. Requires interactive approval before reading its manifests.",
    z.strictObject({
      path: z
        .string()
        .min(1)
        .max(1024)
        .regex(/^[^\p{C}]+$/u)
        .refine(isAbsolute),
    }),
    async ({ confirm, selectWorkspace, client }, { path }) => {
      const root = await realpath(path).catch(() => undefined);
      if (
        !root ||
        parse(root).root === root ||
        root === homedir() ||
        /[\p{C}]/u.test(root) ||
        root.length > 1024
      ) {
        throw new ToolError("INVALID_WORKSPACE", "Choose an individual project directory.");
      }
      if (
        !(await confirm({
          message: `Use ${root} for this Shelter session? The plugin may inspect Git metadata and supported manifests. Analysis sends reduced package facts and variable names to ${client.serverUrl}.`,
        }))
      ) {
        throw new ToolError("NOT_CONFIRMED", "Workspace access declined.");
      }
      if (!(await stat(root)).isDirectory())
        throw new ToolError("INVALID_WORKSPACE", "Expected a project directory.");
      selectWorkspace(root);
      return { selected: true };
    },
    { mutation: true, local: true },
  ),
  tool(
    "link_project",
    "Save an origin-specific local workspace mapping. This replaces any previous local link.",
    byProject,
    async ({ workspace, client, confirm }, { projectId }) => {
      const row = z
        .object({ project: z.object({ id: z.string(), name: z.string() }) })
        .parse(await client.request("/api/projects/" + projectId));
      if (
        row.project.id !== projectId ||
        !(await confirm({
          message: `Link ${workspace!} to ${cleanText(row.project.name)} (${projectId}) on ${client.serverUrl}?`,
        }))
      )
        throw new ToolError("NOT_CONFIRMED", "Link cancelled.");
      await saveLink(workspace!, client.serverUrl, projectId);
      return { projectId, linked: true };
    },
    { mutation: true, workspace: true },
  ),
  action(
    "deploy",
    "deploy",
    ["deploy"],
    byProject,
    "Deploy the latest remote branch or existing uploaded source to production. Local changes are not included.",
  ),
  action(
    "cancel_deployment",
    "cancel",
    ["cancel"],
    byDeployment,
    "Stop the specified queued or running deployment. A running build may take time to stop.",
  ),
  action(
    "rollback",
    "rollback",
    ["rollback"],
    byDeployment,
    "Restore this ready image as a new production deployment. This does not roll back database changes.",
  ),
  action(
    "create_project",
    "create",
    ["create", "deploy"],
    z.strictObject({
      name,
      repositoryUrl: httpsUrl.max(1024),
      branch: z.string().min(1).max(160),
      rootDirectory: rootPath.default("."),
      buildType: z.enum(["auto", "static", "node", "dockerfile"]).default("auto"),
      port: z.number().int().min(1).max(65535).default(3000),
    }),
    "Create a public HTTPS Git project, grant this agent access and queue its first production deployment.",
  ),
  action(
    "delete_project",
    "delete",
    ["delete"],
    byProject,
    "Delete this project, its deployments, variables and owned domain bindings. This cannot be undone.",
  ),
  action(
    "configure_previews",
    "preview-settings",
    ["preview"],
    byProject.extend({
      enabled: z.boolean(),
      domainId: domainId.optional(),
      ttlHours: z.number().int().min(1).max(168).default(72),
    }),
    "Configure GitHub PR previews. Enabling requires an active domain. Disabling closes all existing previews.",
  ),
  action(
    "close_preview",
    "preview-close",
    ["preview"],
    byProject.extend({ previewId: z.string().regex(/^prv_[a-f0-9]{32}$/) }),
    "Close this preview and remove its owned DNS and runtime resources.",
  ),
  action(
    "add_domain",
    "domain-add",
    ["domains"],
    byProject.extend({
      hostname,
      connection: z.enum(["cloudflare", "external"]),
      zoneId: z
        .string()
        .regex(/^[a-f0-9]{32}$/i)
        .optional(),
    }),
    "Add a project domain. Cloudflare provisioning can publish DNS. External domains require ownership verification.",
  ),
  action(
    "verify_domain",
    "domain-verify",
    ["domains"],
    byDomain,
    "Verify the external domain and provision its custom hostname and TLS when ready.",
  ),
  action(
    "set_primary_domain",
    "domain-primary",
    ["domains"],
    byDomain.extend({ redirectPrevious: z.boolean().default(false) }),
    "Make this active hostname primary. Review all redirects and any traffic counters that will stop.",
    "primary-domain",
  ),
  action(
    "remove_domain",
    "domain-remove",
    ["domains"],
    byDomain,
    "Remove this binding and its owned DNS record or custom hostname. This can interrupt traffic.",
  ),
  tool(
    "set_environment",
    "Set one key using a local hidden prompt or a preconfigured MCP variable. Never pass a value in chat.",
    byProject.extend({ key: envKey, target: z.enum(["preview", "production"]) }),
    async (context, input) => {
      const variable = "SHELTER_MCP_VALUE_" + input.key;
      const source = process.env[variable] === undefined ? "a separate hidden desktop prompt" : variable;
      return perform(
        context,
        "environment",
        input,
        `Set one variable from ${source}. Other keys will be preserved.`,
        () => readValue(context.client.serverUrl, input, context.signal),
      );
    },
    { mutation: true, permissions: ["environment"], local: true },
  ),
  action(
    "create_supabase",
    "supabase-create",
    ["supabase", "domains", "environment"],
    z.strictObject({
      ...connection,
      name,
      apiHostname: hostname,
      studioHostname: hostname,
    }),
    "Provision Supabase, publish API and protected Studio hostnames, grant agent access and connect the app using public keys.",
  ),
  action(
    "connect_supabase",
    "supabase-connect",
    ["supabase", "environment"],
    byInstance.extend(connection),
    "Connect this app to Supabase and set its public URL and anon-key variables. A redeploy may be required. Adding a new sign-in destination requires domain permission and the app’s current primary URL.",
  ),
  action(
    "publish_with_supabase",
    "supabase-publish",
    ["supabase", "environment", "deploy"],
    byInstance.extend({ ...connection, replace: z.boolean().optional() }),
    "Connect an app, deploy its current production source, then test reachability. Review overwritten variables. A new sign-in destination needs domain permission and must match the primary app URL. Track the plan with shelter_get_action.",
    "supabase-workflows",
  ),
  action(
    "create_supabase_and_publish",
    "supabase-create-publish",
    ["supabase", "domains", "environment", "deploy"],
    z.strictObject({
      ...connection,
      name,
      apiHostname: hostname,
      studioHostname: hostname,
      replace: z.boolean().optional(),
    }),
    "Create a separate Supabase database with two domains, grant access, connect, deploy production and test. Track the same plan.",
    "supabase-workflows",
  ),
  action(
    "test_supabase_connection",
    "supabase-check",
    ["supabase"],
    byInstance.extend({ projectId }),
    "Test Supabase reachability from the active app. This does not verify application logic or row policies.",
    "supabase-workflows",
  ),
  action(
    "allow_supabase_redirect",
    "supabase-redirect",
    ["supabase", "domains"],
    byInstance.extend({ projectId, siteUrl: httpsUrl.max(1500) }),
    "Add only the current primary app address as a sign-in destination. Existing redirects remain. Sign-in may pause briefly.",
    "supabase-workflows",
  ),
  action(
    "disconnect_supabase",
    "supabase-disconnect",
    ["supabase", "environment"],
    byInstance.extend({ projectId }),
    "Remove this link and unchanged managed variables. Keep database contents. Rebuild the app to apply.",
    "supabase-workflows",
  ),
  action(
    "verify_supabase_backup",
    "supabase-verify",
    ["supabase"],
    byInstance.extend({ backupId: z.string().regex(/^sbb_[a-f0-9]{32}$/) }),
    "Verify the encrypted snapshot and test the database, sign-in and file access on a disposable isolated copy. The live instance stays in place. Requires additional capacity.",
    "supabase-workflows",
  ),
  action(
    "copy_supabase_backup",
    "supabase-copy",
    ["supabase", "backup-copy"],
    byInstance.extend({ backupId: z.string().regex(/^sbb_[a-f0-9]{32}$/) }),
    "Send the selected encrypted backup to the saved external storage and verify the copy. The database continues running.",
    "supabase-copy",
  ),
  action(
    "start_supabase",
    "supabase-start",
    ["supabase"],
    byInstance,
    "Start this managed Supabase instance.",
  ),
  action(
    "stop_supabase",
    "supabase-stop",
    ["supabase"],
    byInstance,
    "Stop this Supabase instance. All connected apps may lose access.",
  ),
  action(
    "backup_supabase",
    "supabase-backup",
    ["supabase"],
    byInstance,
    "Create an encrypted cold backup. This interrupts all apps using this instance until it restarts.",
  ),
  action(
    "restore_supabase",
    "supabase-restore",
    ["supabase", "restore"],
    byInstance.extend({ backupId: z.string().regex(/^sbb_[a-f0-9]{32}$/) }),
    "Replace this database and storage with the chosen backup. Later changes can be lost.",
  ),
];
