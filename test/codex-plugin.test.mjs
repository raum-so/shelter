import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";
import { createGitProject } from "../apps/server/dist/routes/projects.js";
import { testPanel } from "./helpers/agent-panel.mjs";
import { checkCodexServices } from "./helpers/agent-services.mjs";

// Exercise Codex discovery and native operator forms without starting a model
// turn. The two profiles below never inherit user tokens, settings or cookies.
async function useCodex(temp, cwd, source, answer, verify) {
  const root = resolve(import.meta.dirname, "..");
  const env = { HOME: join(temp, "home"), CODEX_HOME: join(temp, "codex"), TMPDIR: temp,
    PATH: join(temp, "bin") + ":" + process.env.PATH, USER: "test" };
  for (const dir of [env.HOME, env.CODEX_HOME]) await mkdir(dir);
  const exec = (command, args) => execFileSync(command, args, { env, cwd, stdio: "ignore", timeout: 30_000 });
  if (source) {
    exec("npm", ["install","--global","--prefix",temp,"--offline","--ignore-scripts","--no-audit","--no-fund",
      join(root, "dist/mcp/shelter-mcp.tgz")]);
  }
  exec("codex", ["plugin","marketplace","add",source ? root : join(root, "dist/marketplace"),"--json"]);
  exec("codex", ["plugin","add","shelter@shelter-tools","--json"]);
  const child = spawn("codex", ["app-server","--stdio"], { cwd, env, stdio: ["pipe","pipe","ignore"] });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let counter = 0;
  const send = data => child.stdin.write(JSON.stringify(data) + "\n");
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++counter;
    const timeout = setTimeout(() => reject(new Error(method + " timed out")), 20_000);
    pending.set(id, response => {
      clearTimeout(timeout);
      if (response.error) reject(new Error(method + " failed"));
      else resolve(response.result);
    });
    send({ id, method, params });
  });
  const stop = () => {
    for (const finish of pending.values()) finish({ error: true });
    pending.clear();
  };
  child.on("exit", stop);
  child.stdin.on("error", stop);
  lines.on("line", async line => {
    try {
      const message = JSON.parse(line);
      if (message.method === "mcpServer/elicitation/request") {
        const response = await answer(message.params);
        send({ id: message.id, result: { content: null, ...response, _meta: null } });
      } else if (!message.method && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      }
    } catch { stop(); }
  });
  try {
    await call("initialize", { clientInfo: { name: "shelter-test", version: "1" }, capabilities: { experimentalApi: true } });
    send({ method: "initialized" });
    const skills = await call("skills/list", { cwds: [cwd], forceReload: true });
    const enabled = skills.data.flatMap(entry => entry.skills)
      .filter(skill => skill.enabled && skill.pluginId?.startsWith("shelter@"))
      .map(skill => skill.name.split(":").at(-1)).sort();
    assert.deepEqual(enabled, ["shelter-debug","shelter-deploy","shelter-manage","shelter-setup"]);
    const threadId = (await call("thread/start", { ephemeral: true, cwd })).thread.id;
    const discover = async () => {
      const { data } = await call("mcpServerStatus/list", { threadId });
      const entry = data.find(row => row.name.includes("shelter"));
      assert.ok(entry?.tools.shelter_whoami);
      return entry;
    };
    const server = await discover();
    assert.ok(server.tools.shelter_connect);
    assert.ok(server.tools.shelter_deploy);
    for(const name of ["connect_model","create_model","test_model","publish_with_supabase","verify_supabase_backup","preview_local_upload","set_primary_domain"])
      assert.ok(server.tools["shelter_"+name],name);
    const cardTools = {
      project_card: "project-card", list_projects: "projects", overview: "projects",
      list_domains: "domains", list_previews: "previews", get_build_logs: "logs",
      list_models:"models",inspect_model:"models",diagnose_project:"diagnosis",get_traffic:"traffic",
      get_runtime: "logs", list_supabase: "databases", get_supabase: "databases"
    };
    for (const [tool, card] of Object.entries(cardTools)) {
      const uri = `ui://shelter/${card}.html`;
      const meta = server.tools["shelter_" + tool]._meta;
      assert.equal(meta.ui.resourceUri, uri);
      assert.equal(meta["openai/ui"].preferredModelDisplayMode, "inline");
    }
    for (const card of new Set(Object.values(cardTools))) {
      const uri = `ui://shelter/${card}.html`;
      const resource = await call("mcpServer/resource/read", { threadId, server: server.name, uri });
      assert.equal(resource.contents[0].mimeType, "text/html;profile=mcp-app");
      const html = resource.contents[0].text;
      assert.match(html, /ui\/notifications\/tool-result/);
      const scripts = JSDOM.fragment(html).querySelectorAll("script");
      assert.equal(scripts.length, 1, card + " has one script");
      assert.equal(scripts[0].hasAttribute("src"), false, card + " script is embedded");
      const script = scripts[0].textContent;
      assert.ok(script.trim(), card + " script");
      assert.doesNotThrow(() => new Script(script), card + " script compiles");
    }
    const invoke = async (name, args = {}, code) => {
      const reply = await call("mcpServer/tool/call", { threadId, server: server.name, tool: "shelter_" + name, arguments: args });
      assert.equal(JSON.stringify(reply).includes("shelter_pat_v1_"), false);
      const result = reply.structuredContent ?? JSON.parse(reply.content[0].text);
      assert.equal(result.code, code, name);
      return result;
    };
    await invoke("project_card", { target: "test.example.org" }, "LOGIN_REQUIRED");
    await invoke("connect");
    // Once paired, discover only the tools covered by this particular grant.
    const granted=["analyze_project","cancel_deployment","check_environment","connect","deploy","diagnose_project",
      "disconnect","find_project","get_action","get_build_logs","get_deployment","get_project","get_supabase",
      "link_project","list_domains","list_previews","list_projects","list_supabase","overview","project_card",
      "use_workspace","wait_for_action","wait_for_deployment","whoami"];
    // Codex refreshes its tool catalog asynchronously after pairing.
    const expectTools = async check => {
      const deadline = Date.now() + 5000;
      for (;;) {
        const { tools } = await discover();
        try { check(tools); return; } catch (error) {
          if (Date.now() >= deadline) throw error;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
    };
    await expectTools(tools => assert.deepEqual(Object.keys(tools).sort(), granted.map(name=>"shelter_"+name).sort()));
    await verify(invoke, expectTools);
    await invoke("disconnect");
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      const timeout = setTimeout(() => child.kill("SIGKILL"), 3000);
      try { await exited; } finally { clearTimeout(timeout); }
    }
  }
}

