import { SupabaseConnections } from "../src/services/supabase-connections.js";
import { createSupabaseSecrets, supabaseNames, supabaseTemplate, type SupabaseSecrets } from "../src/services/supabase-template.js";
import nodemailer from "nodemailer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { decryptString, encryptString, newId } from "../src/lib/security.js";
import { CloudflareService } from "../src/services/cloudflare.js";
import { SupabaseWorker } from "../src/services/supabase-worker.js";
import { SUPABASE_VOLUMES, SupabaseRuntime, SupabaseServiceError, type SupabaseCommand } from "../src/services/supabase-runtime.js";
import { CommandTimeoutError } from "../src/lib/command.js";
import { SupabaseStore } from "../src/services/supabase-store.js";
import { reconcileRouting } from "../src/services/routing.js";
import {
  decryptSupabaseBackup,
  encryptSupabaseBackup,
} from "../src/services/supabase-backup.js";

const directories: string[] = [];
const applications: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of applications.splice(0)) await app.close();
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "shelter-supabase-test-"),
  );
  directories.push(directory);
  const config = loadConfig({
    NODE_ENV: "test",
    DATA_DIR: directory,
    WEB_DIST: path.join(directory, "missing"),
    APP_SECRET: "s".repeat(64),
    ADMIN_PASSWORD: "correct horse battery staple",
    LOG_LEVEL: "silent",
  });
  const db = new Database(config);
  const app = await createApp(config, db);
  applications.push(app);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: {
      email: config.ADMIN_EMAIL,
      password: "correct horse battery staple",
    },
  });
  const headers = {
    cookie: `shelter_session=${login.cookies.find((c) => c.name === "shelter_session")!.value}`,
    "x-csrf-token": login.json().csrfToken as string,
  };
  db.setSetting("cloudflare.tunnel_id", "test-tunnel");
  vi.spyOn(CloudflareService.prototype, "checkHostname").mockImplementation(
    async (hostname) => ({
      hostname,
      availability: true,
      reason: "AVAILABLE",
      zone: null,
    }),
  );
  vi.spyOn(nodemailer, "createTransport").mockReturnValue({
    verify: vi.fn().mockResolvedValue(true),
    close: vi.fn(),
  } as unknown as ReturnType<typeof nodemailer.createTransport>);
  const input = {
    name: "Database",
    apiHostname: "api.example.com",
    studioHostname: "studio.example.com",
    siteUrl: "https://app.example.com",
    smtp: {
      host: "smtp.example.com",
      port: 465,
      user: "mailuser",
      sender: "My app",
      adminEmail: "admin@example.com",
      password: "smtp-sensitive-fixture",
    },
  };
  return { app, db, config, headers, input };
}

describe("managed Supabase API", () => {
  it("defaults to verified global SMTP while keeping disabled instances independent", async () => {
    const { app, db, config, headers, input } = await fixture();
    const { smtp: _smtp, ...base } = input;
    const before = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: base,
    });
    expect(before.statusCode).toBe(202);
    expect(before.json().instance.settings.smtpSource).toBe("global");
    expect(before.json().instance.settings.smtp).toBeUndefined();
    const saved = await app.inject({
      method: "PUT",
      url: "/api/settings/smtp",
      headers,
      payload: {
        expectedRevision: null,
        host: input.smtp.host,
        port: 465,
        user: input.smtp.user,
        password: input.smtp.password,
        fromEmail: input.smtp.adminEmail,
        fromName: input.smtp.sender,
      },
    });
    const revision = saved.json().revision;
    const next = {
      ...base,
      apiHostname: "api2.example.com",
      studioHostname: "studio2.example.com",
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/supabase",
          headers,
          payload: next,
        })
      ).json().code,
    ).toBe("SMTP_NOT_VERIFIED");
    await app.inject({
      method: "POST",
      url: "/api/settings/smtp/verify",
      headers,
      payload: { revision },
    });
    const created = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: next,
    });
    expect(created.statusCode).toBe(202);
    expect(created.body).not.toContain(input.smtp.password);
    const row = new SupabaseStore(db).get(created.json().instance.id);
    expect(JSON.parse(row.settings_json)).toMatchObject({
      smtpSource: "global",
      smtpAppliedRevision: revision,
      smtp: { host: input.smtp.host },
    });
    expect(
      JSON.parse(decryptString(row.encrypted_secrets, config.APP_SECRET))
        .smtpPassword,
    ).toBe(input.smtp.password);
    const disabled = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: {
        ...base,
        apiHostname: "api3.example.com",
        studioHostname: "studio3.example.com",
        smtpSource: "disabled",
      },
    });
    expect(disabled.statusCode).toBe(202);
    expect(disabled.json().instance.settings.smtp).toBeUndefined();
  });

  it("rechecks hostname ownership after asynchronous provider validation", async () => {
    const { app, db, headers, input } = await fixture();
    vi.spyOn(CloudflareService.prototype, "checkHostname").mockImplementation(
      async (hostname) => {
        if (hostname === input.studioHostname)
          db.setSetting("cloudflare.panel_domain", input.apiHostname);
        return {
          hostname,
          availability: true,
          reason: "AVAILABLE",
          zone: null,
        };
      },
    );
    const response = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: input,
    });
    expect(response.statusCode).toBe(409);
    expect(new SupabaseStore(db).list()).toEqual([]);
  });

  it("links only public credentials while preserving application variables and their safety limits", async () => {
    const { app, db, config, headers, input } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: input,
    });
    const id = created.json().instance.id as string;
    const store = new SupabaseStore(db);
    store.finish(store.claim()!);
    store.update(id, { status: "running" });
    const projectResponse = await app.inject({
      method: "POST",
      url: "/api/projects/git",
      headers,
      payload: {
        name: "Connected app",
        repositoryUrl: "https://github.com/example/app.git",
      },
    });
    expect(projectResponse.statusCode).toBe(201);
    const projectId = projectResponse.json().project.id as string;
    db.updateDeployment(projectResponse.json().deployment.id, {
      status: "cancelled",
    });
    const envUrl = `/api/projects/${projectId}/environment`;
    expect(
      (
        await app.inject({
          method: "PUT",
          url: envUrl,
          headers,
          payload: {
            variables: [{ key: "EXISTING", value: "keep this value" }],
          },
        })
      ).statusCode,
    ).toBe(200);
    const url = `/api/supabase/${id}/connections`;
    const reserved = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { projectId, urlVariable: "PORT", keyVariable: "PUBLIC_KEY" },
    });
    expect(reserved.statusCode).toBe(400);
    const connected = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { projectId },
    });
    expect(connected.statusCode).toBe(200);
    const values = Object.fromEntries(
      db
        .listEnvironment(projectId)
        .map((row) => [
          row.key,
          decryptString(row.encrypted_value, config.APP_SECRET),
        ]),
    );
    const secrets = JSON.parse(
      decryptString(store.get(id).encrypted_secrets, config.APP_SECRET),
    );
    expect(values).toEqual({
      EXISTING: "keep this value",
      SUPABASE_URL: `https://${input.apiHostname}`,
      SUPABASE_ANON_KEY: secrets.anonKey,
    });
    expect(JSON.stringify(values)).not.toContain(secrets.serviceKey);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers,
          payload: { projectId },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers,
          payload: { projectId, replace: true },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: envUrl,
          headers,
          payload: {
            variables: [0, 1, 2, 3].map((i) => ({
              key: `E${i}`,
              value: "x".repeat(65500),
            })),
          },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers,
          payload: { projectId },
        })
      ).statusCode,
    ).toBe(400);
    expect(db.listEnvironment(projectId)).toHaveLength(4);
  });

  it("reuses only the exact pinned Supabase image and reconciles failed content leases", async () => {
    const {config} = await fixture();
    const ref = "registry.example.invalid/db:v1@sha256:" + "a".repeat(64);
    const cached = {stdout:"sha256:"+"b".repeat(64),stderr:"",exitCode:0};
    const missing = {stdout:"",stderr:"not found",exitCode:1};
    const lease = {...missing,stderr:"unable to lease content: lease does not exist: not found"};
    const run = vi.fn().mockResolvedValueOnce(cached).mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(lease).mockResolvedValueOnce(cached).mockResolvedValueOnce(missing)
      .mockResolvedValueOnce({...missing,stderr:"registry error"});
    const runtime = new SupabaseRuntime(config, run);
    await expect(runtime.ensureImage("db:latest")).rejects.toThrow("Unpinned");
    await runtime.ensureImage(ref);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1]).toEqual(["image","inspect","--format","{{.Id}}",ref]);
    await runtime.ensureImage(ref);
    expect(run.mock.calls[2]?.[1]).toEqual(["pull",ref]);
    expect(run).toHaveBeenCalledTimes(4);
    await expect(runtime.ensureImage(ref)).rejects.toThrow("SUPABASE_IMAGE_UNAVAILABLE");
    expect(run).toHaveBeenCalledTimes(6);
  });
  it("checks shell-less PostgREST readiness using its native executable and rejects failed probes", async () => {
    const { app, db, config, headers, input } = await fixture();
    const response = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: input,
    });
    const instance = new SupabaseStore(db).get(response.json().instance.id);
    let ready = true;
    const runtime = new SupabaseRuntime(config, async (_command, args) => {
      if (args[0] === "exec") {
        if (args.slice(2).join(" ") !== "postgrest --ready")
          throw new Error("No shell in this image");
        return { stdout: "", stderr: "", exitCode: ready ? 0 : 1 };
      }
      return {
        stdout: JSON.stringify([
          {
            Id: "postgrest-container",
            Config: {
              Labels: {
                "shelter.managed": "true",
                "shelter.supabase": instance.id,
                "shelter.purpose": "supabase-rest",
              },
            },
            State: {
              Running: true,
              Status: "running",
              Health: { Status: "unhealthy" },
            },
          },
        ]),
        stderr: "",
        exitCode: 0,
      };
    });
    expect(
      (await runtime.inspect(instance, "rest"))?.State.Health?.Status,
    ).toBe("healthy");
    ready = false;
    expect(
      (await runtime.inspect(instance, "rest"))?.State.Health?.Status,
    ).toBe("unhealthy");
  });

  it("uses the reserved network pool when Docker defaults are exhausted and skips occupied subnets", async () => {
    const { app, db, config, headers, input } = await fixture();
    const response = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: input,
    });
    const instance = new SupabaseStore(db).get(response.json().instance.id);
    const networks = new Map<
      string,
      { Labels: Record<string, string>; subnet: string }
    >();
    let collision = true;
    const runtime = new SupabaseRuntime(
      { ...config, SUPABASE_NETWORK_POOL: "10.252.0.0/16" },
      async (_command, args, options) => {
        if (args[0] === "volume")
          throw new Error("Reached volume provisioning");
        const name = args.at(-1)!;
        if (args[1] === "inspect") {
          return networks.has(name)
            ? {
                stdout: JSON.stringify([networks.get(name)]),
                stderr: "",
                exitCode: 0,
              }
            : { stdout: "", stderr: "network not found", exitCode: 1 };
        }
        const subnetIndex = args.indexOf("--subnet");
        if (subnetIndex === -1) {
          if (!options?.allowFailure)
            throw new Error(
              "all predefined address pools have been fully subnetted",
            );
          return {
            stdout: "",
            stderr: "all predefined address pools have been fully subnetted",
            exitCode: 1,
          };
        }
        if (collision) {
          collision = false;
          return {
            stdout: "",
            stderr: "Pool overlaps with other one on this address space",
            exitCode: 1,
          };
        }
        const labels = Object.fromEntries(
          args.flatMap((arg, index) =>
            arg === "--label" ? [args[index + 1]!.split("=")] : [],
          ),
        );
        networks.set(name, { Labels: labels, subnet: args[subnetIndex + 1]! });
        return { stdout: name, stderr: "", exitCode: 0 };
      },
    );
    await expect(
      runtime.start(instance, createSupabaseSecrets()),
    ).rejects.toThrow("Reached volume provisioning");
    expect(networks.size).toBe(2);
    for (const network of networks.values()) {
      expect(network.subnet).toMatch(/^10\.252\.\d+\.0\/24$/);
      expect(network.Labels["shelter.supabase"]).toBe(instance.id);
    }
    expect(
      new Set([...networks.values()].map((network) => network.subnet)).size,
    ).toBe(2);
    for (const invalid of [
      "10.252.1.0/16",
      "192.168.0.0/16",
      "10.256.0.0/16",
      "10.252.0.0/8",
    ]) {
      expect(() =>
        loadConfig({ ...process.env, SUPABASE_NETWORK_POOL: invalid }),
      ).toThrow();
    }
  });

  it("keeps failed installations unrouted, retains their identity, and hides subprocess secrets", async () => {
    const { app, db, config, headers, input } = await fixture();
    const response = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: input,
    });
    const store = new SupabaseStore(db);
    const instance = store.get(response.json().instance.id);
    const worker = new SupabaseWorker(config, db, async () => {
      throw new Error("postgres://private-fixture-credential@db");
    });
    expect(await worker.processNext()).toBe(true);
    expect(store.get(instance.id)).toMatchObject({
      status: "error",
      generation: instance.generation,
      encrypted_secrets: instance.encrypted_secrets,
    });
    expect(store.jobs(instance.id)[0]?.status).toBe("failed");
    const visible = await app.inject({ url: "/api/supabase", headers });
    expect(visible.body).not.toContain("private-fixture-credential");
    expect(fs.readFileSync(config.traefikConfigPath, "utf8")).not.toContain(
      instance.api_hostname,
    );
    const called: string[] = [];
    const runtime = new SupabaseRuntime(config, async (_command, args) => {
      called.push(args[0]!);
      return {
        stdout: JSON.stringify([
          { Config: { Labels: { "shelter.supabase": "other-instance" } } },
        ]),
        stderr: "",
        exitCode: 0,
      };
    });
    await expect(runtime.stop(instance, true)).rejects.toThrow("ownership");
    expect(called).toEqual(["container"]);
  });

  it("queues a durable isolated instance, encrypts credentials, and excludes secrets from status and discovery", async () => {
    const { app, db, config, headers, input } = await fixture();
    const created = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: input,
    });
    expect(created.statusCode).toBe(202);
    const id = created.json().instance.id as string;
    const store = new SupabaseStore(db);
    const row = store.get(id);
    expect(store.jobs(id)).toMatchObject([
      { action: "start", status: "queued" },
    ]);
    expect(row.encrypted_secrets).not.toContain(input.smtp.password);
    expect(row.settings_json).not.toContain(input.smtp.password);
    const secrets = JSON.parse(
      decryptString(row.encrypted_secrets, config.APP_SECRET),
    );
    expect(secrets.studioPassword).toHaveLength(48);
    const status = await app.inject({ url: "/api/supabase", headers });
    expect(status.statusCode).toBe(200);
    for (const secret of [
      secrets.studioPassword,
      secrets.databasePassword,
      secrets.serviceKey,
      input.smtp.password,
    ])
      expect(status.body + created.body).not.toContain(secret);
    expect(status.headers["cache-control"]).toBe("no-store");
    expect(
      (await app.inject({ url: "/api/openapi.json" })).json().paths,
    ).toHaveProperty("/api/supabase/{id}/credentials");
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: { ...input, name: "Another" },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(store.list()).toHaveLength(1);
  });
  it("requires authentication, mutation CSRF, and password reauthentication for credential disclosure", async () => {
    const { app, db, headers, input } = await fixture();
    expect((await app.inject({ url: "/api/supabase" })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/supabase",
          headers: { cookie: headers.cookie },
          payload: input,
        })
      ).statusCode,
    ).toBe(403);
    const created = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: input,
    });
    const endpoint = `/api/supabase/${created.json().instance.id}/credentials`;
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers,
          payload: { currentPassword: "wrong" },
        })
      ).statusCode,
    ).toBe(400);
    const token = await app.inject({
      method: "POST",
      url: "/api/settings/api-tokens",
      headers,
      payload: {
        name: "read automation",
        access: "read",
        currentPassword: "correct horse battery staple",
      },
    });
    const bearer = { authorization: `Bearer ${token.json().secret}` };
    expect(
      (await app.inject({ url: "/api/supabase", headers: bearer })).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/supabase",
          headers: bearer,
          payload: input,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers: bearer,
          payload: { currentPassword: "correct horse battery staple" },
        })
      ).json().code,
    ).toBe("SESSION_REQUIRED");
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers,
          payload: { currentPassword: "correct horse battery staple" },
        })
      ).statusCode,
    ).toBe(409);
    const store = new SupabaseStore(db);
    const pending = store.claim()!;
    store.finish(pending);
    const result = await app.inject({
      method: "POST",
      url: endpoint,
      headers,
      payload: { currentPassword: "correct horse battery staple" },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json().studioPassword).toHaveLength(48);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(Boolean(result.json().publishableKey?.startsWith("sb_publishable_"))).toBe(true);
    expect(result.body.includes("sb_secret_")).toBe(false);
    expect(created.body.includes("sb_publishable_")).toBe(false);
  });
  it("rejects unsafe configuration, serializes operations, and requires owned completed backups and named confirmation", async () => {
    const { app, db, headers, input } = await fixture();
    for (const change of [
      { studioHostname: input.apiHostname },
      { siteUrl: "http://app.example.com" },
      { siteUrl: "https://user:secret@app.example.com" },
      { smtp: { ...input.smtp, password: "first\nINJECT=value" } },
    ]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/supabase",
            headers,
            payload: { ...input, ...change },
          })
        ).statusCode,
      ).toBe(400);
    }
    const created = await app.inject({
      method: "POST",
      url: "/api/supabase",
      headers,
      payload: input,
    });
    const id = created.json().instance.id as string;
    const endpoint = `/api/supabase/${id}/actions`;
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers,
          payload: { action: "stop" },
        })
      ).statusCode,
    ).toBe(409);
    const store = new SupabaseStore(db);
    const job = store.claim()!;
    store.finish(job);
    store.update(id, { status: "running" });
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers,
          payload: { action: "archive" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers,
          payload: {
            action: "restore",
            confirmation: input.name,
            backupId: "sbb_" + "a".repeat(32),
          },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers,
          payload: { action: "backup" },
        })
      ).statusCode,
    ).toBe(202);
    const generation = store.get(id).generation;
    const backupJob = store.claim()!;
    expect(backupJob.resume_running).toBe(1);
    store.recover();
    expect(store.claim()!.id).toBe(backupJob.id);
    expect(store.get(id).generation).toBe(generation);
  });
});

