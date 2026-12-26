import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { unzipSync } from "fflate";
import { testPanel } from "./helpers/agent-panel.mjs";
import { newId } from "../apps/server/dist/lib/security.js";
import { SupabaseStore } from "../apps/server/dist/services/supabase-store.js";
import { createGitProject } from "../apps/server/dist/routes/projects.js";

const root = resolve(import.meta.dirname, "..");
const distribution = join(root, "dist/mcp");
const archive = join(distribution, "shelter-mcp.tgz");
const zip = await readFile(join(distribution, "shelter-codex.zip"));
const metadata = JSON.parse(await readFile(join(distribution, "metadata.json"), "utf8"));
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const hash = data => "sha512-" + createHash("sha512").update(data).digest("base64");
const files = unzipSync(zip);
const binary = "plugins/shelter/bin/shelter.mjs";

test("the tested package installs offline with no lifecycle scripts or runtime dependencies", async t => {
  const temp = await mkdtemp(join(tmpdir(), "shelter-install-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  assert.equal(metadata.name, "@shelter/mcp");
  assert.equal(metadata.version, version);
  assert.equal(hash(await readFile(archive)), metadata.integrity);
  const prefix = join(temp, "install");
  execFileSync("npm", ["install", "--global", "--prefix", prefix, "--offline", "--ignore-scripts", "--no-audit", "--no-fund", archive],
    { cwd: temp, stdio: "pipe" });
  const bin = join(prefix, "bin/shelter-mcp");
  const run = args => execFileSync(bin, args, { cwd: temp, encoding: "utf8" }).trim();
  assert.equal(run(["--version"]), version);
  assert.match(run(["--help"]), /shelter-mcp serve/);
  const pkg = JSON.parse(await readFile(join(prefix, "lib/node_modules/@shelter/mcp/package.json"), "utf8"));
  for (const key of ["scripts", "dependencies", "devDependencies", "private"]) assert.equal(pkg[key], undefined);
  assert.equal(pkg.version, version);
  assert.equal(hash(await readFile(bin)), hash(files[binary]));
});

test("the offline marketplace contains only the executable, manifests, notices, README, icon and four skills", () => {
  assert.equal(hash(zip), metadata.marketplaceIntegrity);
  // Fixed DOS time/date in the local file header, independent of host timezone.
  assert.equal(zip.readUInt16LE(10), 0);
  assert.equal(zip.readUInt16LE(12), ((2020 - 1980) << 9) | (1 << 5) | 1);
  const json = name => JSON.parse(Buffer.from(files[name]).toString("utf8"));
  const catalog = json(".agents/plugins/marketplace.json");
  assert.equal(catalog.name, "shelter-tools");
  assert.deepEqual(catalog.plugins[0].source, { source: "local", path: "./plugins/shelter" });
  const plugin = json("plugins/shelter/plugin.json");
  assert.equal(plugin.name, "shelter");
  assert.equal(plugin.version, version);
  assert.deepEqual(json("plugins/shelter/mcp.json").mcpServers.shelter, {
    type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/bin/shelter.mjs", "stdio"]
  });
  const skills = ["setup", "debug", "deploy", "manage"].map(name => "plugins/shelter/skills/shelter-" + name + "/SKILL.md");
  const notices = Buffer.from(files["plugins/shelter/bin/index.js.LEGAL.txt"]).toString("utf8");
  for (const name of ["@modelcontextprotocol/sdk", "zod", "fast-uri", "@fontsource-variable/dm-sans", "@fontsource-variable/newsreader"]) assert.ok(notices.includes(name));
  assert.deepEqual(Object.keys(files).sort(), [".agents/plugins/marketplace.json", "README.md", "LICENSE", "plugins/shelter/LICENSE",
    "plugins/shelter/assets/icon.png", "plugins/shelter/bin/index.js.LEGAL.txt", binary, "plugins/shelter/plugin.json",
    "plugins/shelter/mcp.json", ...skills].sort());
  for (const path of skills) {
    const source = Buffer.from(files[path]).toString("utf8");
    assert.ok(source.startsWith("---\nname: " + path.split("/").at(-2) + "\ndescription: "));
  }
});

test("an isolated stdio plugin pairs, matches, analyzes, deploys, cancels and rolls back through the built Shelter API", async t => {
  const { app, temp, config, db, serverUrl, headers, pair } = await testPanel(t);
  const path = "/api/settings/agents/plugin";
  assert.equal((await app.inject({ method: "GET", url: path })).statusCode, 401);
  const download = await app.inject({ method: "GET", url: path, headers });
  assert.equal(download.statusCode, 200);
  assert.equal(hash(download.rawPayload), metadata.marketplaceIntegrity);
  const plugin = join(temp, "plugins/shelter");
  await mkdir(join(plugin, "bin"), { recursive: true });
  await writeFile(join(temp, binary), unzipSync(download.rawPayload)[binary]);
  const repositoryUrl = "https://github.com/example/public.git";
  const { project, deployment } = createGitProject(config, db, { name: "Example", repositoryUrl });
  createGitProject(config, db, { name: "Hidden", repositoryUrl });
  const projectId = project.id;
  const sha = randomBytes(20).toString("hex");
  // Seed a worker-completed image. The test stops at the durable deployment
  // queue and must never contact GitHub, Docker, DNS or a real VPS.
  db.updateDeployment(deployment.id, { status: "ready", internal_port: 3000, image_tag: "local:test", commit_sha: sha });
  db.updateProject(project.id, { active_deployment_id: deployment.id });
  db.addLog(deployment.id, "stdout", "ready");
  const store = new SupabaseStore(db);
  const instanceId = newId("sb");
  const now = new Date().toISOString();
  store.create({ id: instanceId, name: "Example DB", version: "test", api_hostname: "api.example.org",
    studio_hostname: "studio.example.org", settings_json: "{}", encrypted_secrets: "", generation: newId("gen"),
    status: "stopped", database_port: null, error: null, created_at: now, updated_at: now });
  db.sqlite.prepare("UPDATE supabase_jobs SET status='ready' WHERE instance_id=?").run(instanceId);
  const variable = randomBytes(32).toString("base64url");
  const repo = join(temp, "repo");
  await mkdir(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "--initial-branch=main");
  git("remote", "add", "origin", repositoryUrl);
  await writeFile(join(repo, "package.json"), JSON.stringify({ scripts: { build: "vite build" }, dependencies: { vite: "^5" } }));
  await writeFile(join(repo, ".env.example"), "SAMPLE_SETTING=\n");
  const client = new Client({ name: "test", version }, { capabilities: { elicitation: { form: {} } } });
  let tokenId;
  let approved = true;
  let typedTarget;
  client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
    assert.equal(JSON.stringify(params).includes(variable), false);
    if (params.requestedSchema?.properties.target) {
      assert.ok(typedTarget);
      return { action: "accept", content: { target: typedTarget } };
    }
    if (params.requestedSchema?.properties.origin) return { action: "accept", content: { origin: serverUrl } };
    if (params.message.includes("/settings/api?agent=pair")) {
      tokenId = await pair(params.message, { projectIds: [projectId], instanceIds: [instanceId],
        permissions: ["agent:deploy","agent:cancel","agent:rollback","agent:host","agent:runtime","agent:environment",
          "agent:create","agent:delete","agent:preview","agent:supabase","agent:restore","agent:domains"] });
    }
    return approved ? { action: "accept", content: { approve: true } } : { action: "decline" };
  });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(temp, binary), "stdio"], cwd: plugin,
    env: { HOME: temp, XDG_CONFIG_HOME: join(temp, "config"), PLUGIN_ROOT: plugin, SHELTER_MCP_VALUE_SAMPLE_SETTING: variable }, stderr: "pipe" });
  await client.connect(transport);
  t.after(() => client.close());
  const logo = await readFile(join(root, "apps/web/public/brand/shelter-icon-64.png"));
  const cards = await client.listResources();
  assert.ok(cards.resources.some(card => card.uri.endsWith("project-card.html")));
  for (const card of cards.resources) {
    const { contents } = await client.readResource({ uri: card.uri });
    const markup = contents[0].text;
    assert.ok(markup.includes("data:image/png;base64," + logo.toString("base64")), card.uri);
    assert.equal(markup.match(/data:font\/woff2;base64,/g)?.length, 2, card.uri);
    assert.doesNotMatch(markup, /(?:src=["']|url\(["']?)https?:/);
    assert.ok(Buffer.byteLength(markup) < 220 * 1024, card.uri);
  }
  const invoke = async (name, args = {}, code) => {
    const reply = await client.callTool({ name: "shelter_" + name, arguments: args });
    assert.equal(JSON.stringify(reply).includes("shelter_pat_v1_"), false);
    assert.equal(JSON.stringify(reply).includes(variable), false);
    assert.equal(Boolean(reply.isError), Boolean(code), name + " returned " + reply.structuredContent?.code);
    if (code) assert.equal(reply.structuredContent.code, code);
    return reply.structuredContent;
  };
  await invoke("whoami", {}, "LOGIN_REQUIRED");
  assert.deepEqual((await invoke("connect")).projectIds, [projectId]);
  assert.ok(tokenId);
  assert.equal((await stat(join(temp, "config/shelter/agent.json"))).mode & 0o777, 0o600);
  assert.equal((await invoke("overview")).total, 1);
  assert.equal((await invoke("list_projects")).total, 1);
  assert.equal((await invoke("get_project", { projectId })).project.activeDeploymentId, deployment.id);
  await invoke("analyze_project", {}, "NO_WORKSPACE");
  await invoke("use_workspace", { path: repo });
  assert.equal((await invoke("find_project")).project.id, projectId);
  await invoke("link_project", { projectId });
  assert.equal((await invoke("find_project")).source, "local");
  const application = (await invoke("analyze_project")).analysis.applications[0];
  assert.equal(application.framework, "vite");
  assert.ok(application.environmentKeys.includes("SAMPLE_SETTING"));
  assert.deepEqual((await invoke("check_environment", { projectId, keys: application.environmentKeys })).missing, ["SAMPLE_SETTING"]);
  assert.deepEqual((await invoke("list_previews", { projectId })).previews, []);
  assert.deepEqual((await invoke("list_domains", { projectId })).domains, []);
  const domainId = newId("dom");
  db.createDomain({ id: domainId, project_id: projectId, hostname: "app.example.org", zone_id: null,
    dns_record_id: null, status: "error", error: null, created_at: now });
  typedTarget = "another.example.org";
  await invoke("remove_domain", { projectId, domainId }, "NOT_CONFIRMED");
  assert.equal((await invoke("list_domains", { projectId })).domains[0].hostname, "app.example.org");
  await invoke("configure_previews", { projectId, enabled: false, ttlHours: 24 });
  assert.equal((await invoke("list_previews", { projectId })).settings.ttlHours, 24);
  assert.deepEqual((await invoke("list_supabase")).instances.map(row => row.id), [instanceId]);
  const backup = await invoke("backup_supabase", { instanceId });
  const queuedBackup = (await invoke("get_supabase", { instanceId })).jobs.find(job => job.id === backup.result.jobId);
  assert.equal(queuedBackup.action, "backup");
  assert.equal(queuedBackup.status, "queued");
  store.finish(store.jobs(instanceId).find(job => job.id === backup.result.jobId));
  const backupId = newId("sbb");
  store.addBackup({ id: backupId, instance_id: instanceId, version: "test", generation: newId("gen"), status: "ready",
    encrypted_secrets: "", size_bytes: 50, sha256: null, created_at: now });
  typedTarget = "Wrong instance";
  await invoke("restore_supabase", { instanceId, backupId }, "NOT_CONFIRMED");
  typedTarget = "Example DB";
  const restore = await invoke("restore_supabase", { instanceId, backupId });
  assert.equal(store.jobs(instanceId).find(job => job.id === restore.result.jobId).backup_id, backupId);
  const target = { projectId, key: "SAMPLE_SETTING" };
  assert.equal((await invoke("set_environment", { ...target, target: "preview" })).result.redeployRequired, true);
  assert.deepEqual((await invoke("check_environment", { projectId, keys: [target.key] })).missing, [target.key]);
  assert.deepEqual((await invoke("check_environment", { projectId, target: "preview", keys: [target.key] })).missing, []);
  await invoke("set_environment", { ...target, target: "production" });
  assert.deepEqual((await invoke("check_environment", { projectId, keys: [target.key] })).missing, []);
  assert.equal(JSON.stringify(db.sqlite.prepare("SELECT * FROM agent_requests").all()).includes(variable), false);
  const created = await invoke("create_project", { name: "New site", repositoryUrl, branch: "main" });
  assert.equal(db.getDeployment(created.result.deploymentId).project_id, created.result.projectId);
  typedTarget = "Another site";
  await invoke("delete_project", { projectId: created.result.projectId }, "NOT_CONFIRMED");
  assert.ok(db.getMutableProject(created.result.projectId));
  assert.equal((await invoke("get_host_metrics")).sample, null);
  db.insertRuntimeLogs([{ project_id: projectId, deployment_id: deployment.id, stream: "stdout",
    message: "runtime value " + variable, source_timestamp: now, collected_at: now }]);
  const runtime = await invoke("get_runtime", { projectId });
  assert.equal(runtime.deploymentId, deployment.id);
  assert.equal(runtime.logs[0].message === "runtime value [REDACTED]", true);
  assert.equal((await invoke("get_runtime", { projectId, after: runtime.nextAfter })).logs.length, 0);
  const live = await invoke("wait_for_deployment", { deploymentId: deployment.id });
  assert.ok(live.servingProduction);
  assert.equal(live.deployment.commitSha, sha);
  assert.equal((await invoke("get_build_logs", { deploymentId: deployment.id })).logs.at(-1).message, "ready");
  approved = false;
  await invoke("deploy", { projectId }, "NOT_CONFIRMED");
  assert.equal(db.listDeployments(project.id).length, 1);
  approved = true;
  const queued = await invoke("deploy", { projectId });
  assert.equal(queued.result.status, "queued");
  assert.equal((await invoke("get_action", { planId: queued.id })).state, "accepted");
  await invoke("cancel_deployment", { projectId, deploymentId: queued.result.deploymentId });
  const cancelled = await invoke("wait_for_deployment", { deploymentId: queued.result.deploymentId });
  assert.equal(cancelled.deployment.status, "cancelled");
  assert.equal(cancelled.servingProduction, false);
  assert.equal(cancelled.activeDeploymentId, deployment.id);
  assert.equal(cancelled.deployment.progress.state, "finished");
  const receipt = await invoke("wait_for_action", { planId: queued.id, seconds: 1 });
  assert.equal(receipt.finished, true);
  assert.equal(receipt.progress.phase, "cancelled");
  assert.equal(receipt.progress.state, "finished");
  await invoke("rollback", { projectId, deploymentId: deployment.id }, "INVALID_ROLLBACK");
  // The cancelled build never replaced production. Complete a new deployment
  // before requesting a rollback to the retained image.
  const newer = (await invoke("deploy", { projectId })).result.deploymentId;
  db.updateDeployment(newer, {status:"ready",internal_port:3000,image_tag:"local:next",commit_sha:randomBytes(20).toString("hex")});
  db.updateProject(project.id, {active_deployment_id:newer});
  const diagnosis = await invoke("diagnose_project", { projectId });
  assert.equal(diagnosis.currentDeploymentId,newer);
  assert.equal(diagnosis.progress.state,"finished");
  const rollback = await invoke("rollback", { projectId, deploymentId: deployment.id });
  assert.equal(db.getDeployment(rollback.result.deploymentId).source_ref, "rollback:" + deployment.id);
  const revoked = await app.inject({ method: "DELETE", url: "/api/settings/api-tokens/" + tokenId, headers });
  assert.equal(revoked.statusCode, 204);
  assert.equal((await invoke("whoami", {}, "UNAUTHORIZED")).status, 401);
  assert.ok((await invoke("disconnect")).removed);
});