for (const source of [false, true]) {
  test("Codex loads the " + (source ? "source" : "bundled") + " marketplace and respects native decisions", async t => {
    const { temp, config, db, serverUrl, pair } = await testPanel(t);
    const repositoryUrl = "https://github.com/example/public.git";
    const { project, deployment } = createGitProject(config, db, { name: "Test", repositoryUrl });
    const projectId = project.id;
    db.updateDeployment(deployment.id, { status: "failed", failure_kind: "build" });
    db.addLog(deployment.id, "stderr", "Missing build entry");
    const cwd = join(temp, "repo");
    await mkdir(cwd);
    for (const args of [["init","--initial-branch=main"], ["remote","add","origin",repositoryUrl]]) {
      execFileSync("git", args, { cwd, stdio: "ignore" });
    }
    await writeFile(join(cwd, "package.json"), JSON.stringify({ scripts: { build: "vite build" }, dependencies: { vite: "^6" } }));
    let approve = true;
    let grant = { projectIds: [projectId], permissions: ["agent:deploy","agent:cancel"] };
    const answer = async ({ message, requestedSchema }) => {
      if (requestedSchema.properties.origin) return { action: "accept", content: { origin: serverUrl } };
      if (message.includes("/settings/api?agent=pair")) {
        await pair(message, grant);
      }
      return approve ? { action: "accept", content: { approve: true } } : { action: "decline" };
    };
    await useCodex(temp, cwd, source, answer, async (invoke, expectTools) => {
      assert.deepEqual((await invoke("whoami")).projectIds, [projectId]);
      const { projectCard } = await invoke("project_card", { target: projectId });
      assert.equal(projectCard.latest.failureKind, "build");
      assert.deepEqual(projectCard.deployments.map(row => row.id), [deployment.id]);
      await invoke("project_card", { target: "missing.example.org" }, "PROJECT_NOT_FOUND");
      assert.equal((await invoke("list_projects")).projects[0].id, projectId);
      assert.deepEqual((await invoke("list_domains", { projectId })).domains, []);
      assert.deepEqual((await invoke("list_previews", { projectId })).previews, []);
      assert.deepEqual((await invoke("list_supabase")).instances, []);
      await invoke("list_domains", { hostname: "missing.example.org" }, "PROJECT_NOT_FOUND");
      await invoke("list_previews", { projectId, hostname: "test.example.org" }, "INVALID_DATA");
      await invoke("list_models", {}, "INSUFFICIENT_SCOPE");
      await invoke("inspect_model", {repository:"Infin8-AI/laya"}, "INSUFFICIENT_SCOPE");
      assert.ok((await invoke("diagnose_project",{projectId})).issues.includes("LATEST_BUILD_FAILED"));
      await invoke("get_runtime", { projectId }, "INSUFFICIENT_SCOPE");
      await invoke("delete_project", { projectId }, "INSUFFICIENT_SCOPE");
      await invoke("use_workspace", { path: cwd });
      const match = await invoke("find_project");
      assert.equal(match.status, "matched");
      assert.equal(match.project.id, projectId);
      assert.equal((await invoke("analyze_project")).analysis.applications[0].framework, "vite");
      assert.equal((await invoke("get_build_logs", { deploymentId: deployment.id })).logs.at(-1).message, "Missing build entry");
      approve = false;
      await invoke("deploy", { projectId }, "NOT_CONFIRMED");
      assert.equal(db.listDeployments(projectId).length, 1);
      approve = true;
      const { deploymentId, status } = (await invoke("deploy", { projectId })).result;
      assert.equal(status, "queued");
      await invoke("cancel_deployment", { projectId, deploymentId });
      assert.equal((await invoke("wait_for_deployment", { deploymentId })).deployment.status, "cancelled");
      await checkCodexServices(t, config, db, projectId, invoke, expectTools,
        next => { grant = next; }, decision => { approve = decision; });
    });
  });
}