it("authenticates complete backups and their instance identity before exposing plaintext for restore", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "shelter-backup-auth-"),
  );
  directories.push(directory);
  const source = path.join(directory, "source"),
    encrypted = path.join(directory, "encrypted"),
    restored = path.join(directory, "restored");
  fs.writeFileSync(source, "Database pages and private storage objects");
  await encryptSupabaseBackup(
    source,
    encrypted,
    "backup-secret",
    "instance:version:backup",
  );
  await decryptSupabaseBackup(
    encrypted,
    restored,
    "backup-secret",
    "instance:version:backup",
  );
  expect(fs.readFileSync(restored, "utf8")).toBe(
    "Database pages and private storage objects",
  );
  fs.unlinkSync(restored);
  await expect(
    decryptSupabaseBackup(
      encrypted,
      restored,
      "backup-secret",
      "other-instance:version:backup",
    ),
  ).rejects.toThrow("authentication");
  expect(fs.existsSync(restored)).toBe(false);
  const bytes = fs.readFileSync(encrypted);
  bytes[25] = bytes[25]! ^ 1;
  fs.writeFileSync(encrypted, bytes);
  await expect(
    decryptSupabaseBackup(
      encrypted,
      restored,
      "backup-secret",
      "instance:version:backup",
    ),
  ).rejects.toThrow("authentication");
  expect(fs.existsSync(restored)).toBe(false);
});

