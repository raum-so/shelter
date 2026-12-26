import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { CommandTimeoutError, runCommand, type CommandOptions } from "../lib/command.js";
import { conflict, HttpError } from "../lib/errors.js";
import { ensureProjectNetwork } from "./project-network.js";
import {
  llamaImage,
  modelDigest,
  modelMemoryMiB,
  modelSpec,
  nodeImage,
  type ModelSpec,
} from "./inference-catalog.js";

const assets = new URL("../../assets/inference/", import.meta.url);
const script = (name: string) => readFileSync(new URL(name, assets), "utf8");
const idPart = (id: string) => {
  if (!/^(?:mdl|mjb|mbd)_[a-f0-9]{32}$/.test(id)) throw new Error("Invalid model identity");
  return id.slice(4);
};
const network = (id: string) => "shelter-ai-net-" + idPart(id);
const router = (id: string) => "shelter-ai-router-" + idPart(id);
const runtime = (job: string) => "shelter-ai-run-" + idPart(job);
export const relayName = (id: string) => "shelter-ai-app-" + idPart(id);
const volume = (spec: ModelSpec) => "shelter-ai-data-" + modelDigest(spec);
const labels = (name: string) => ["--label", "shelter.inference=" + name];
const sandbox = [
  "--read-only",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges:true",
  "--log-driver",
  "none",
  "--pids-limit",
  "128",
  "--tmpfs",
  "/tmp:rw,noexec,nosuid,size=64m",
];
const stats = z.object({
  active: z.string().nullable(),
  busy: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  latencies: z.array(z.number().nonnegative()).max(64),
});
const example = z.object({
  result: z.union([z.enum(["Billing", "Delivery"]), z.number().int().positive().max(4096)]),
  latency: z.number().nonnegative(),
});
export class ModelRuntime {
  constructor(
    private readonly config: AppConfig,
    private readonly command = runCommand,
    private readonly builder?: { name: string; ready: () => Promise<NodeJS.ProcessEnv> },
  ) {}
  private async docker(args: string[], options: CommandOptions = {}) {
    return this.command("docker", args, { maxOutputChars: 4096, timeoutMs: 12_000, ...options });
  }
  private async owned(kind: "network" | "volume" | "container", name: string) {
    const format =
      kind === "container"
        ? '{{index .Config.Labels "shelter.inference"}}'
        : '{{index .Labels "shelter.inference"}}';
    const result = await this.docker([kind, "inspect", "--format", format, name], { allowFailure: true });
    if (result.exitCode !== 0) {
      if (/no such (?:object|network|volume|container)|(?:network|volume) \S+ not found/i.test(result.stderr))
        return false;
      throw conflict("Docker is not responding.", "MODEL_DOCKER_UNAVAILABLE");
    }
    if (result.stdout.trim() !== name)
      throw conflict("Resource ownership could not be verified.", "MODEL_OWNERSHIP");
    return true;
  }
  private async remove(kind: "network" | "volume" | "container", name: string) {
    if (await this.owned(kind, name))
      await this.docker([kind, "rm", ...(kind === "container" ? ["-f"] : []), name]);
  }
  async storedWeights() {
    // A replacement VPS can have the SQLite catalog without the Docker
    // volumes. Inventory only our own labels. Never infer absence on error.
    const limit = 64 * 1024;
    const listed = await this.docker(
      [
        "volume",
        "ls",
        "--filter",
        "label=shelter.inference",
        "--format",
        '{{.Name}}\t{{.Label "shelter.inference"}}',
      ],
      { maxOutputChars: limit, timeoutMs: 5000 },
    );
    if (listed.exitCode !== 0 || listed.stdout.length >= limit || listed.stderr.trim()) return null;
    const present = new Set<string>();
    for (const line of listed.stdout.split("\n").filter(Boolean)) {
      const match = /^([a-zA-Z0-9_.-]+)\t(shelter-ai-data-([a-f0-9]{64}))$/.exec(line);
      if (!match) return null;
      // A backup or a test volume can carry a copied label under a different name.
      if (match[1] === match[2]) present.add(match[3]!);
    }
    return present;
  }
  async removeWeights(spec: ModelSpec) {
    await this.remove("volume", volume(spec));
  }
  async removeRuntime(job: string) {
    await this.remove("container", runtime(job));
  }
  async removeRelay(binding: string) {
    await this.remove("container", relayName(binding));
  }
  async removeRouter(id: string) {
    await this.remove("container", router(id));
  }
  async removeNetwork(id: string) {
    await this.remove("network", network(id));
  }
  async removeHelper(job: string) {
    await this.remove("container", "shelter-ai-fetch-" + idPart(job));
  }

