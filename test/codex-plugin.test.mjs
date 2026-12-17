import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createGitProject } from "../apps/server/dist/routes/projects.js";
import { testPanel } from "./helpers/agent-panel.mjs";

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
    const chat = async () => (await call("thread/start", { ephemeral: true, cwd })).thread.id;
    let threadId = await chat();
    const discover = async () => {
      const { data } = await call("mcpServerStatus/list", { threadId });
      const entry = data.find(row => row.name.includes("shelter"));
      assert.ok(entry?.tools.shelter_whoami);
      return entry;
    };
    let server = await discover();
    assert.ok(server.tools.shelter_connect);
    assert.ok(!server.tools.shelter_deploy);
    const invoke = async (name, args = {}, code) => {
      const reply = await call("mcpServer/tool/call", { threadId, server: server.name, tool: "shelter_" + name, arguments: args });
      assert.equal(JSON.stringify(reply).includes("shelter_pat_v1_"), false);
      const result = reply.structuredContent ?? JSON.parse(reply.content[0].text);
      assert.equal(result.code, code, name);
      return result;
    };
    await invoke("connect");
    await pause(350);
    server = await discover();
    if (!server.tools.shelter_deploy) {
      threadId = await chat();
      server = await discover();
    }
    assert.ok(server.tools.shelter_deploy && !server.tools.shelter_delete_project);
    await verify(invoke);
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
    const answer = async ({ message, requestedSchema }) => {
      if (requestedSchema.properties.origin) return { action: "accept", content: { origin: serverUrl } };
      if (message.includes("/settings/api?agent=pair")) {
        await pair(message, { projectIds: [projectId], permissions: ["agent:deploy","agent:cancel"] });
      }
      return approve ? { action: "accept", content: { approve: true } } : { action: "decline" };
    };
    await useCodex(temp, cwd, source, answer, async invoke => {
      assert.deepEqual((await invoke("whoami")).projectIds, [projectId]);
      await invoke("use_workspace", { path: cwd });
      assert.equal((await invoke("find_project")).project.id, projectId);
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
    });
  });
}