async function connectionProject(
  context: Awaited<ReturnType<typeof fixture>>,
  name = "App",
  website?: string,
) {
  const { app, db, headers } = context;
  const response = await app.inject({
    method: "POST",
    url: "/api/projects/git",
    headers,
    payload: { name, repositoryUrl: "https://github.com/example/app.git" },
  });
  expect(response.statusCode).toBe(201);
  const id = response.json().project.id as string;
  db.updateDeployment(response.json().deployment.id, { status: "cancelled" });
  if (website)
    db.createDomain({
      id: newId("dom"),
      project_id: id,
      hostname: website,
      zone_id: null,
      dns_record_id: null,
      status: "active",
      error: null,
      created_at: new Date().toISOString(),
    });
  return id;
}
async function connectionInstance(
  context: Awaited<ReturnType<typeof fixture>>,
) {
  const { app, db, headers, input } = context;
  const response = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: input,
  });
  expect(response.statusCode).toBe(202);
  const store = new SupabaseStore(db),
    id = response.json().instance.id as string;
  store.finish(store.claim()!);
  store.update(id, { status: "running" });
  return id;
}
describe("Supabase startup and observation gaps", () => {
  afterEach(() => vi.useRealTimers());
  const state = (health: string) => ({
    Id:"fixture", Config:{Labels:{},Image:"fixture"}, NetworkSettings:{Networks:{},Ports:{}},
    State:{Running:true,Status:"running",Health:{Status:health}},
  });
  it("waits for a positive health check after a slow start and a timed out measurement",async()=>{
    const ctx = await fixture();
    const id = await connectionInstance(ctx);
    const instance = new SupabaseStore(ctx.db).get(id);
    vi.useFakeTimers();
    const runtime=new SupabaseRuntime(ctx.config);
    const inspect=vi.spyOn(runtime,"inspect").mockResolvedValueOnce(state("unhealthy"))
      .mockRejectedValueOnce(new CommandTimeoutError("docker",10000)).mockResolvedValueOnce(state("healthy"));
    const wait=runtime.healthy(instance,"storage");
    await vi.advanceTimersByTimeAsync(1999);
    expect(inspect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await wait;
    expect(inspect).toHaveBeenCalledTimes(3);
  });
  it("bounds startup even if a service never recovers",async()=>{
    const ctx=await fixture();
    const id=await connectionInstance(ctx);
    vi.useFakeTimers();
    const runtime=new SupabaseRuntime(ctx.config);
    vi.spyOn(runtime,"inspect").mockResolvedValue(state("unhealthy"));
    const result=expect(runtime.healthy(new SupabaseStore(ctx.db).get(id),"storage"))
      .rejects.toMatchObject({code:"SUPABASE_START_TIMEOUT"});
    await vi.advanceTimersByTimeAsync(180000);
    await result;
  });
  it("keeps a route for one inconclusive observation and closes it for repeated gaps", async()=>{
    const ctx=await fixture();
    const id=await connectionInstance(ctx);
    const store=new SupabaseStore(ctx.db);
    const worker=new SupabaseWorker(ctx.config,ctx.db) as unknown as {reconcile():Promise<void>};
    const unavailable=new SupabaseServiceError("SUPABASE_STATUS_UNAVAILABLE");
    const inspect=vi.spyOn(SupabaseRuntime.prototype,"inspect").mockRejectedValueOnce(unavailable)
      .mockResolvedValue(state("healthy"));
    vi.spyOn(SupabaseRuntime.prototype,"connectRouter").mockResolvedValue();
    vi.useFakeTimers();
    await worker.reconcile();
    expect(store.get(id).status).toBe("running");
    await vi.advanceTimersByTimeAsync(15500);
    await worker.reconcile();
    inspect.mockRejectedValue(unavailable);
    await vi.advanceTimersByTimeAsync(15500);
    await worker.reconcile();
    expect(store.get(id).status).toBe("running");
    await vi.advanceTimersByTimeAsync(15500);
    await worker.reconcile();
    expect(store.get(id)).toMatchObject({status:"error",error:"SUPABASE_STATUS_UNAVAILABLE"});
  });
  it.each(["healthy", "different generation", "missing volume", "stopped", "unhealthy", "missing domain", "busy", "delayed"] as const)(
    "only restores a suspended route after a fresh check, even after worker restart (%s)", async (outcome) => {
      const { config, db, ...rest } = await fixture();
      const id = await connectionInstance({ config, db, ...rest });
      const store = new SupabaseStore(db);
      const instance = store.get(id);
      store.saveDomain(instance.api_hostname, "zone", "api");
      store.saveDomain(instance.studio_hostname, "zone", "studio");
      reconcileRouting(config, db);
      const routes = () => fs.readFileSync(config.traefikConfigPath, "utf8");
      const unavailable = new SupabaseServiceError("SUPABASE_STATUS_UNAVAILABLE");
      const inspect = vi.spyOn(SupabaseRuntime.prototype, "inspect")
        .mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable)
        .mockResolvedValue({
          ...state(outcome === "unhealthy" ? "unhealthy" : "healthy"),
          Config: { Image: "fixture", Labels: {
            "shelter.generation": outcome === "different generation" ? "other" : instance.generation,
          } },
        });
      const storage = vi.spyOn(SupabaseRuntime.prototype, "checkDataVolumes").mockResolvedValue(new Set(["db"]));
      if (outcome === "missing volume") storage.mockRejectedValue(new SupabaseServiceError("SUPABASE_DATA_MISSING"));
      vi.spyOn(SupabaseRuntime.prototype, "connectRouter").mockResolvedValue();
      const command: SupabaseCommand = async () => { throw new Error("Unexpected Docker change"); };
      const worker = new SupabaseWorker(config, db, command);
      vi.useFakeTimers();
      await worker.processNext();
      expect(routes()).toContain(instance.api_hostname);
      await vi.advanceTimersByTimeAsync(16_000);
      await worker.processNext();
      expect(routes()).not.toContain(instance.api_hostname);
      expect(store.get(id).status).toBe("error");
      expect(() => store.enqueue(id, "backup")).toThrow();
      expect(() => store.enqueue(id, "start")).toThrow();
      if (outcome === "stopped") store.update(id, { status: "stopped" });
      if (outcome === "missing domain") db.sqlite.prepare("UPDATE supabase_domains SET record_id=NULL WHERE instance_id=?").run(id);
      if (outcome === "busy") storage.mockImplementationOnce(async () => {
        store.enqueue(id, "stop");
        return new Set();
      });
      if (outcome === "delayed") inspect.mockRejectedValueOnce(unavailable);
      const restarted = new SupabaseWorker(config, db, command);
      await vi.advanceTimersByTimeAsync(31_000);
      await restarted.processNext();
      expect(routes().includes(instance.api_hostname)).toBe(outcome === "healthy");
      expect(routes().includes(instance.studio_hostname)).toBe(outcome === "healthy");
      expect(store.get(id).status).toBe(outcome === "healthy" ? "running" : outcome === "stopped" ? "stopped" : "error");
      if (outcome === "missing volume") expect(store.get(id).error).toBe("SUPABASE_DATA_MISSING");
      if (outcome === "stopped") expect(inspect).toHaveBeenCalledTimes(2);
      if (outcome === "delayed") {
        expect(store.recheck(store.get(id))?.delay_ms).toBe(30_000);
        await vi.advanceTimersByTimeAsync(16_000);
        await restarted.processNext();
        expect(inspect).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(16_000);
        await restarted.processNext();
        expect(routes()).toContain(instance.api_hostname);
      }
      if (outcome !== "busy") expect(store.recheck(store.get(id))).toBeUndefined();
    },
  );
  it.each(["valid", "gateway detached", "router stopped", "foreign network", "wrong purpose", "router detached"])(
    "verifies the existing gateway and router without changing their network (%s)", async scenario => {
      const ctx = await fixture();
      const id = await connectionInstance(ctx);
      const instance = new SupabaseStore(ctx.db).get(id);
      const reads: string[] = [];
      const runtime = new SupabaseRuntime(ctx.config, async (_command, args) => {
        reads.push(args.slice(0, 2).join(" "));
        const result = args[0] === "container" ? {
          Id: "router", Config: {Labels: {"shelter.control-plane": "traefik"}},
          State: {Running: scenario !== "router stopped", Status: "running"},
        } : {
          Labels: { "shelter.supabase": scenario === "foreign network" ? "another" : id,
            "shelter.purpose": scenario === "wrong purpose" ? "supabase-backend" : "supabase-frontend" },
          Containers: { router: scenario !== "router detached", gateway: scenario !== "gateway detached" },
        };
        return { stdout: JSON.stringify([result]), stderr: "", exitCode: 0 };
      });
      const result = runtime.connectRouter(instance, "gateway");
      if (scenario === "valid") await expect(result).resolves.toBeUndefined();
      else await expect(result).rejects.toThrow();
      expect(reads).toEqual(["container inspect", "network inspect"]);
    },
  );
  it("never revives a failed start with the same observation error", async () => {
    const ctx = await fixture();
    const id = await connectionInstance(ctx);
    const store = new SupabaseStore(ctx.db);
    store.update(id, {status:"error", error:"SUPABASE_STATUS_UNAVAILABLE"});
    const inspect = vi.spyOn(SupabaseRuntime.prototype, "inspect");
    const worker = new SupabaseWorker(ctx.config, ctx.db, async () => { throw new Error("offline"); });
    await worker.processNext();
    expect(inspect).not.toHaveBeenCalled();
    expect(store.get(id).status).toBe("error");
  });
  it("fails closed on a missing or unowned component without exposing the diagnostic",async()=>{
    const ctx=await fixture();
    const id=await connectionInstance(ctx);
    vi.spyOn(SupabaseRuntime.prototype,"inspect").mockRejectedValue(new Error("ownership mismatch"));
    const worker=new SupabaseWorker(ctx.config,ctx.db) as unknown as {reconcile():Promise<void>};
    await worker.reconcile();
    expect(new SupabaseStore(ctx.db).get(id)).toMatchObject({status:"error",error:"SERVICE_START_FAILED"});
  });
});