  async weights(
    spec: ModelSpec,
    job: string,
    mode: "download" | "verify",
    signal: AbortSignal,
    onProgress?: (bytes: number) => void,
  ) {
    modelSpec.parse(spec);
    const name = "shelter-ai-fetch-" + idPart(job);
    const storage = volume(spec);
    if (!(await this.owned("volume", storage))) {
      if (mode === "verify") throw conflict("Weights are missing.", "MODEL_CHECKSUM");
      await this.docker(["volume", "create", ...labels(storage), storage]);
      if (!(await this.owned("volume", storage))) throw new Error();
    }
    const readonly = mode === "verify";
    const result = await this.docker(
      [
        "run",
        "--rm",
        "--name",
        name,
        ...labels(name),
        "--network",
        readonly ? "none" : "bridge",
        ...sandbox,
        "--memory",
        "256m",
        "--cpus",
        "1",
        "--mount",
        "type=volume,source=" + storage + ",target=/weights,volume-nocopy" + (readonly ? ",readonly" : ""),
        "-e",
        "SPEC",
        "-e",
        "MODE",
        "-e",
        "RESERVE",
        nodeImage,
        "node",
        "-e",
        script("weights.cjs"),
      ],
      {
        signal,
        timeoutMs: 1_200_000,
        allowFailure: true,
        onStdout: (line) => {
          if (/^\d{1,10}$/.test(line)) onProgress?.(Number(line));
        },
        env: {
          ...process.env,
          SPEC: JSON.stringify(spec),
          MODE: mode,
          RESERVE: String(this.config.BUILD_MIN_FREE_GB * 1024 ** 3),
        },
      },
    );
    if (result.exitCode !== 0) {
      // Only a definitive integrity failure may invalidate a cached volume.
      // An interrupted Docker invocation is not evidence of corruption.
      const code =
        result.exitCode === 44
          ? "MODEL_DISK_LOW"
          : result.exitCode === 43
            ? "MODEL_CHECKSUM"
            : result.exitCode === 42 && !readonly
              ? "MODEL_DOWNLOAD"
              : "MODEL_DOCKER_UNAVAILABLE";
      throw conflict("Could not verify the model files.", code);
    }
  }
  private async ensureNetwork(id: string) {
    const net = network(id);
    if (!(await this.owned("network", net))) {
      await this.docker(["network", "create", "--internal", "--driver", "bridge", ...labels(net), net]);
      if (!(await this.owned("network", net))) throw new Error();
    }
    const info = await this.docker(["network", "inspect", "--format", "{{.Internal}}", net]);
    if (info.stdout.trim() !== "true") throw conflict("Private network unavailable.", "MODEL_NETWORK");
    return net;
  }

