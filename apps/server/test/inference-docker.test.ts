import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { newId } from "../src/lib/security.js";
import { runCommand } from "../src/lib/command.js";
import { createGitProject } from "../src/routes/projects.js";
import { modelDigest, nodeImage } from "../src/services/inference-catalog.js";
import { startPlayground, playground } from "../src/services/inference-playground.js";
import { ModelRuntime } from "../src/services/inference-runtime.js";
import { ModelStore } from "../src/services/inference-store.js";
import { ModelWorker } from "../src/services/inference-worker.js";
import { projectNetworkName } from "../src/services/project-network.js";
import { capacity } from "./fixtures/inference.js";

const docker = (args: string[]) => runCommand("docker", args, { timeoutMs: 120_000 });
const client = `
const body=process.env.TASK==="classify"?{text:"I need a copy of my invoice",labels:["Billing","Delivery"]}:
  {text:"The capital of France is",maxTokens:12};
const send=async(url,key,input)=>{
  try{
    const reply=await fetch(url+"/"+process.env.TASK,{
      method:"POST",headers:{authorization:"Bearer "+key,"content-type":"application/json"},
      body:JSON.stringify(input),signal:AbortSignal.timeout(34000)});
    if(!reply.ok)return reply.status;
    const result=await reply.json();
    return result.label==="Billing" || result.text?.trim()?200:502;
  }catch{return 0;}
};
(async()=>{
  const url=process.env.SHELTER_AI_URL,key=process.env.SHELTER_AI_TOKEN;
  if (process.env.CHECK_QUOTA==="1") {
    const results=[];
    for (let n=0;n<20;n++) results.push(await send(url,key,{...body,extra:true}));
    results.push(await send(url,key,body));
    return process.stdout.write(JSON.stringify(results));
  }
  const results=[await send(url,"",body),await send(url,process.env.OTHER_KEY,body),
    await send(process.env.OTHER_URL,process.env.OTHER_KEY,body),await send(url,key,{...body,extra:true})];
  for(let n=0;n<19;n++)results.push(await send(url,key,body));
  process.stdout.write(JSON.stringify(results));
})().catch(()=>process.exit(1));`;