it("reserves an app at creation and installs framework-specific public variables only after Supabase is ready", async () => {
  const context = await fixture();
  const { app, db, config, headers, input } = context;
  const projectId = await connectionProject(
    context,
    "Vite app",
    "vite.example.com",
  );
  const root = db.getProject(projectId)!.root_directory;
  db.sqlite
    .prepare("UPDATE projects SET source_analysis_json=? WHERE id=?")
    .run(
      JSON.stringify({
        fingerprint: "fixture",
        recommendedApplicationId: "app",
        applications: [
          { id: "app", rootDirectory: root, framework: "vite", evidence: [] },
        ],
      }),
      projectId,
    );
  const { siteUrl: _siteUrl, ...base } = input;
  const created = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: { ...base, connection: { projectId } },
  });
  expect(created.statusCode).toBe(202);
  expect(created.json().instance.settings.siteUrl).toBe(
    "https://vite.example.com",
  );
  expect(db.listEnvironment(projectId)).toHaveLength(0);
  const service = new SupabaseConnections(config, db);
  expect(service.list()[0]).toMatchObject({
    projectId,
    status: "pending",
    urlVariable: "VITE_SUPABASE_URL",
    keyVariable: "VITE_SUPABASE_ANON_KEY",
  });
  const store = new SupabaseStore(db);
  store.finish(store.claim()!);
  store.update(created.json().instance.id, { status: "running" });
  new SupabaseConnections(config, db).reconcile();
  const values = Object.fromEntries(
    db
      .listEnvironment(projectId)
      .map((entry) => [
        entry.key,
        decryptString(entry.encrypted_value, config.APP_SECRET),
      ]),
  );
  expect(values.VITE_SUPABASE_URL).toBe("https://api.example.com");
  const secrets = JSON.parse(
    decryptString(
      store.get(created.json().instance.id).encrypted_secrets,
      config.APP_SECRET,
    ),
  );
  expect(values.VITE_SUPABASE_ANON_KEY).toBe(secrets.anonKey);
  expect(JSON.stringify(values)).not.toContain(secrets.serviceKey);
  expect(service.list()[0]?.status).toBe("redeploy_required");
  const catalog = await app.inject({
    url: "/api/supabase/connections",
    headers,
  });
  expect(
    catalog
      .json()
      .projects.find((project: { id: string }) => project.id === projectId),
  ).toMatchObject({
    website: "https://vite.example.com",
    urlVariable: "VITE_SUPABASE_URL",
  });
  expect(catalog.body).not.toContain(secrets.anonKey);
});
it("rolls back creation on app-variable conflicts and checks the additional environment scope", async () => {
  const context = await fixture();
  const { app, db, headers, input } = context;
  const projectId = await connectionProject(context);
  await app.inject({
    method: "PUT",
    url: `/api/projects/${projectId}/environment`,
    headers,
    payload: {
      variables: [
        { key: "SUPABASE_URL", value: "https://external.example.com" },
      ],
    },
  });
  const response = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: { ...input, connection: { projectId } },
  });
  expect(response.json().code).toBe("ENV_EXISTS");
  expect(new SupabaseStore(db).list()).toHaveLength(0);
  expect(
    db.sqlite.prepare("SELECT count(*) AS n FROM supabase_connections").get(),
  ).toEqual({ n: 0 });
  const token = await app.inject({
    method: "POST",
    url: "/api/settings/api-tokens",
    headers,
    payload: {
      name: "limited",
      access: "write",
      currentPassword: "correct horse battery staple",
    },
  });
  db.sqlite
    .prepare("UPDATE api_tokens SET scopes_json=? WHERE id=?")
    .run(
      JSON.stringify(["projects:write", "domains:write"]),
      token.json().apiToken.id,
    );
  const denied = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers: { authorization: `Bearer ${token.json().secret}` },
    payload: { ...input, connection: { projectId, replace: true } },
  });
  expect(denied.statusCode).toBe(403);
  expect(new SupabaseStore(db).list()).toHaveLength(0);
});
it("does not overwrite app edits made while provisioning a pending connection", async () => {
  const context = await fixture();
  const { app, db, config, headers, input } = context;
  const projectId = await connectionProject(context);
  const created = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: { ...input, connection: { projectId } },
  });
  expect(created.statusCode).toBe(202);
  await app.inject({
    method: "PUT",
    url: `/api/projects/${projectId}/environment`,
    headers,
    payload: {
      variables: [{ key: "SUPABASE_URL", value: "https://edited.example.com" }],
    },
  });
  const store = new SupabaseStore(db);
  store.finish(store.claim()!);
  store.update(created.json().instance.id, { status: "running" });
  const service = new SupabaseConnections(config, db);
  service.reconcile();
  expect(service.list()[0]).toMatchObject({
    status: "error",
    errorCode: "ENV_CHANGED",
  });
  expect(
    decryptString(
      db.listEnvironment(projectId)[0]!.encrypted_value,
      config.APP_SECRET,
    ),
  ).toBe("https://edited.example.com");
});
it("adds an exact app sign-in destination through the worker before applying its variables", async () => {
  const context = await fixture();
  const { app, db, config, headers } = context;
  const id = await connectionInstance(context);
  const projectId = await connectionProject(
    context,
    "Second app",
    "second.example.com",
  );
  const response = await app.inject({
    method: "POST",
    url: `/api/supabase/${id}/connections`,
    headers,
    payload: { projectId },
  });
  expect(response.statusCode).toBe(200);
  expect(response.json().connection.status).toBe("pending");
  expect(db.listEnvironment(projectId)).toHaveLength(0);
  const store = new SupabaseStore(db);
  expect(JSON.parse(store.get(id).settings_json).redirectUrls).toContain(
    "https://second.example.com",
  );
  vi.spyOn(SupabaseRuntime.prototype, "checkDataVolumes").mockResolvedValue(new Set());
  vi.spyOn(SupabaseRuntime.prototype, "removeAuth").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype, "start").mockResolvedValue(54321);
  await new SupabaseWorker(config, db).processNext();
  expect(new SupabaseConnections(config, db).list()[0]?.status).toBe(
    "redeploy_required",
  );
  expect(db.listEnvironment(projectId)).toHaveLength(2);
});
it("tracks redeploy and key changes, and preserves manually edited values when disconnecting", async () => {
  const context = await fixture();
  const { app, db, config, headers } = context;
  const id = await connectionInstance(context);
  const projectId = await connectionProject(context);
  const url = `/api/supabase/${id}/connections`;
  expect(
    (await app.inject({ method: "POST", url, headers, payload: { projectId } }))
      .statusCode,
  ).toBe(200);
  const service = new SupabaseConnections(config, db);
  expect(service.list()[0]?.status).toBe("redeploy_required");
  const deployment = await app.inject({
    method: "POST",
    url: `/api/projects/${projectId}/deploy`,
    headers,
    payload: {},
  });
  expect(deployment.statusCode).toBe(202);
  const deploymentId = deployment.json().deployment.id;
  db.updateDeployment(deploymentId, { status: "ready" });
  db.updateProject(projectId, { active_deployment_id: deploymentId });
  expect(service.list()[0]?.status).toBe("ready");
  service.recordCheck(projectId, deploymentId, false);
  expect(service.list()[0]?.verification?.ok).toBe(false);
  service.recordCheck(projectId, deploymentId, true);
  expect(service.list()[0]?.verification?.ok).toBe(true);
  expect(service.diagnostics(id, null).connections[0]?.nextStep).toBe("verified");
  db.sqlite.prepare("UPDATE supabase_connection_checks SET checked_at=? WHERE project_id=?")
    .run("2000-01-01T00:00:00.000Z", projectId);
  expect(service.list()[0]?.verification).toBeNull();
  expect(service.diagnostics(id, null).connections[0]?.nextStep).toBe("test");
  db.sqlite
    .prepare("UPDATE deployments SET trigger='rollback' WHERE id=?")
    .run(deploymentId);
  expect(service.list()[0]?.status).toBe("redeploy_required");
  expect(service.list()[0]?.verification).toBeNull();
  db.sqlite
    .prepare("UPDATE deployments SET trigger='manual' WHERE id=?")
    .run(deploymentId);
  const store = new SupabaseStore(db),
    old = JSON.parse(
      decryptString(store.get(id).encrypted_secrets, config.APP_SECRET),
    );
  const fresh = createSupabaseSecrets();
  old.anonKey = fresh.anonKey;
  old.serviceKey = fresh.serviceKey;
  old.jwtSecret = fresh.jwtSecret;
  store.update(id, {
    encrypted_secrets: encryptString(JSON.stringify(old), config.APP_SECRET),
  });
  expect(service.list()[0]).toMatchObject({
    status: "needs_update",
    errorCode: "KEYS_CHANGED",
  });
  expect(
    (await app.inject({ method: "POST", url, headers, payload: { projectId } }))
      .statusCode,
  ).toBe(200);
  expect(service.list()[0]?.status).toBe("redeploy_required");
  await app.inject({
    method: "PUT",
    url: `/api/projects/${projectId}/environment`,
    headers,
    payload: {
      variables: [
        { key: "SUPABASE_URL", value: "https://manual.example.com" },
        { key: "KEEP", value: "untouched" },
      ],
    },
  });
  const removed = await app.inject({
    method: "DELETE",
    url: `${url}/${projectId}`,
    headers,
  });
  expect(removed.statusCode).toBe(200);
  expect(removed.json().environmentRetained).toBe(true);
  expect(service.list()).toHaveLength(0);
  expect(db.listEnvironment(projectId)).toHaveLength(2);
});
it("removes only unchanged managed variables on disconnect", async () => {
  const context = await fixture();
  const { app, db, headers } = context;
  const id = await connectionInstance(context);
  const projectId = await connectionProject(context);
  await app.inject({
    method: "PUT",
    url: `/api/projects/${projectId}/environment`,
    headers,
    payload: { variables: [{ key: "KEEP", value: "untouched" }] },
  });
  await app.inject({
    method: "POST",
    url: `/api/supabase/${id}/connections`,
    headers,
    payload: { projectId },
  });
  const removed = await app.inject({
    method: "DELETE",
    url: `/api/supabase/${id}/connections/${projectId}`,
    headers,
  });
  expect(removed.json()).toEqual({
    environmentRetained: false,
    redeployRequired: true,
  });
  expect(db.listEnvironment(projectId).map((entry) => entry.key)).toEqual([
    "KEEP",
  ]);
});

it.each([
  ["next", [], "NEXT_PUBLIC_"],
  ["astro", [], "PUBLIC_"],
  ["react", ["Create React App build detected"], "REACT_APP_"],
] as const)(
  "suggests %s connection variables from the selected application's analysis",
  async (framework, evidence, prefix) => {
    const context = await fixture();
    const projectId = await connectionProject(context);
    const { db, app, headers } = context;
    db.sqlite
      .prepare("UPDATE projects SET source_analysis_json=? WHERE id=?")
      .run(
        JSON.stringify({
          fingerprint: "analysis",
          recommendedApplicationId: "app",
          applications: [
            {
              id: "app",
              rootDirectory: db.getProject(projectId)!.root_directory,
              framework,
              evidence,
            },
          ],
        }),
        projectId,
      );
    const response = await app.inject({
      url: "/api/supabase/connections",
      headers,
    });
    expect(response.statusCode).toBe(200);
    expect(
      response
        .json()
        .projects.find((project: { id: string }) => project.id === projectId),
    ).toMatchObject({
      urlVariable: `${prefix}SUPABASE_URL`,
      keyVariable: `${prefix}SUPABASE_ANON_KEY`,
    });
  },
);
it.each([false, true])(
  "uses only the selected app's publishable variables and retains older installations (legacy %s)",
  async (legacy) => {
    const context = await fixture();
    const { db, config, app, headers } = context;
    const id = await connectionInstance(context),
      projectId = await connectionProject(context);
    const links = new SupabaseConnections(config, db);
    const store = new SupabaseStore(db);
    const instance = store.get(id);
    const keys = JSON.parse(
      decryptString(instance.encrypted_secrets, config.APP_SECRET),
    ) as SupabaseSecrets;
    expect(
      /^sb_publishable_[\w-]{22}_[\w-]{8}$/.test(keys.publishableKey ?? ""),
    ).toBe(true);
    if (legacy) {
      delete keys.publishableKey;
      delete keys.gatewaySecretKey;
      store.update(id, {
        encrypted_secrets: encryptString(
          JSON.stringify(keys),
          config.APP_SECRET,
        ),
      });
    }
    const { services, gateway } = supabaseTemplate(store.get(id), keys);
    expect(gateway.includes("sb_publishable_")).toBe(!legacy);
    if (keys.gatewaySecretKey)
      expect(JSON.stringify(services).includes(keys.gatewaySecretKey)).toBe(
        false,
      );
    const mapping = {
      urlVariable: "NEXT_PUBLIC_SUPABASE_URL",
      keyVariable: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    };
    const updateSource = (environmentKeys: string[]) =>
      db.sqlite
        .prepare("UPDATE projects SET source_analysis_json=? WHERE id=?")
        .run(
          JSON.stringify({
            fingerprint: "selected-app",
            recommendedApplicationId: "marketing",
            applications: [
              {
                id: "marketing",
                rootDirectory: "other",
                framework: "vite",
                environmentKeys: [
                  "VITE_SUPABASE_URL",
                  "VITE_SUPABASE_ANON_KEY",
                ],
              },
              {
                id: "app",
                rootDirectory: db.getProject(projectId)!.root_directory,
                framework: "next",
                environmentKeys,
              },
            ],
          }),
          projectId,
        );
    updateSource([
      ...Object.values(mapping),
      "SUPABASE_SERVICE_ROLE_KEY",
      "SUPABASE_SECRET_KEY",
    ]);
    const preview = links.preview(id, { projectId, replace: false });
    expect(preview).toMatchObject({ ...mapping, unconfirmedVariables: [] });
    const result = await app.inject({
      method: "POST",
      url: `/api/supabase/${id}/connections`,
      headers,
      payload: { projectId, revision: preview.revision },
    });
    expect(result.statusCode).toBe(200);
    const env = db.listEnvironment(projectId);
    expect(env.map((row) => row.key).sort()).toEqual(
      Object.values(mapping).sort(),
    );
    const key = decryptString(
      env.find((x) => x.key === mapping.keyVariable)!.encrypted_value,
      config.APP_SECRET,
    );
    expect(key === (legacy ? keys.anonKey : keys.publishableKey)).toBe(true);
    expect(key === keys.serviceKey || key === keys.gatewaySecretKey).toBe(
      false,
    );
    expect(result.body.includes(key)).toBe(false);
    updateSource(["VITE_SUPABASE_URL", "VITE_SUPABASE_PUBLISHABLE_KEY"]);
    expect(links.defaults(db.getProject(projectId)!)).toEqual(mapping);
    expect(links.get(projectId)).toMatchObject(mapping);
  },
);

it("waits for an active application deployment without changing its variables or cancelling it", async () => {
  const context = await fixture();
  const { app, db, config, headers } = context;
  const id = await connectionInstance(context),
    projectId = await connectionProject(context);
  const deployment = await app.inject({
    method: "POST",
    url: `/api/projects/${projectId}/deploy`,
    headers,
    payload: {},
  });
  expect(deployment.statusCode).toBe(202);
  const response = await app.inject({
    method: "POST",
    url: `/api/supabase/${id}/connections`,
    headers,
    payload: { projectId },
  });
  expect(response.json().connection.status).toBe("pending");
  expect(db.listEnvironment(projectId)).toHaveLength(0);
  expect(db.getDeployment(deployment.json().deployment.id)?.status).toBe(
    "queued",
  );
  db.updateDeployment(deployment.json().deployment.id, { status: "cancelled" });
  new SupabaseConnections(config, db).reconcile();
  expect(db.listEnvironment(projectId)).toHaveLength(2);
});
it("requires explicit consent before moving an app to a different Supabase instance", async () => {
  const context = await fixture();
  const { app, db, headers, input, config } = context;
  const first = await connectionInstance(context),
    projectId = await connectionProject(context);
  const second = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: {
      ...input,
      apiHostname: "other-api.example.com",
      studioHostname: "other-studio.example.com",
    },
  });
  expect(second.statusCode).toBe(202);
  const store = new SupabaseStore(db);
  store.finish(store.claim()!);
  store.update(second.json().instance.id, { status: "running" });
  await app.inject({
    method: "POST",
    url: `/api/supabase/${first}/connections`,
    headers,
    payload: { projectId },
  });
  const endpoint = `/api/supabase/${second.json().instance.id}/connections`;
  expect(
    (
      await app.inject({
        method: "POST",
        url: endpoint,
        headers,
        payload: { projectId },
      })
    ).json().code,
  ).toBe("CONNECTION_EXISTS");
  expect(
    (
      await app.inject({
        method: "POST",
        url: endpoint,
        headers,
        payload: { projectId, replace: true },
      })
    ).statusCode,
  ).toBe(200);
  expect(new SupabaseConnections(config, db).list()[0]?.instanceId).toBe(
    second.json().instance.id,
  );
});