  async prepare(spec: ModelSpec, signal: AbortSignal, progress: () => void) {
    modelSpec.parse(spec);
    if (spec.task === "generate") {
      const present = await this.docker(["image", "inspect", "--format", "{{.Id}}", llamaImage], {
        allowFailure: true,
        signal,
      });
      if (present.exitCode !== 0)
        await this.docker(["pull", llamaImage], { timeoutMs: 600_000, signal, onStdout: progress });
      return llamaImage;
    }
    const dir = fileURLToPath(new URL("laya/", assets));
    if (!this.builder && this.config.NODE_ENV !== "test")
      throw conflict("A managed builder is required.", "MODEL_IMAGE");
    // Only the bundled context is buildable. Production uses Shelter’s
    // validated, resource-limited builder, including during app deployments.
    const build = this.builder ? ["buildx", "build", "--builder", this.builder.name, "--load"] : ["build"];
    const env = await this.builder?.ready();
    // Quiet builds hide every progress event during dependency installation.
    // The local iidfile keeps the immutable result separate from untrusted logs.
    const temp = await mkdtemp(join(tmpdir(), "shelter-runtime-"));
    const iid = join(temp, "image");
    try {
      const built = await this.docker(
        [...build, "--progress", "plain", "--iidfile", iid, "--file", dir + "Dockerfile.managed", dir],
        {
          timeoutMs: 1_200_000,
          signal,
          ...(env ? { env } : {}),
          allowFailure: true,
          onStdout: () => progress(),
          onStderr: () => progress(),
        },
      );
      const image = built.exitCode === 0 ? await readFile(iid, "utf8").catch(() => "") : "";
      if (!/^sha256:[a-f0-9]{64}$/.test(image.trim()))
        throw conflict("Could not prepare Laya.", "MODEL_IMAGE");
      return image.trim();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  async start(spec: ModelSpec, id: string, job: string, secret: string, signal: AbortSignal, image: string) {
    modelSpec.parse(spec);
    const classify = spec.task === "classify";
    if (classify ? !/^sha256:[a-f0-9]{64}$/.test(image) : image !== llamaImage)
      throw conflict("Invalid runtime identity.", "MODEL_IMAGE");
    if (!(await this.owned("volume", volume(spec)))) throw conflict("Weights are missing.", "MODEL_CHECKSUM");
    const name = runtime(job);
    const net = await this.ensureNetwork(id);
    const memory = modelMemoryMiB(spec) + "m";
    const auth = classify ? "LAYA_TOKEN" : "LLAMA_API_KEY";
    await this.docker(
      [
        "run",
        "-d",
        "--name",
        name,
        ...labels(name),
        "--network",
        net,
        ...sandbox,
        "--restart",
        "unless-stopped",
        "--memory",
        memory,
        "--memory-swap",
        memory,
        "--cpus",
        "2",
        "--user",
        "10001:10001",
        "--mount",
        "type=volume,source=" +
          volume(spec) +
          ",target=" +
          (classify ? "/app/model" : "/weights") +
          ",readonly,volume-nocopy",
        "-e",
        auth,
        image,
        ...(classify
          ? []
          : [
              "--model",
              "/weights/weights.gguf",
              "--offline",
              "--host",
              "0.0.0.0",
              "--port",
              "8080",
              "--ctx-size",
              "2048",
              "--threads",
              "2",
              "--parallel",
              "1",
              "--cache-ram",
              "0",
              "--no-cache-prompt",
              "--no-mmproj",
              "--no-slots",
              "--no-ui",
              "--no-jinja",
              "--log-disable",
            ]),
      ],
      { timeoutMs: 600_000, signal, env: { ...process.env, [auth]: secret } },
    );
    await this.gateway(id, spec.task, secret);
  }
  async gateway(
    id: string,
    task: string,
    secret: string,
    binding?: { id: string; projectId: string; token: string },
  ) {
    const name = binding ? relayName(binding.id) : router(id);
    const net = await this.ensureNetwork(id);
    let started = false;
    if (!(await this.owned("container", name))) {
      const args = [
        "run",
        "-d",
        "--name",
        name,
        ...labels(name),
        "--network",
        net,
        ...sandbox,
        "--restart",
        "unless-stopped",
        "--memory",
        "128m",
        "--cpus",
        "0.5",
        "--user",
        "10001:10001",
        "-e",
        "KEY",
        "-e",
        "UPSTREAM_KEY",
        "-e",
        "TASK",
        "-e",
        "ROUTER",
        nodeImage,
        "node",
        "-e",
        script("gateway.cjs"),
      ];
      await this.docker(args, {
        env: {
          ...process.env,
          KEY: binding?.token ?? routerSecret(secret),
          UPSTREAM_KEY: binding ? routerSecret(secret) : secret,
          TASK: task,
          ROUTER: binding ? router(id) : "",
        },
      });
      started = true;
    } else {
      const state = await this.docker(["container", "inspect", "--format", "{{.State.Running}}", name]);
      if (state.stdout !== "true") {
        await this.docker(["start", name]);
        started = true;
      }
    }
    // Docker can report Running before either HTTP listener accepts requests.
    // Wait on loopback before exposing a new relay to a project network.
    if (started) await this.waitForGateway(name);
    if (binding) {
      const app = await ensureProjectNetwork(
        binding.projectId,
        this.command,
        this.config.PROJECT_NETWORK_POOL,
      );
      const networks = await this.docker([
        "container",
        "inspect",
        "--format",
        "{{json .NetworkSettings.Networks}}",
        name,
      ]);
      if (!Object.hasOwn(JSON.parse(networks.stdout), app))
        await this.docker(["network", "connect", app, name]);
    }
  }
  private async waitForGateway(name: string) {
    const deadline = AbortSignal.timeout(18_000);
    while (!deadline.aborted) {
      try {
        stats.parse(await this.control(name, "stats", deadline));
        return;
      } catch (error) {
        if (deadline.aborted) break;
        if (
          !(error instanceof CommandTimeoutError) &&
          !(error instanceof HttpError && error.code === "MODEL_METRICS_UNAVAILABLE")
        )
          throw error;
        await wait(400);
      }
    }
    throw conflict("Model status is unavailable.", "MODEL_METRICS_UNAVAILABLE");
  }
  private async control(name: string, path: string, signal?: AbortSignal, warm = false) {
    if (!(await this.owned("container", name)))
      throw conflict("Private gateway is unavailable.", "MODEL_GATEWAY_UNAVAILABLE");
    const result = await this.docker(
      [
        "exec",
        "-e",
        "CONTROL=" + path,
        ...(warm ? ["-e", "WARM=1"] : []),
        name,
        "node",
        "-e",
        script("control.cjs"),
      ],
      {
        timeoutMs: path === "stats" ? 8_000 : warm ? 49_000 : 37_000,
        ...(signal ? { signal } : {}),
        allowFailure: true,
      },
    );
    if (result.exitCode === 29) throw conflict("Model is busy.", "MODEL_BUSY");
    if (result.exitCode !== 0 && path === "stats") {
      // Only restart a missing or explicitly stopped owned gateway. A slow
      // or overloaded process must not be replaced on a telemetry error.
      const current = await this.docker(["container", "inspect", "--format", "{{.State.Running}}", name], {
        allowFailure: true,
      });
      if (current.exitCode === 0 && current.stdout === "false")
        throw conflict("Private gateway is unavailable.", "MODEL_GATEWAY_UNAVAILABLE");
      throw conflict("Model status is unavailable.", "MODEL_METRICS_UNAVAILABLE");
    }
    if (result.exitCode !== 0) throw conflict("Prediction unavailable.", "MODEL_PREDICTION");
    return JSON.parse(result.stdout) as unknown;
  }
  async probe(id: string, job: string, signal: AbortSignal, second = false, warm = false) {
    const limit = Date.now() + (warm ? 120_000 : 0);
    for (;;) {
      try {
        return example.parse(
          await this.control(router(id), (second ? "second/" : "probe/") + runtime(job), signal, warm),
        );
      } catch (error) {
        if (
          signal.aborted ||
          Date.now() >= limit ||
          (error instanceof HttpError &&
            ["MODEL_OWNERSHIP", "MODEL_BUSY", "MODEL_GATEWAY_UNAVAILABLE"].includes(error.code))
        )
          throw error;
        const state = await this.docker([
          "container",
          "inspect",
          "--format",
          "{{.State.Running}}",
          runtime(job),
        ]);
        if (state.stdout !== "true") throw conflict("Model did not start.", "MODEL_START");
        await wait(1000, undefined, { signal });
      }
    }
  }
  async switch(id: string, job: string) {
    const expected = runtime(job);
    z.object({ active: z.literal(expected) }).parse(await this.control(router(id), "switch/" + expected));
  }
  async predict(id: string, job: string, task: string, input: object) {
    const name = router(id);
    if (!(await this.owned("container", name)))
      throw conflict("Private gateway is unavailable.", "MODEL_GATEWAY_UNAVAILABLE");
    // A cold Docker exec can take seconds. Verify the selected target and
    // submit the transient stdin payload in one process. Keep the loopback
    // check for routers started before the request header was supported.
    const request = `const content=require("node:fs").readFileSync(0);
    (async()=>{
      const signal=AbortSignal.timeout(32000), target=process.env.EXPECTED;
      const status=await fetch("http://127.0.0.1:8809/stats",{signal,redirect:"error"});
      if(!status.ok || (await status.json()).active!==target)process.exit(21);
      const response=await fetch("http://127.0.0.1:8700/"+process.env.TASK,{
        method:"POST",body:content,signal,redirect:"error",
        headers:{"Content-Type":"application/json","Authorization":"Bearer "+process.env.KEY,"X-Shelter-Expected":target}
      });
      if(!response.ok)process.exit(response.status===429?29:response.status===409?21:3);
      process.stdout.write(JSON.stringify(await response.json()));
    })().catch(()=>process.exit(4));`;
    const result = await this.docker(
      ["exec", "-i", "-e", "EXPECTED=" + runtime(job), name, "node", "-e", request],
      {
        stdin: JSON.stringify(input),
        allowFailure: true,
        timeoutMs: 35_000,
        maxOutputChars: 32768,
      },
    );
    if (result.exitCode === 21) throw conflict("Check the active model.", "MODEL_CHANGED");
    if (result.exitCode === 29) throw conflict("Try again shortly.", "MODEL_BUSY");
    if (result.exitCode !== 0) throw conflict("Prediction unavailable.", "MODEL_PREDICTION");
    const output = JSON.parse(result.stdout) as unknown;
    return task === "classify"
      ? z.object({ label: z.string().max(32) }).parse(output)
      : z.object({ text: z.string().max(4096) }).parse(output);
  }
  async sample(id: string, job: string, bindings: string[]) {
    const name = runtime(job);
    if (!(await this.owned("container", name))) throw new Error();
    const state = await this.docker(["container", "inspect", "--format", "{{.State.Running}}", name]);
    if (state.stdout !== "true") throw new Error();
    const routerStats = stats.parse(await this.control(router(id), "stats"));
    const relays = await Promise.all(
      bindings.map(async (b) => stats.parse(await this.control(relayName(b), "stats"))),
    );
    const peak = await this.docker(["exec", name, "cat", "/sys/fs/cgroup/memory.peak"], {
      allowFailure: true,
    });
    const samples = routerStats.latencies.sort((a, b) => a - b);
    const percentile = (q: number) => samples[Math.ceil(samples.length * q) - 1] ?? null;
    return {
      selected: routerStats.active === name,
      peakMemory: peak.exitCode === 0 && /^\d+$/.test(peak.stdout) ? Number(peak.stdout) : null,
      p50: percentile(0.5),
      p95: percentile(0.95),
      busy: Math.max(
        routerStats.busy,
        relays.reduce((sum, r) => sum + r.busy, 0),
      ),
      completed: routerStats.completed,
      failed: routerStats.failed,
    };
  }
}
function routerSecret(secret: string) {
  return createHash("sha256")
    .update("router:" + secret)
    .digest("hex");
}