// Real images, public weights and requests. Server capacity and completed app
// deployments are fixtures. Never use an existing volume, network or project.
for (const repository of ["Qwen/Qwen3-0.6B-GGUF", "Infin8-AI/laya"]) {
  it.runIf(process.env.SHELTER_TEST_MODELS_DOCKER === "1")(
    "isolates and verifies " + repository,
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "sh-model-"));
      const config = loadConfig({
        NODE_ENV: "test",
        DATA_DIR: directory,
        APP_SECRET: randomBytes(32).toString("hex"),
      });
      const db = new Database(config);
      capacity(db);
      const heartbeat = setInterval(() => {
        db.setSetting("worker.heartbeat", new Date().toISOString());
        db.sqlite.prepare("UPDATE server_metric_samples SET sampled_at=?").run(Date.now());
      }, 3000);
      const scope = newId("test").slice(5);
      const volume = "shelter-ai-test-" + scope,
        keeper = "sh-ai-fixture-" + scope;
      const fixtureLabel = "shelter.model-fixture=" + scope;
      const removeKeeper = async () => {
        const owner = await runCommand(
          "docker",
          ["container", "inspect", "--format", '{{index .Config.Labels "shelter.model-fixture"}}', keeper],
          { allowFailure: true, timeoutMs: 10_000 },
        );
        if (owner.exitCode && /no such (container|object)/i.test(owner.stderr)) return;
        if (owner.exitCode || owner.stdout.trim() !== scope) throw new Error("Unverified test helper");
        await docker(["rm", "-f", keeper]);
      };
      // A named tmpfs avoids writing test checkpoints to the operator's disk.
      // Charge its pages to the helper's test cgroup while downloading.
      const isolated: typeof runCommand = async (command, args, options) => {
        const mapped = args.map((value) =>
          value === "256m" ? "1280m" : value.replace(/shelter-ai-data-[a-f0-9]{64}/g, volume),
        );
        // Discarding an invalid checkpoint also needs to release this test's
        // private tmpfs keeper. Production checkpoints have no keeper.
        const remove = mapped[0] === "volume" && mapped[1] === "rm" && mapped[2] === volume;
        if (remove) await removeKeeper();
        if (mapped[0] === "volume" && mapped[1] === "ls") {
          const inventory = await runCommand(command, [...mapped, "--filter", "name=" + volume], options);
          // Translate the fixture alias back to the name used by the runtime.
          const [name, label] = inventory.stdout.trim().split("\t");
          return { ...inventory, stdout: name === volume && label ? label + "\t" + label : inventory.stdout };
        }
        const result = await runCommand(command, mapped, options);
        if (remove && result.exitCode === 0) created = false;
        return result;
      };
      const builder = process.env.SHELTER_TEST_MODEL_BUILDER;
      if (builder && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(builder)) throw new Error("Invalid test builder name");
      const runtime = new ModelRuntime(
        config,
        isolated,
        builder ? { name: builder, ready: async () => process.env } : undefined,
      );
      const worker = new ModelWorker(config, db, runtime);
      const api = new ModelStore(config, db);
      const server = await startPlayground(config, db, runtime);
      const projects: string[] = [];
      const models: string[] = [];
      const jobs: string[] = [];
      const apps: string[] = [];
      let created = false;
      let failed = false;
      try {
        const review = await api.inspect("admin", { repository });
        expect(review.capacity.fits).toBe(true);
        const spec = api.review("admin", review.reviewId!);
        await docker([
          "volume",
          "create",
          "--label",
          "shelter.inference=shelter-ai-data-" + modelDigest(spec),
          "--label",
          fixtureLabel,
          "--driver",
          "local",
          "--opt",
          "type=tmpfs",
          "--opt",
          "device=tmpfs",
          "--opt",
          "o=size=8g",
          volume,
        ]);
        const volumeOwner = await docker([
          "volume",
          "inspect",
          "--format",
          '{{index .Labels "shelter.model-fixture"}}',
          volume,
        ]);
        expect(volumeOwner.stdout).toBe(scope);
        created = true;
        await docker([
          "run",
          "-d",
          "--rm",
          "--network",
          "none",
          "--name",
          keeper,
          "--label",
          fixtureLabel,
          "--mount",
          "source=" + volume + ",target=/weights,readonly",
          nodeImage,
          "sleep",
          "3600",
        ]);
        const job = api.enqueue({ kind: "model-create", reviewId: review.reviewId! }, "admin", null);
        const id = job.modelId;
        models.push(id);
        jobs.push(job.id);
        const start = Date.now();
        await worker.processNext(true);
        await new Promise<void>((resolve, reject) => {
          const timer = setInterval(() => {
            const row = api.job(job.id);
            if (row.phase === "downloaded") {
              clearInterval(timer);
              resolve();
            } else if (row.error_code || Date.now() - start > 1_800_000) {
              clearInterval(timer);
              reject(new Error(row.error_code ?? "Model preparation timed out"));
            }
          }, 250);
        });
        const prepared = Date.now() - start;
        await worker.processNext(true);
        expect(api.job(job.id).error_code).toBeNull();
        const model = api.get(id);
        expect(model.state).toBe("ready");
        const first = Date.now() - start;
        const task = review.model.task;
        const cold = await runtime.sample(id, job.id, []);
        expect(cold).toMatchObject({
          selected: true,
          busy: 0,
          failed: 0,
          completed: 0,
          p50: null,
          p95: null,
        });
        const input =
          task === "classify"
            ? { text: "Where is my package?", labels: ["Billing", "Delivery"] }
            : { text: "The capital of France is", maxTokens: 12 };
        const response = await playground(config, { modelId: id, revision: model.revision, input });
        expect(
          "label" in response.output
            ? response.output.label === "Delivery"
            : response.output.text.trim().length > 0,
        ).toBe(true);
        const bindings = [];
        for (const name of ["first", "second"]) {
          const { project, deployment } = createGitProject(config, db, {
            name,
            repositoryUrl: "https://github.com/example/" + name + ".git",
          });
          projects.push(project.id);
          db.updateDeployment(deployment.id, { runtime_kind: "node", status: "ready" });
          db.updateProject(project.id, { active_deployment_id: deployment.id });
          const action = api.enqueue(
            { kind: "model-bind", modelId: id, projectId: project.id },
            "admin",
            null,
          );
          apps.push(api.bindings(id).find((b) => b.project_id === project.id)!.id);
          await worker.processNext();
          const candidate = api.job(action.id).deployment_id!;
          db.updateDeployment(candidate, { runtime_kind: "node" });
          const env = worker.environment(db.getDeployment(candidate))!;
          expect(!!env).toBe(true);
          bindings.push(env);
          db.updateDeployment(candidate, { status: "ready" });
          db.updateProject(project.id, { active_deployment_id: candidate });
          await worker.reconcileApps();
        }
        const [own, other] = bindings;
        expect(own!.SHELTER_AI_TOKEN !== other!.SHELTER_AI_TOKEN).toBe(true);
        // Keep the quota burst separate from the timed predictions. On a
        // small CPU the 19 valid predictions can span multiple rate windows.
        const responses = async (checkQuota: boolean) => {
          const responseCodes = await runCommand(
            "docker",
            [
              "run",
              "--rm",
              "--network",
              projectNetworkName(projects[checkQuota ? 1 : 0]!),
              "-e",
              "CHECK_QUOTA",
              "-e",
              "TASK",
              "-e",
              "SHELTER_AI_URL",
              "-e",
              "SHELTER_AI_TOKEN",
              "-e",
              "OTHER_KEY",
              "-e",
              "OTHER_URL",
              nodeImage,
              "node",
              "-e",
              client,
            ],
            {
              env: {
                ...process.env,
                ...(checkQuota ? other : own),
                TASK: task,
                CHECK_QUOTA: checkQuota ? "1" : "0",
                OTHER_KEY: checkQuota ? "" : other!.SHELTER_AI_TOKEN,
                OTHER_URL: checkQuota ? "" : other!.SHELTER_AI_URL,
              },
              timeoutMs: 420_000,
            },
          );
          return JSON.parse(responseCodes.stdout) as number[];
        };
        expect(await responses(true)).toEqual([...Array(20).fill(422), 429]);
        expect(await responses(false)).toEqual([401, 401, 0, 422, ...Array(19).fill(200)]);
        const metrics = await runtime.sample(id, job.id, apps);
        expect(metrics.selected).toBe(true);
        expect(metrics.busy).toBeGreaterThan(0);
        expect(metrics.completed).toBe(20);
        console.info("Model smoke", process.arch, repository, {
          prepared,
          first,
          activation: first - prepared,
          latency: response.latency,
          ...metrics,
        });
        // A replacement worker recovers both a stopped router and a missing
        // router on the same weights. Only interrupt this test's own container.
        const gateway = "shelter-ai-router-" + id.slice(4);
        const owner = await docker([
          "container",
          "inspect",
          "--format",
          '{{index .Config.Labels "shelter.inference"}}',
          gateway,
        ]);
        expect(owner.stdout).toBe(gateway);
        for (const failure of ["stopped", "missing"]) {
          if (failure === "stopped") await docker(["stop", "-t", "2", gateway]);
          else await runtime.removeRouter(id);
          const replacement = new ModelWorker(config, db, runtime);
          await replacement.recover();
          expect(api.get(id).checked_at).toBeNull();
          await replacement.processNext();
          expect(api.get(id).state, failure).toBe("ready");
          expect(api.get(id).checked_at, failure).toBeTruthy();
          expect((await runtime.sample(id, job.id, apps)).selected, failure).toBe(true);
        }
        const repaired = await playground(config, { modelId: id, revision: api.get(id).revision, input });
        expect(
          "label" in repaired.output
            ? repaired.output.label === "Delivery"
            : repaired.output.text.trim().length > 0,
        ).toBe(true);
        for (const projectId of projects) {
          const remove = api.enqueue({ kind: "model-unbind", modelId: id, projectId }, "admin", null);
          await worker.processNext();
          const candidate = api.job(remove.id).deployment_id!;
          db.updateDeployment(candidate, { runtime_kind: "node", status: "ready" });
          db.updateProject(projectId, { active_deployment_id: candidate });
          await worker.reconcileApps();
        }
        const stopped = api.enqueue({ kind: "model-stop", modelId: id }, "admin", null);
        await worker.processNext();
        expect(api.job(stopped.id).phase).toBe("completed");
        const restart = api.enqueue({ kind: "model-start", modelId: id }, "admin", null);
        jobs.push(restart.id);
        await worker.processNext();
        expect(api.get(id).state).toBe("ready");
        api.enqueue({ kind: "model-stop", modelId: id }, "admin", null);
        await worker.processNext();
        await docker([
          "run",
          "--rm",
          "--network",
          "none",
          "--mount",
          "source=" + volume + ",target=/weights",
          nodeImage,
          "node",
          "-e",
          "require('node:fs').writeFileSync('/weights/unexpected','corrupt')",
        ]);
        const broken = api.enqueue({ kind: "model-start", modelId: id }, "admin", null);
        jobs.push(broken.id);
        await worker.processNext();
        expect(api.job(broken.id).error_code).toBe("MODEL_CHECKSUM");
        expect(db.sqlite.prepare("SELECT count(*) FROM inference_weights").pluck().get()).toBe(0);
        expect(api.get(id).active_job_id).toBeNull();
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        // A Docker timeout must neither hide the original failure nor prevent
        // removal of the local test database and the other owned fixtures.
        const failures: string[] = [];
        async function cleanup(name: string, operation: () => Promise<unknown>) {
          try {
            await operation();
          } catch {
            failures.push(name);
          }
        }
        await cleanup("worker", () => worker.drain());
        clearInterval(heartbeat);
        server.close();
        for (const binding of apps) await cleanup("relay", () => runtime.removeRelay(binding));
        for (const job of jobs) {
          await cleanup("download", () => runtime.removeHelper(job));
          await cleanup("runtime", () => runtime.removeRuntime(job));
        }
        for (const id of models) {
          await cleanup("gateway", () => runtime.removeRouter(id));
          await cleanup("model network", () => runtime.removeNetwork(id));
        }
        for (const projectId of projects) {
          await cleanup("project network", async () => {
            const name = projectNetworkName(projectId);
            const network = await docker([
              "network",
              "ls",
              "--filter",
              "label=shelter.project=" + projectId,
              "--format",
              "{{.Name}}",
            ]);
            if (network.stdout.split("\n").includes(name)) await docker(["network", "rm", name]);
          });
        }
        if (created) {
          await cleanup("test helper", removeKeeper);
          await cleanup("test weights", async () => {
            const owner = await docker([
              "volume",
              "inspect",
              "--format",
              '{{index .Labels "shelter.model-fixture"}}',
              volume,
            ]);
            if (owner.stdout.trim() !== scope) throw new Error("Unverified test volume");
            await docker(["volume", "rm", volume]);
          });
        }
        db.close();
        rmSync(directory, { recursive: true, force: true });
        if (failures.length) {
          const detail = `Test cleanup incomplete (${scope}): ${failures.join(", ")}`;
          if (!failed) throw new Error(detail);
          console.warn(detail);
        }
      }
    },
    2_400_000,
  );
}