it("keeps an app's existing variable convention ahead of framework suggestions", async () => {
  const context = await fixture();
  const { app, db, headers } = context;
  const projectId = await connectionProject(context);
  db.sqlite
    .prepare("UPDATE projects SET source_analysis_json=? WHERE id=?")
    .run(
      JSON.stringify({
        fingerprint: "next",
        recommendedApplicationId: "app",
        applications: [
          {
            id: "app",
            rootDirectory: db.getProject(projectId)!.root_directory,
            framework: "next",
            evidence: [],
          },
        ],
      }),
      projectId,
    );
  await app.inject({
    method: "PUT",
    url: `/api/projects/${projectId}/environment`,
    headers,
    payload: {
      variables: [
        { key: "SUPABASE_URL", value: "https://existing.example.com" },
      ],
    },
  });
  const response = await app.inject({
    url: "/api/supabase/connections",
    headers,
  });
  expect(
    response
      .json()
      .projects.find((project: { id: string }) => project.id === projectId),
  ).toMatchObject({
    urlVariable: "SUPABASE_URL",
    keyVariable: "SUPABASE_ANON_KEY",
  });
});

async function studioFixture() {
  const context = await fixture();
  context.db.setSetting("cloudflare.panel_domain", "panel.example.com");
  const created = await context.app.inject({
    method: "POST",
    url: "/api/supabase",
    headers: context.headers,
    payload: context.input,
  });
  const store = new SupabaseStore(context.db);
  const instance = store.get(created.json().instance.id);
  store.update(instance.id, { status: "running" });
  const panelHeaders = { ...context.headers, host: "panel.example.com" };
  const studioHeaders = {
    host: instance.studio_hostname,
    "x-forwarded-proto": "https",
  };
  const issue = async () => {
    const launch = await context.app.inject({
      method: "POST",
      url: `/api/supabase/${instance.id}/studio-session`,
      headers: panelHeaders,
      payload: {},
    });
    expect(launch.statusCode).toBe(200);
    const startUrl = new URL(launch.json().url);
    const start = await context.app.inject({
      url: startUrl.pathname + startUrl.search,
      headers: studioHeaders,
      remoteAddress: context.config.TRUSTED_PROXY_IP,
    });
    expect(start.statusCode).toBe(303);
    const state = new URL(start.headers.location!).searchParams.get("state")!;
    const stateCookie = start.cookies.find(
      (cookie) => cookie.name === "__Host-shelter_studio_state",
    )!;
    const granted = await context.app.inject({
      method: "POST",
      url: `/api/supabase/${instance.id}/studio-session`,
      headers: panelHeaders,
      payload: { state },
    });
    expect(granted.statusCode).toBe(200);
    return {
      ticket: new URL(granted.json().url).hash.slice(1),
      cookie: `${stateCookie.name}=${stateCookie.value}`,
    };
  };
  return { ...context, store, instance, panelHeaders, studioHeaders, issue };
}

it("opens Studio with a browser-bound one-use grant, keeps passwords internal, and revokes access on Shelter logout", async () => {
  const { app, db, config, instance, panelHeaders, studioHeaders, issue } =
    await studioFixture();
  const endpoint = `/api/supabase/${instance.id}/studio-session`;
  expect(
    (
      await app.inject({
        method: "POST",
        url: endpoint,
        headers: { host: "panel.example.com" },
        payload: {},
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await app.inject({
        method: "POST",
        url: endpoint,
        headers: { ...panelHeaders, "x-csrf-token": "wrong" },
        payload: {},
      })
    ).statusCode,
  ).toBe(403);
  const grant = await issue();
  const exchange = (
    cookie = grant.cookie,
    origin = `https://${instance.studio_hostname}`,
  ) =>
    app.inject({
      method: "POST",
      url: "/_shelter/studio/exchange",
      remoteAddress: config.TRUSTED_PROXY_IP,
      headers: { ...studioHeaders, cookie, origin },
      payload: { ticket: grant.ticket },
    });
  expect((await exchange("__Host-shelter_studio_state=wrong")).statusCode).toBe(
    403,
  );
  expect(
    (await exchange(grant.cookie, "https://attacker.example")).statusCode,
  ).toBe(403);
  const attempts = await Promise.all([exchange(), exchange()]);
  expect(attempts.map((response) => response.statusCode).sort()).toEqual([
    200, 403,
  ]);
  const redeemed = attempts.find((response) => response.statusCode === 200)!;
  expect(redeemed.statusCode).toBe(200);
  expect(redeemed.headers["referrer-policy"]).toBe("no-referrer");
  expect((await exchange()).statusCode).toBe(403);
  const cookie = redeemed.cookies.find(
    (cookie) => cookie.name === "__Host-shelter_studio",
  )!;
  expect(cookie).toMatchObject({
    secure: true,
    httpOnly: true,
    sameSite: "Strict",
    path: "/",
  });
  expect(cookie.domain).toBeUndefined();
  const authorizeHeaders = {
    host: "api:7080",
    "x-forwarded-host": instance.studio_hostname,
    "x-forwarded-proto": "https",
    cookie: `${cookie.name}=${cookie.value}`,
  };
  const authorizeUrl = `/api/supabase/${instance.id}/studio-authorize`;
  const allowed = await app.inject({
    url: authorizeUrl,
    headers: authorizeHeaders,
    remoteAddress: config.TRUSTED_PROXY_IP,
  });
  expect(allowed.statusCode).toBe(204);
  const secrets = JSON.parse(
    decryptString(instance.encrypted_secrets, config.APP_SECRET),
  );
  expect(allowed.headers.authorization).toBe(
    `Basic ${Buffer.from(`supabase:${secrets.studioPassword}`).toString("base64")}`,
  );
  const manual = await app.inject({
    url: authorizeUrl,
    headers: {
      ...authorizeHeaders,
      cookie: "",
      authorization: allowed.headers.authorization!,
    },
    remoteAddress: config.TRUSTED_PROXY_IP,
  });
  expect(manual.statusCode).toBe(204);
  expect(manual.headers.authorization).toBe(allowed.headers.authorization);
  expect(redeemed.body + grant.ticket + cookie.value).not.toContain(
    secrets.studioPassword,
  );
  for (const headers of [
    { ...authorizeHeaders, host: "panel.example.com" },
    { ...authorizeHeaders, "x-forwarded-host": "wrong.example.com" },
  ]) {
    const denied = await app.inject({
      url: authorizeUrl,
      headers,
      remoteAddress: config.TRUSTED_PROXY_IP,
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.headers.authorization).toBeUndefined();
  }
  expect(
    (await app.inject({ url: authorizeUrl, headers: authorizeHeaders }))
      .statusCode,
  ).toBe(403);
  const logout = await app.inject({
    method: "POST",
    url: "/api/auth/logout",
    headers: panelHeaders,
  });
  expect(logout.statusCode).toBe(200);
  expect(
    (
      await app.inject({
        url: authorizeUrl,
        headers: authorizeHeaders,
        remoteAddress: config.TRUSTED_PROXY_IP,
      })
    ).statusCode,
  ).toBe(401);
  expect(
    db.sqlite.prepare("SELECT count(*) AS n FROM supabase_studio_access").get(),
  ).toEqual({ n: 0 });
});

it.each(["expired", "credentials rotated", "instance stopped"])(
  "rejects a Studio grant when %s without setting a browser session",
  async (reason) => {
    const { app, db, config, instance, store, studioHeaders, issue } =
      await studioFixture();
    const grant = await issue();
    if (reason === "expired")
      db.sqlite
        .prepare("UPDATE supabase_studio_access SET expires_at = ?")
        .run(new Date(0).toISOString());
    if (reason === "credentials rotated")
      store.update(instance.id, {
        encrypted_secrets: encryptString(
          JSON.stringify(createSupabaseSecrets()),
          config.APP_SECRET,
        ),
      });
    if (reason === "instance stopped")
      store.update(instance.id, { status: "stopped" });
    const response = await app.inject({
      method: "POST",
      url: "/_shelter/studio/exchange",
      remoteAddress: config.TRUSTED_PROXY_IP,
      headers: {
        ...studioHeaders,
        origin: `https://${instance.studio_hostname}`,
        cookie: grant.cookie,
      },
      payload: { ticket: grant.ticket },
    });
    expect(response.statusCode).toBe(403);
    expect(
      response.cookies.some(
        (cookie) => cookie.name === "__Host-shelter_studio",
      ),
    ).toBe(false);
  },
);

it("keeps function versions encrypted, reloads deployed code and refuses stale or unauthenticated edits", async () => {
  const { app, db, config, headers, input } = await fixture();
  const created = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: input,
  });
  const store = new SupabaseStore(db),
    id = created.json().instance.id as string;
  store.finish(store.claim()!);
  store.update(id, { status: "running" });
  const endpoint = `/api/supabase/${id}/functions`,
    source = "Deno.serve(()=>new Response('private-function-source'));";
  const files = new Map<string, string>();
  vi.spyOn(SupabaseRuntime.prototype, "functionFiles").mockImplementation(
    async () => new Map(files),
  );
  vi.spyOn(SupabaseRuntime.prototype, "validateFunction").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype, "start").mockResolvedValue(54321);
  vi.spyOn(SupabaseRuntime.prototype, "healthy").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype, "writeFunction").mockImplementation(
    async (_instance, name, source) => {
      files.set(name, source);
    },
  );
  const dns = vi
    .spyOn(CloudflareService.prototype, "ensurePreviewDnsRecord")
    .mockRejectedValue(new Error("Provider credentials expired"));
  expect((await app.inject({ url: endpoint })).statusCode).toBe(401);
  expect(
    (
      await app.inject({
        method: "POST",
        url: endpoint,
        headers: { ...headers, "x-csrf-token": "invalid" },
        payload: { name: "hello", source },
      })
    ).statusCode,
  ).toBe(403);
  for (const name of ["../escape", "main", "hello/other"])
    expect(
      (
        await app.inject({
          method: "POST",
          url: endpoint,
          headers,
          payload: { name, source },
        })
      ).statusCode,
    ).toBe(400);
  const queued = await app.inject({
    method: "POST",
    url: endpoint,
    headers,
    payload: { name: "hello", source, expectedHash: null },
  });
  expect(queued.statusCode).toBe(202);
  const pending = db.sqlite
    .prepare("SELECT encrypted_input FROM supabase_operations WHERE job_id=?")
    .get(queued.json().jobId) as { encrypted_input: string };
  expect(pending.encrypted_input).not.toContain("private-function-source");
  expect(decryptString(pending.encrypted_input, config.APP_SECRET)).toContain(
    "private-function-source",
  );
  expect(
    (
      await app.inject({
        method: "POST",
        url: endpoint,
        headers,
        payload: { name: "other", source },
      })
    ).statusCode,
  ).toBe(409);
  await new SupabaseWorker(config, db).processNext();
  expect(dns).not.toHaveBeenCalled();
  expect(store.get(id).status).toBe("running");
  const loaded = (
    await app.inject({ url: `${endpoint}/hello`, headers })
  ).json();
  expect(loaded.source).toBe(source);
  expect(loaded.versions).toHaveLength(1);
  expect((await app.inject({ url: endpoint, headers })).body).not.toContain(
    "private-function-source",
  );
  expect(
    (
      await app.inject({
        method: "POST",
        url: endpoint,
        headers,
        payload: { name: "hello", source, expectedHash: null },
      })
    ).statusCode,
  ).toBe(409);
  const next = "Deno.serve(()=>new Response('version two'));";
  const changed = await app.inject({
    method: "POST",
    url: endpoint,
    headers,
    payload: { name: "hello", source: next, expectedHash: loaded.hash },
  });
  expect(changed.statusCode).toBe(202);
  await new SupabaseWorker(config, db).processNext();
  const updated = (
    await app.inject({ url: `${endpoint}/hello`, headers })
  ).json();
  expect(updated.source).toBe(next);
  expect(updated.versions).toHaveLength(2);
  const previous = (
    await app.inject({
      url: `${endpoint}/hello?versionId=${loaded.versionId}`,
      headers,
    })
  ).json();
  expect(previous.source).toBe(source);
  const encrypted = db.sqlite
    .prepare("SELECT encrypted_source FROM supabase_function_versions")
    .all() as { encrypted_source: string }[];
  expect(
    encrypted.every((row) => !row.encrypted_source.includes("Deno.serve")),
  ).toBe(true);
});

it("retains the active function and healthy instance when runtime validation fails, and restores code after activation fails", async () => {
  const { app, db, config, headers, input } = await fixture();
  const created = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: input,
  });
  const store = new SupabaseStore(db),
    id = created.json().instance.id as string;
  store.finish(store.claim()!);
  store.update(id, { status: "running" });
  const files = new Map([["hello", "old source"]]);
  vi.spyOn(SupabaseRuntime.prototype, "functionFiles").mockImplementation(
    async () => new Map(files),
  );
  vi.spyOn(SupabaseRuntime.prototype, "start").mockResolvedValue(54321);
  const validate = vi
    .spyOn(SupabaseRuntime.prototype, "validateFunction")
    .mockRejectedValue(new Error("private-diagnostic-secret"));
  const write = vi
    .spyOn(SupabaseRuntime.prototype, "writeFunction")
    .mockImplementation(async (_instance, name, source) => {
      files.set(name, source);
    });
  const sync = await app.inject({
    method: "POST",
    url: `/api/supabase/${id}/functions/refresh`,
    headers,
  });
  expect(sync.statusCode).toBe(202);
  const worker = new SupabaseWorker(config, db);
  await worker.processNext();
  const current = (
    await app.inject({ url: `/api/supabase/${id}/functions/hello`, headers })
  ).json();
  const deploy = () =>
    app.inject({
      method: "POST",
      url: `/api/supabase/${id}/functions`,
      headers,
      payload: {
        name: "hello",
        source: "invalid candidate",
        expectedHash: current.hash,
      },
    });
  expect((await deploy()).statusCode).toBe(202);
  await worker.processNext();
  expect(write).not.toHaveBeenCalled();
  expect(files.get("hello")).toBe("old source");
  expect(store.get(id).status).toBe("running");
  expect(store.jobs(id)[0]?.error).toBe("FUNCTION_VALIDATION_FAILED");
  expect(
    (await app.inject({ url: `/api/supabase/${id}`, headers })).body,
  ).not.toContain("private-diagnostic-secret");
  validate.mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype, "healthy")
    .mockRejectedValueOnce(new Error("unhealthy"))
    .mockResolvedValue();
  expect((await deploy()).statusCode).toBe(202);
  await worker.processNext();
  expect(files.get("hello")).toBe("old source");
  expect(store.get(id).status).toBe("running");
  expect(store.jobs(id)[0]?.error).toBe("FUNCTION_ACTIVATION_FAILED");
});

it("persists a backup schedule without exposing storage credentials and queues one due backup", async () => {
  const { app, db, config, headers, input } = await fixture();
  const created = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: input,
  });
  const store = new SupabaseStore(db),
    id = created.json().instance.id as string;
  store.finish(store.claim()!);
  store.update(id, { status: "running" });
  const endpoint = `/api/supabase/${id}/backup-policy`;
  const payload = {
    enabled: true,
    hourUtc: 3,
    destination: "s3",
    s3: {
      endpoint: "https://s3.example.com",
      region: "eu-central-1",
      bucket: "backups",
      accessKeyId: "fixture-access",
      secretAccessKey: "fixture-storage-secret",
    },
  };
  expect(
    (
      await app.inject({
        method: "PUT",
        url: endpoint,
        headers: { ...headers, "x-csrf-token": "wrong" },
        payload,
      })
    ).statusCode,
  ).toBe(403);
  expect(
    (
      await app.inject({
        method: "PUT",
        url: endpoint,
        headers,
        payload: {
          ...payload,
          s3: { ...payload.s3, endpoint: "https://127.0.0.1" },
        },
      })
    ).statusCode,
  ).toBe(400);
  const saved = await app.inject({
    method: "PUT",
    url: endpoint,
    headers,
    payload,
  });
  expect(saved.statusCode).toBe(200);
  expect(saved.body).not.toContain("fixture-storage-secret");
  const read = await app.inject({ url: endpoint, headers });
  expect(read.json().s3.hasSecret).toBe(true);
  expect(read.body).not.toContain("fixture-storage-secret");
  const raw = db.sqlite
    .prepare(
      "SELECT encrypted_destination FROM supabase_backup_policies WHERE instance_id=?",
    )
    .get(id) as { encrypted_destination: string };
  expect(raw.encrypted_destination).not.toContain("fixture-storage-secret");
  expect(decryptString(raw.encrypted_destination, config.APP_SECRET)).toContain(
    "fixture-storage-secret",
  );
  db.sqlite
    .prepare(
      "UPDATE supabase_backup_policies SET next_at=? WHERE instance_id=?",
    )
    .run(new Date(0).toISOString(), id);
  const { SupabaseBackupPolicy } =
    await import("../src/services/supabase-backup-policy.js");
  const policy = new SupabaseBackupPolicy(config, db);
  const original = policy.get(id);
  policy.schedule();
  expect(policy.get(id)).toMatchObject({missedAt: new Date(0).toISOString(), policyRevision: original.policyRevision});
  expect(store.jobs(id).filter((j) => j.action === "backup")).toHaveLength(0);
  const next=new Date(policy.get(id).nextAt!);
  expect(next.getUTCHours()).toBe(3);
  policy.schedule(next);
  policy.schedule(next);
  expect(store.jobs(id).filter((j) => j.action === "backup")).toHaveLength(1);
  expect(db.sqlite.prepare("SELECT ends_at FROM supabase_schedule_windows WHERE job_id=?").pluck().get(store.jobs(id)[0]!.id))
    .toBe(next.getTime()+3600_000);
  expect(new Date(policy.get(id).nextAt!).getTime()).toBeGreaterThan(Date.now());
  const first = store.jobs(id)[0]!;
  db.sqlite.prepare("UPDATE supabase_schedule_windows SET ends_at=? WHERE job_id=?").run(Date.now() - 10, first.id);
  const worker = new SupabaseWorker(config, db, async () => { throw new Error("No container changes expected"); });
  await worker.processNext();
  expect(store.jobs(id)[0]?.error).toBe("BACKUP_WINDOW_MISSED");
  expect(store.get(id).status).toBe("running");
  const missed = policy.get(id).missedAt;
  expect(missed && Date.parse(missed)).toBeGreaterThan(Date.now() - 3700_000);
  db.sqlite.prepare(`
    INSERT INTO supabase_backups(id,instance_id,version,generation,status,encrypted_secrets,size_bytes,sha256,created_at)
    SELECT ?,id,version,generation,'ready',encrypted_secrets,1,'test',? FROM supabase_instances WHERE id=?
  `).run(newId("sbb"), new Date().toISOString(), id);
  expect(policy.get(id).missedAt).toBeNull();
});

it("does not replay a mutating function test after worker recovery", async () => {
  const { app, db, config, headers, input } = await fixture();
  const created = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: input,
  });
  const store = new SupabaseStore(db),
    id = created.json().instance.id as string;
  store.finish(store.claim()!);
  store.update(id, { status: "running" });
  const queued = await app.inject({
    method: "POST",
    url: `/api/supabase/${id}/functions/hello/invoke`,
    headers,
    payload: { method: "POST", body: '{"charge":true}', auth: "anon" },
  });
  expect(queued.statusCode).toBe(202);
  store.claim();
  vi.spyOn(SupabaseRuntime.prototype, "recoverHelpers").mockResolvedValue();
  await new SupabaseWorker(config, db).recover();
  expect(store.jobs(id)[0]?.status).toBe("failed");
  expect(store.jobs(id)[0]?.error).toBe("REQUEST_INTERRUPTED");
  expect(store.claim()).toBeUndefined();
});

it("verifies a backup using separate container, network and volume identities without stopping the live instance", async () => {
  const { app, db, config, headers, input } = await fixture();
  const created = await app.inject({
    method: "POST",
    url: "/api/supabase",
    headers,
    payload: input,
  });
  const store = new SupabaseStore(db),
    id = created.json().instance.id as string;
  store.finish(store.claim()!);
  store.update(id, { status: "running" });
  const instance = store.get(id),
    backupId = newId("sbb"),
    directory = path.join(config.DATA_DIR, "supabase-backups", id);
  fs.mkdirSync(directory, { recursive: true });
  const plain = path.join(directory, "test-source"),
    encrypted = path.join(directory, `${backupId}.enc`);
  fs.writeFileSync(plain, "opaque fixture snapshot");
  await encryptSupabaseBackup(
    plain,
    encrypted,
    config.APP_SECRET,
    `${id}:${instance.version}:${backupId}`,
  );
  const { supabaseBackupHash } =
    await import("../src/services/supabase-backup.js");
  store.addBackup({
    id: backupId,
    instance_id: id,
    version: instance.version,
    generation: instance.generation,
    status: "ready",
    encrypted_secrets: instance.encrypted_secrets,
    settings_json: instance.settings_json,
    size_bytes: fs.statSync(encrypted).size,
    sha256: await supabaseBackupHash(encrypted),
    created_at: new Date().toISOString(),
  });
  vi.spyOn(SupabaseRuntime.prototype, "preflight").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype, "diskBudget").mockResolvedValue();
  const stop = vi.spyOn(SupabaseRuntime.prototype, "stop").mockResolvedValue();
  const snapshot = vi
    .spyOn(SupabaseRuntime.prototype, "snapshot")
    .mockResolvedValue();
  const start = vi
    .spyOn(SupabaseRuntime.prototype, "startIsolated")
    .mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype, "discardVolumes").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype, "discardNetworks").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype, "ensureTestNetworks").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype,"verifyIsolatedData").mockResolvedValue({database:true,auth:true,storage:true,restoredFile:true});
  const restoreProbe = vi
    .spyOn(SupabaseRuntime.prototype, "request")
    .mockResolvedValue({
      status: 200,
      body: "{}",
      durationMs: 1,
    });
  const older = newId("sbb");
  store.addBackup({ ...store.backups(id)[0]!, id: older, version: "previous" });
  const denied = await app.inject({
    method: "POST",
    url: `/api/supabase/${id}/backups/${older}/verify`,
    headers,
  });
  expect(denied.statusCode).toBe(409);
  expect(denied.json().code).toBe("INVALID_BACKUP");
  expect(store.jobs(id)).toHaveLength(1);
  const queued = await app.inject({
    method: "POST",
    url: `/api/supabase/${id}/backups/${backupId}/verify`,
    headers,
  });
  expect(queued.statusCode).toBe(202);
  await new SupabaseWorker(config, db).processNext();
  expect(store.jobs(id)[0]?.status).toBe("ready");
  expect(store.get(id).generation).toBe(instance.generation);
  expect(store.get(id).status).toBe("running");
  for (const target of [
    ...stop.mock.calls,
    ...snapshot.mock.calls,
    ...start.mock.calls,
  ].map((call) => call[0])) {
    expect(target.id).not.toBe(id);
    expect(target.generation).not.toBe(instance.generation);
  }
  expect(restoreProbe).toHaveBeenCalledWith(
    expect.any(Object),
    expect.objectContaining({ url: "http://auth:9999/health" }),
  );
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      id: queued.json().jobId.replace(/^sbj_/, "sb_"),
    }),
    expect.any(Object),id,
  );
  expect(store.backupCheck(backupId)?.coverage).toBe("database-auth-storage-file");
  const baseline = store.backupCheck(backupId);
  stop.mockClear();
  for (const reason of ["SUPABASE_MEMORY_REQUIRED","SUPABASE_DISK_REQUIRED"] as const) {
    vi.mocked(SupabaseRuntime.prototype.preflight).mockRejectedValueOnce(new SupabaseServiceError(reason));
    const retry = await app.inject({method:"POST",url:`/api/supabase/${id}/backups/${backupId}/verify`,headers});
    expect(retry.statusCode).toBe(202);
    await new SupabaseWorker(config,db).processNext();
    expect(store.jobs(id).find(job=>job.id===retry.json().jobId)).toMatchObject({status:"failed", error:reason});
    expect(store.backupCheck(backupId)).toEqual(baseline);
  }
  vi.mocked(SupabaseRuntime.prototype.preflight).mockRejectedValueOnce(new SupabaseServiceError("SUPABASE_MEMORY_REQUIRED"));
  const rejected = store.enqueue(id,"restore",backupId);
  await new SupabaseWorker(config,db).processNext();
  expect(store.jobs(id).find(job=>job.id===rejected.id)).toMatchObject({status:"failed", error:"SUPABASE_MEMORY_REQUIRED"});
  expect(stop).not.toHaveBeenCalled();
  expect(store.get(id)).toMatchObject({status:"running",generation:instance.generation});
  expect(
    (await app.inject({ url: `/api/supabase/${id}`, headers })).json().instance
      .backups[0].verification.restoredAt,
  ).toBeTruthy();
});

describe("reviewed Supabase delivery", () => {
  it.each(["existing", "new", "revoked", "expired during check"] as const)(
    "checks a reviewed personal-token publication exactly once with current rights (%s)", async (scenario) => {
      const context = await fixture();
      const { app, db, config, input } = context;
      const projectId = await connectionProject(context, "App", "app.example.com");
      const store = new SupabaseStore(db);
      const links = new SupabaseConnections(config, db);
      const issued = await app.inject({
        method: "POST", url: "/api/settings/api-tokens", headers: context.headers,
        payload: { name: "Publisher", access: "write", currentPassword: config.ADMIN_PASSWORD },
      });
      const headers = { authorization: "Bearer " + issued.json().secret };
      const tokenId = issued.json().apiToken.id;
      const existing = scenario === "new" ? undefined : await connectionInstance(context);
      const preview = await app.inject({
        method: "POST", url: "/api/supabase/connection-preview", headers,
        payload: { projectId, instanceId: existing, siteUrl: input.siteUrl },
      });
      expect(preview.statusCode).toBe(200);
      const connection = { projectId, siteUrl: input.siteUrl, revision: preview.json().revision, publish: true };
      const response = await app.inject({
        method: "POST", headers,
        url: existing ? "/api/supabase/" + existing + "/connections" : "/api/supabase",
        payload: existing ? connection : { ...input, connection },
      });
      expect(response.statusCode).toBe(existing ? 200 : 202);
      if (!existing) {
        store.finish(store.claim()!);
        store.update(response.json().instance.id, { status: "running" });
        links.reconcile();
      }
      const deploymentId = links.get(projectId)!.delivery!.deploymentId!;
      links.deliveries.beforeBuild(deploymentId);
      db.updateDeployment(deploymentId, { status: "ready", runtime_container: "fixture" });
      db.updateProject(projectId, { active_deployment_id: deploymentId });
      links.reconcile();
      expect(links.get(projectId)?.delivery?.phase).toBe("checking");
      if (scenario === "revoked") db.sqlite.prepare("UPDATE api_tokens SET revoked_at=? WHERE id=?")
        .run(new Date().toISOString(), tokenId);
      const request = vi.spyOn(SupabaseRuntime.prototype, "request").mockImplementation(async () => {
        if (scenario === "expired during check") db.sqlite.prepare("UPDATE api_tokens SET expires_at=? WHERE id=?")
          .run(new Date(0).toISOString(), tokenId);
        return { status: 200, body: "{}", durationMs: 1 };
      });
      const worker = new SupabaseWorker(config, db, async () => ({
        stdout: projectId + "|" + deploymentId, stderr: "", exitCode: 0,
      }));
      await worker.processNext();
      links.reconcile();
      const denied = scenario === "revoked" || scenario === "expired during check";
      expect(request).toHaveBeenCalledTimes(scenario === "revoked" ? 0 : 1);
      expect(links.get(projectId)?.delivery).toMatchObject(denied
        ? { phase: "failed", errorCode: "ACCESS_EXPIRED" } : { phase: "verified" });
      expect(links.get(projectId)?.verification?.ok).toBe(denied ? undefined : true);
      expect(db.getProject(projectId)?.active_deployment_id).toBe(deploymentId);
      expect(store.claim()).toBeFalsy();
    },
  );
  it("binds a publish to its preview, checks the exact app once and survives worker restarts", async () => {
    const context = await fixture();
    const {app,db,headers,config} = context;
    const projectId = await connectionProject(context);
    const instanceId = await connectionInstance(context);
    const url = `/api/supabase/${instanceId}/connections`;
    const review = await app.inject({method:"POST",url:"/api/supabase/connection-preview",headers,payload:{projectId,instanceId}});
    expect(review.statusCode).toBe(200);
    expect(review.json()).toMatchObject({instanceId, replacement:false, changes:["SUPABASE_URL","SUPABASE_ANON_KEY"],busy:false});
    expect(db.listEnvironment(projectId)).toHaveLength(0);
    const payload = {projectId,publish:true,revision:review.json().revision};
    const connected = await app.inject({method:"POST",url,headers,payload});
    expect(connected.statusCode).toBe(200);
    const {deploymentId, id} = connected.json().connection.delivery;
    expect(db.getDeployment(deploymentId)?.status).toBe("queued");
    expect((await app.inject({method:"POST",url,headers,payload})).statusCode).toBe(409);
    expect((await app.inject({method:"DELETE",url:url+"/"+projectId,headers})).statusCode).toBe(409);
    const links = new SupabaseConnections(config,db);
    links.reconcile();
    expect(links.get(projectId)?.delivery?.deploymentId).toBe(deploymentId);
    const expectStep = (nextStep: string) => {
      expect(links.diagnostics(instanceId, null).connections[0]).toMatchObject({ nextStep });
      expect(links.get(projectId)).toMatchObject({ nextStep });
    };
    expectStep("deploying");
    links.deliveries.beforeBuild(deploymentId);
    db.updateDeployment(deploymentId,{status:"ready", runtime_container:"fixture"});
    db.updateProject(projectId,{active_deployment_id:deploymentId});
    new SupabaseConnections(config,db).reconcile();
    links.reconcile();
    const store = new SupabaseStore(db);
    const job = store.claim()!;
    expect(links.get(projectId)?.delivery).toMatchObject({phase:"checking",jobId:job.id,id});
    expectStep("checking");
    const stamp = links.checkRevision(instanceId,projectId);
    links.recordCheck(projectId,deploymentId,true,stamp);
    store.finish(job);
    links.reconcile();
    expect(links.get(projectId)?.delivery?.phase).toBe("verified");
    expectStep("verified");
    db.createDomain({ id: newId("dom"), project_id: projectId, hostname: "new.example.org",
      zone_id: null, dns_record_id: null, status: "active", error: null, created_at: new Date().toISOString() });
    expectStep("review_address");
    links.queueCheck(instanceId, projectId);
    expectStep("checking");
    store.finish(store.claim()!);
    expectStep("review_address");
    expect(store.claim()).toBeFalsy();
    store.update(instanceId,{generation:newId("gen")});
    expect(() => links.recordCheck(projectId,deploymentId,true,stamp)).toThrow();
    expect(links.get(projectId)?.verification).toBeNull();
    expect((await app.inject({method:"POST",url,headers,payload})).statusCode).toBe(409);
  });
  it("shows only conflicting names and refuses edits, changes of domain or stale credentials after review", async () => {
    const context = await fixture();
    const {app,db,headers,config} = context;
    const projectId = await connectionProject(context,"app","one.example.com");
    const instanceId = await connectionInstance(context);
    const links = new SupabaseConnections(config,db);
    const value = "https://previous.example.com";
    await app.inject({method:"PUT",url:`/api/projects/${projectId}/environment`,headers,payload:{variables:[{key:"SUPABASE_URL",value}]}});
    const input = {projectId,replace:true,publish:true};
    const preview = links.preview(instanceId,input);
    expect(JSON.stringify(preview)).not.toContain(value);
    expect(preview).toMatchObject({replacement:true,conflicts:["SUPABASE_URL"],addRedirect:"https://one.example.com"});
    db.sqlite.prepare("UPDATE domains SET hostname=? WHERE project_id=?").run("two.example.com",projectId);
    expect(() => links.connect(instanceId,{...input,revision:preview.revision})).toThrow();
    expect(() => links.connect(instanceId,input)).toThrow();
    const tokenId = newId("token");
    const user = db.sqlite.prepare("SELECT id FROM users LIMIT 1").pluck().get() as string;
    const now = new Date().toISOString();
    db.createApiToken({id:tokenId,user_id:user,name:"temporary",token_hash:"a".repeat(64),token_hint:"temp",
      scopes_json:JSON.stringify(["projects:write","deployments:write","environment:write"]),expires_at:new Date(Date.now()+60000).toISOString(),
      revoked_at:null,created_at:now,updated_at:now,last_used_at:null});
    links.connect(instanceId,{...input,revision:links.preview(instanceId,input).revision},tokenId);
    db.revokeApiToken(tokenId,user);
    links.reconcile();
    expect(links.get(projectId)?.delivery).toMatchObject({phase:"failed", errorCode:"ACCESS_EXPIRED"});
    expect(db.listEnvironment(projectId)).toHaveLength(1);
    expect(db.hasActiveProductionDeployment(projectId)).toBe(false);
  });
  it("cancels a waiting connection without applying variables or cancelling instance provisioning",async()=>{
    const context=await fixture();
    const {app,db,config,input,headers}=context;
    const projectId=await connectionProject(context);
    const links=new SupabaseConnections(config,db);
    const settings={projectId,siteUrl:input.siteUrl,publish:true,replace:false};
    const request=await app.inject({method:"POST",url:"/api/supabase",headers,payload:{
      ...input,connection:{...settings,revision:links.preview(null,settings).revision}
    }});
    const id=request.json().instance.id;
    const operationId=links.get(projectId)!.delivery!.id;
    const url="/api/supabase/"+id+"/connections/"+projectId+"/cancel";
    expect((await app.inject({method:"POST",url,headers,payload:{operationId:newId("sbd")}})).statusCode).toBe(409);
    expect((await app.inject({method:"POST",url,headers,payload:{operationId}})).statusCode).toBe(200);
    expect((await app.inject({method:"POST",url,headers,payload:{operationId}})).statusCode).toBe(409);
    const store=new SupabaseStore(db);
    store.finish(store.claim()!);
    store.update(id,{status:"running"});
    links.reconcile();
    expect(db.listEnvironment(projectId)).toHaveLength(0);
    expect(db.hasActiveProductionDeployment(projectId)).toBe(false);
    expect(links.get(projectId)!.delivery).toMatchObject({phase:"failed",errorCode:"CONNECTION_CANCELLED"});
  });
  it("retains a prepared link when publishing fails and retries without a second instance",async () => {
    const context = await fixture();
    const {app,db,config,input,headers} = context;
    const projectId = await connectionProject(context);
    const links = new SupabaseConnections(config,db);
    const settings = {projectId,siteUrl:input.siteUrl,publish:true,replace:false};
    const review = links.preview(null,settings);
    const result = await app.inject({method:"POST",url:"/api/supabase",headers,payload:{
      ...input,connection:{...settings,revision:review.revision}
    }});
    expect(result.statusCode).toBe(202);
    const store = new SupabaseStore(db);
    const instanceId = result.json().instance.id;
    store.finish(store.claim()!);
    store.update(instanceId,{status:"running"});
    links.reconcile();
    const failed = links.get(projectId)!.delivery!.deploymentId!;
    db.updateDeployment(failed,{status:"failed"});
    links.reconcile();
    expect(links.get(projectId)).toMatchObject({status:"redeploy_required",delivery:{phase:"failed",errorCode:"DEPLOYMENT_FAILED"}});
    const retry = links.connect(instanceId,{...settings,revision:links.preview(instanceId,settings).revision});
    expect(retry.delivery?.phase).toBe("deploying");
    expect(retry.delivery?.deploymentId).not.toBe(failed);
    expect(store.list()).toHaveLength(1);
  });
});

it("rejects a managed variable edit after accepting an app update and again before switching traffic", async () => {
  const context = await fixture();
  const projectId = await connectionProject(context);
  const instanceId = await connectionInstance(context);
  const {config,db} = context;
  const links = new SupabaseConnections(config,db);
  const review = links.preview(instanceId,{projectId,replace:false});
  links.connect(instanceId,{projectId,replace:false,revision:review.revision,publish:true});
  const deploymentId=links.get(projectId)!.delivery!.deploymentId!;
  links.deliveries.beforeBuild(deploymentId);
  db.sqlite.prepare("UPDATE environment_variables SET encrypted_value=? WHERE project_id=? AND key='SUPABASE_URL'")
    .run(encryptString("https://changed.example.org",config.APP_SECRET),projectId);
  expect(()=>links.deliveries.beforeBuild(deploymentId)).toThrow();
  links.reconcile();
  expect(links.get(projectId)?.delivery?.phase).toBe("failed");
  expect(()=>links.deliveries.beforeBuild(deploymentId)).toThrow();
  expect(db.getProject(projectId)?.active_deployment_id).toBeNull();
});

it("recovers unfinished isolated checks once, removes owned temporary files before Docker and skips symlinks",async()=>{
  const context=await fixture(), {config,db}=context;
  const id=await connectionInstance(context);
  const store=new SupabaseStore(db), instance=store.get(id);
  const backupJob=store.enqueue(id,"backup");
  const backupId=backupJob.id.replace(/^sbj_/,"sbb_");
  store.addBackup({id:backupId,instance_id:id,version:instance.version,generation:instance.generation,status:"ready",
    encrypted_secrets:instance.encrypted_secrets,settings_json:instance.settings_json,size_bytes:1,sha256:null,created_at:new Date().toISOString()});
  store.finish(store.claim()!);
  const job=store.enqueue(id,"restore",backupId);
  store.finish(store.claim()!,"BACKUP_VERIFY_FAILED");
  db.sqlite.prepare("INSERT INTO supabase_verification_cleanup(job_id) VALUES(?)").run(job.id);
  const dir=path.join(config.DATA_DIR,"supabase-backups",id);
  fs.mkdirSync(dir,{recursive:true});
  const snapshot=path.join(dir,backupId+".tmp");
  const base=path.join(dir,backupId+".enc."+job.id);
  const unrelated=path.join(dir,newId("sbb")+".tmp");
  fs.writeFileSync(unrelated,"unrelated");
  fs.writeFileSync(snapshot,"snapshot");
  fs.writeFileSync(base+".verify","temporary");
  fs.symlinkSync(unrelated,base+".tmp");
  const stop=vi.spyOn(SupabaseRuntime.prototype,"stop").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype,"discardVolumes").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype,"discardNetworks").mockResolvedValue();
  vi.spyOn(SupabaseRuntime.prototype,"recoverHelpers").mockResolvedValue().mockRejectedValueOnce(new Error("offline"));
  const worker = new SupabaseWorker(config,db);
  await expect(worker.recover()).rejects.toThrow("offline");
  expect(fs.existsSync(snapshot)).toBe(false);
  expect(fs.existsSync(base+".verify")).toBe(false);
  expect(fs.lstatSync(base+".tmp").isSymbolicLink()).toBe(true);
  expect(fs.readFileSync(unrelated,"utf8")).toBe("unrelated");
  await worker.recover();
  await new SupabaseWorker(config,db).recover();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledWith(expect.objectContaining({id:job.id.replace(/^sbj_/,"sb_")}),true);
  expect(db.sqlite.prepare("SELECT COUNT(*) FROM supabase_verification_cleanup").pluck().get()).toBe(0);
});
describe("Supabase volume recovery", () => {
  async function storageFixture() {
    const { app, headers, input, config, db } = await fixture();
    const response = await app.inject({ method: "POST", url: "/api/supabase", headers, payload: input });
    expect(response.statusCode).toBe(202);
    const store = new SupabaseStore(db);
    const instance = store.get(response.json().instance.id);
    const volumes = new Map<string, { Name: string; Labels: Record<string, string> }>();
    const mutations: string[] = [];
    const command: SupabaseCommand = async (_command, args) => {
      if (args[0] !== "volume") throw new Error("Unrelated command");
      if (args[1] === "inspect") {
        const rows = args.slice(2).map((name) => volumes.get(name));
        return rows.every(Boolean)
          ? { stdout: JSON.stringify(rows), exitCode: 0, stderr: "" }
          : { stdout: "[]", stderr: "Error response from daemon: get fixture: no such volume", exitCode: 1 };
      }
      if (args[1] !== "create") throw new Error("Unexpected mutation");
      const name = args.at(-1)!;
      mutations.push(name);
      const labels = Object.fromEntries(
        args.flatMap((arg, i) => (arg === "--label" ? [args[i + 1]!.split("=")] : [])),
      );
      volumes.set(name, { Name: name, Labels: labels });
      return { stdout: name, exitCode: 0, stderr: "" };
    };
    return {
      config,
      db,
      store,
      instance,
      volumes,
      mutations,
      command,
      runtime: new SupabaseRuntime(config, command, db),
    };
  }

  it("creates volumes once and blocks an empty restart or snapshot across worker restarts", async () => {
    const { config, db, instance, volumes, mutations, command, runtime } = await storageFixture();
    await runtime.ensureVolumes(instance);
    expect(mutations).toHaveLength(SUPABASE_VOLUMES.length);
    volumes.delete(supabaseNames(instance).volume("storage"));
    const replacement = new SupabaseRuntime(config, command, db);
    await expect(replacement.ensureVolumes(instance)).rejects.toMatchObject({
      code: "SUPABASE_DATA_MISSING",
    });
    await expect(replacement.snapshot(instance, "unused")).rejects.toMatchObject({
      code: "SUPABASE_DATA_MISSING",
    });
    await expect(replacement.snapshot(instance, "unused", true)).rejects.toMatchObject({
      code: "SUPABASE_DATA_PROTECTED",
    });
    await expect(replacement.discardVolumes(instance)).rejects.toMatchObject({
      code: "SUPABASE_DATA_PROTECTED",
    });
    expect(mutations).toHaveLength(SUPABASE_VOLUMES.length);
    const candidate = { ...instance, generation: newId("gen") };
    await replacement.ensureVolumes(candidate, "restore");
    expect(mutations).toHaveLength(SUPABASE_VOLUMES.length * 2);
    await expect(replacement.ensureVolumes(instance)).rejects.toMatchObject({
      code: "SUPABASE_DATA_MISSING",
    });
  });
  it("refuses an established database on a blank host and checks the owner and purpose of every volume", async () => {
    const { runtime, instance, mutations, volumes } = await storageFixture();
    const existing = { ...instance, status: "stopped" as const, database_port: 54321,
      settings_json: JSON.stringify({ ...JSON.parse(instance.settings_json), functionsEnabled: false }) };
    await expect(runtime.ensureVolumes(existing)).rejects.toMatchObject({ code: "SUPABASE_DATA_MISSING" });
    expect(mutations).toHaveLength(0);
    for (const v of ["db", "db-config", "storage", "snippets"]) {
      const name = supabaseNames(instance).volume(v);
      volumes.set(name, {
        Name: name,
        Labels: { "shelter.supabase": instance.id, "shelter.purpose": "supabase-volume-" + v },
      });
    }
    await expect(runtime.ensureVolumes({ ...existing, settings_json: instance.settings_json }))
      .rejects.toMatchObject({ code: "SUPABASE_DATA_MISSING" });
    const data = volumes.get(supabaseNames(instance).volume("db"))!;
    data.Labels["shelter.supabase"] = newId("sb");
    await expect(runtime.ensureVolumes(existing)).rejects.toMatchObject({ code: "SUPABASE_DATA_UNVERIFIED" });
    data.Labels["shelter.supabase"] = instance.id;
    data.Labels["shelter.purpose"] = "supabase-volume-storage";
    await expect(runtime.ensureVolumes(existing)).rejects.toMatchObject({ code: "SUPABASE_DATA_UNVERIFIED" });
    expect(mutations).toHaveLength(0);
    data.Labels["shelter.purpose"] = "supabase-volume-db";
    await runtime.ensureVolumes(existing);
    expect(mutations).toHaveLength(3);
  });
  it("blocks a legacy restart even when the previous database port was not recorded", async () => {
    const { config, db, store, instance, mutations, runtime, command } = await storageFixture();
    store.finish(store.claim()!);
    store.update(instance.id, { status: "stopped", database_port: null });
    await expect(runtime.ensureVolumes(store.get(instance.id))).rejects.toMatchObject({code: "SUPABASE_DATA_MISSING"});
    const start = store.enqueue(instance.id, "start");
    const worker = new SupabaseWorker(config, db, command);
    const run = vi.spyOn(SupabaseRuntime.prototype, "start");
    await worker.processNext();
    expect(store.get(instance.id)).toMatchObject({ status: "error", error: "SUPABASE_DATA_MISSING" });
    expect(store.jobs(instance.id).find(job => job.id === start.id)).toMatchObject({ status: "failed", error: "SUPABASE_DATA_MISSING" });
    expect(run).not.toHaveBeenCalled();
    expect(mutations).toEqual([]);
  });
  it("does not interrupt the live database for a backup with missing storage", async () => {
    const ctx = await fixture();
    const id = await connectionInstance(ctx);
    const store = new SupabaseStore(ctx.db);
    const backup = store.enqueue(id, "backup");
    const stop = vi.spyOn(SupabaseRuntime.prototype, "stop").mockResolvedValue(undefined);
    const command: SupabaseCommand = async (_cmd, args) =>
      args[0] === "volume" && args[1] === "inspect"
        ? { stdout: "", stderr: "Error: no such volume", exitCode: 1 }
        : { stdout: "", stderr: "", exitCode: 0 };
    const worker = new SupabaseWorker(ctx.config, ctx.db, command);
    await worker.processNext();
    expect(stop).not.toHaveBeenCalled();
    expect(store.get(id).status).toBe("running");
    expect(store.jobs(id).find((j) => j.id === backup.id)).toMatchObject({
      status: "failed",
      error: "SUPABASE_DATA_MISSING",
    });
    expect(store.backups(id)).toHaveLength(0);
  });
});
