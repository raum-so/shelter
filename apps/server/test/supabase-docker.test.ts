import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { runCommand } from "../src/lib/command.js";
import { Database } from "../src/lib/database.js";
import { SupabaseWorker } from "../src/services/supabase-worker.js";
import { SupabaseStore, type SupabaseInstance } from "../src/services/supabase-store.js";
import {
  createSupabaseSecrets,
  rotateSupabaseKeys,
  supabaseNames,
  type SupabaseSecrets,
} from "../src/services/supabase-template.js";
import { SupabaseRuntime } from "../src/services/supabase-runtime.js";
import {
  encryptSupabaseBackup,
  decryptSupabaseBackup,
} from "../src/services/supabase-backup.js";

const nodeImage =
  "node:26-alpine@sha256:e88a35be04478413b7c71c455cd9865de9b9360e1f43456be5951032d7ac1a66";
// Opt-in: real stack with optional Functions, private networks and data restore.
it.runIf(process.env.SHELTER_TEST_SUPABASE_DOCKER === "1")(
  "protects Studio and administrative APIs, enforces RLS, and restores persistent data with real Docker",
  async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "shelter-supabase-docker-"),
    );
    const config = loadConfig({
      NODE_ENV: "test",
      DATA_DIR: directory,
      APP_SECRET: randomBytes(32).toString("hex"),
    });
    const instance: SupabaseInstance = {
      id: `sb_${randomBytes(16).toString("hex")}`,
      generation: `gen_${randomBytes(16).toString("hex")}`,
      name: "Disposable integration",
      version: "self-hosted/v0.8.3",
      api_hostname: "api.integration.invalid",
      studio_hostname: "studio.integration.invalid",
      settings_json: JSON.stringify({
        functionsEnabled: true,
        siteUrl: "https://app.integration.invalid",
        redirectUrls: ["https://login.integration.invalid/reset"],
        // Confirmed administrator-created users do not send mail; this enables the email provider for the revocation test.
        smtp: {
          host: "mail.example.invalid",
          port: 587,
          user: "fixture",
          sender: "Fixture",
          adminEmail: "sender@example.invalid",
        },
      }),
      encrypted_secrets: "",
      status: "queued",
      database_port: null,
      error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const secrets = createSupabaseSecrets();
    const runtime = new SupabaseRuntime(config);
    const restored = {
      ...instance,
      generation: `gen_${randomBytes(16).toString("hex")}`,
    };
    const names = supabaseNames(instance);
    const docker = (args: string[]) =>
      runCommand("docker", args, {
        timeoutMs: 120_000,
        maxOutputChars: 100_000,
      });
    async function request(
      host: string,
      requestPath: string,
      extra: {
        key?: string;
        token?: string;
        clientHeaders?: Record<string, string>;
        basic?: boolean;
        origin?: string;
        basicPassword?: string;
        method?: string;
        body?: string;
        websocket?: boolean;
      } = {},
    ) {
      // Keep short-lived credentials and callback URLs off the command line,
      // Docker inspect and disk. Redirects stay inside this synthetic client.
      const script = `
        const http = require("node:http");
        const e = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        const headers = { ...e.clientHeaders, host: e.host };
        if (e.origin) headers.origin = e.origin;
        if (e.key) headers.apikey = e.key;
        if (e.authorization) headers.authorization = e.authorization;
        if (e.body) headers["content-type"] = "application/json";
        if (e.websocket) Object.assign(headers, {
          Connection: "Upgrade", Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="
        });
        const req = http.request({
          host: e.target, port: 8000, path: e.path, method: e.method, headers
        }, res => {
          let body = "";
          res.on("data", chunk => body += chunk);
          res.on("end", () => console.log(JSON.stringify({
            status: res.statusCode, location: res.headers.location, body,
            allowOrigin: res.headers["access-control-allow-origin"],
            allowMethods: res.headers["access-control-allow-methods"],
            allowHeaders: res.headers["access-control-allow-headers"]
          })));
        });
        req.on("upgrade", (res, socket) => {
          console.log(JSON.stringify({status: res.statusCode}));
          socket.destroy();
        });
        req.on("error", () => process.exit(2));
        req.setTimeout(20000, () => req.destroy());
        req.end(e.body);
      `;
      const token = extra.token ?? extra.key;
      const response = await runCommand("docker", [
        "run", "--rm", "-i", "--network", names.frontend,
        "--memory", "128m", "--cpus", "0.5", "--pids-limit", "32",
        "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
        nodeImage, "node", "-e", script
      ], {
        timeoutMs: 120_000,
        stdin: JSON.stringify({
          target: names.container("api-gw"),
          clientHeaders: extra.clientHeaders,
          host,
          path: requestPath,
          key: extra.key,
          authorization: extra.basic
            ? `Basic ${Buffer.from(`supabase:${extra.basicPassword ?? secrets.studioPassword}`).toString("base64")}`
            : token ? `Bearer ${token}` : undefined,
          method: extra.method ?? "GET",
          body: extra.body,
          websocket: extra.websocket,
          origin: extra.origin
        })
      });
      return JSON.parse(response.stdout) as {
        status: number;
        body: string;
        location?: string;
        allowOrigin?: string;
        allowMethods?: string;
        allowHeaders?: string;
      };
    }
    async function sql(query: string) {
      return docker([
        "exec",
        names.container("db"),
        "psql",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-tAc",
        query,
      ]);
    }
    try {
      await docker(["pull", nodeImage]);
      const port = await runtime.start(instance, secrets, false);
      expect(port).toBeGreaterThan(0);

      // Replace only the router identity with a private, disposable peer.
      // All service, health, gateway membership and volume reads hit Docker.
      const router = (await docker([
        "run", "--rm", "-d", "--network", names.frontend,
        "--label", "shelter.control-plane=traefik", nodeImage, "sleep", "180",
      ])).stdout.trim();
      if (!/^[a-f0-9]{64}$/.test(router)) throw new Error("Missing test peer");
      try {
        const db = new Database(config);
        try {
          const store = new SupabaseStore(db);
          store.create(instance);
          store.finish(store.claim()!);
          store.saveDomain(instance.api_hostname, "fixture", "api");
          store.saveDomain(instance.studio_hostname, "fixture", "studio");
          store.update(instance.id, { status: "error", error: "SUPABASE_STATUS_UNAVAILABLE" });
          db.sqlite.prepare("INSERT INTO supabase_rechecks(instance_id,generation,next_at,delay_ms) VALUES(?,?,0,15000)")
            .run(instance.id, instance.generation);
          const worker = new SupabaseWorker(config, db, async (command, args, options) => {
            if (command !== "docker" || (!["inspect", "ls"].includes(args[1]!) &&
                !(args[0] === "exec" && args[2] === "postgrest" && args[3] === "--ready")))
              throw new Error("Expected an observation only");
            return runCommand(command, args.map(arg => arg === "shelter-traefik" ? router : arg), options);
          });
          await worker.processNext();
          expect(store.get(instance.id).status).toBe("running");
          const routes = fs.readFileSync(config.traefikConfigPath, "utf8");
          expect(routes.includes(instance.api_hostname) && routes.includes(instance.studio_hostname)).toBe(true);
        } finally {
          db.sqlite.close();
        }
      } finally {
        await docker(["rm", "-f", router]);
      }
      for (const service of [
        "db",
        "auth",
        "rest",
        "realtime",
        "imgproxy",
        "storage",
        "meta",
        "studio",
        "api-gw",
      ] as const) {
        const inspection = JSON.parse(
          (await docker(["inspect", names.container(service)])).stdout,
        )[0];
        const ports = Object.values(inspection.NetworkSettings.Ports ?? {})
          .flat()
          .filter(Boolean) as { HostIp: string }[];
        expect(
          ports.every(
            (binding) => service === "db" && binding.HostIp === "127.0.0.1",
          ),
        ).toBe(true);
        expect(inspection.HostConfig.Privileged).toBe(false);
        expect(
          inspection.Mounts.some((mount: { Source: string }) =>
            mount.Source.endsWith("docker.sock"),
          ),
        ).toBe(false);
      }
      const beforeSmtp = JSON.parse(
        (
          await docker([
            "inspect",
            names.container("db"),
            names.container("auth"),
            names.container("rest"),
          ])
        ).stdout,
      ) as { Id: string }[];
      const settings = JSON.parse(instance.settings_json);
      settings.smtp.port = 465;
      settings.smtp.sender = "Updated sender";
      instance.settings_json = JSON.stringify(settings);
      // Recreate the only service that owns SMTP configuration; the database and REST service retain their containers.
      await runtime.removeAuth(instance);
      await runtime.start(instance, secrets, false);
      const afterSmtp = JSON.parse(
        (
          await docker([
            "inspect",
            names.container("db"),
            names.container("auth"),
            names.container("rest"),
          ])
        ).stdout,
      ) as { Id: string; Config: { Env: string[] } }[];
      expect(afterSmtp[0]!.Id).toBe(beforeSmtp[0]!.Id);
      expect(afterSmtp[2]!.Id).toBe(beforeSmtp[2]!.Id);
      expect(afterSmtp[1]!.Id).not.toBe(beforeSmtp[1]!.Id);
      expect(afterSmtp[1]!.Config.Env).toContain("GOTRUE_SMTP_PORT=465");
      expect(afterSmtp[1]!.Config.Env).toContain(
        "GOTRUE_SMTP_SENDER_NAME=Updated sender",
      );
      expect(
        (await request(instance.studio_hostname, "/api/platform/profile"))
          .status,
      ).toBe(401);
      expect(
        (
          await request(instance.studio_hostname, "/api/platform/profile", {
            key: secrets.serviceKey,
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(instance.studio_hostname, "/api/platform/profile", {
            basic: true,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(instance.studio_hostname, "/api/platform/profile", {
            basic: true,
            method: "POST",
            body: "{}",
          })
        ).status,
      ).toBe(403);
      const query = await request(
        instance.studio_hostname,
        "/api/platform/pg-meta/default/query",
        {
          basic: true,
          origin: `https://${instance.studio_hostname}`,
          method: "POST",
          body: '{"query":"SELECT 42 AS studio_probe"}',
        },
      );
      expect(query.status).toBe(200);
      expect(query.body).toContain("studio_probe");
      const candidateJob = `sbj_${randomBytes(16).toString("hex")}`;
      await runtime.validateFunction(
        instance,
        'Deno.serve(()=>Response.json({message:"valid"}));',
        candidateJob,
        secrets,
      );
      await expect(
        runtime.validateFunction(
          instance,
          "Deno.serve(() => { invalid syntax",
          `sbj_${randomBytes(16).toString("hex")}`,
          secrets,
        ),
      ).rejects.toThrow("FUNCTION_VALIDATION_FAILED");
      await runtime.writeFunction(
        instance,
        "shelter-probe",
        'Deno.serve(() => Response.json({message:"function-retained"}));',
        `sbj_${randomBytes(16).toString("hex")}`,
      );
      const functionResult = await request(
        instance.api_hostname,
        "/functions/v1/shelter-probe",
        { key: secrets.anonKey },
      );
      expect(functionResult.status).toBe(200);
      expect(functionResult.body).toContain("function-retained");
      const published = await request(instance.api_hostname, "/functions/v1/shelter-probe", {
        key: secrets.publishableKey,
      });
      expect(published.status).toBe(200);
      expect(published.body).toContain("function-retained");
      // The current JS SDK sends only apikey for Functions until a user signs in.
      const apiKeyOnly = await request(instance.api_hostname, "/functions/v1/shelter-probe", {
        key: secrets.publishableKey, token: "",
      });
      expect(apiKeyOnly.status).toBe(200);
      expect((await request(instance.api_hostname, "/functions/v1/shelter-probe", {
        key: secrets.publishableKey, token: "invalid-session",
      })).status).toBe(401);
      const unrelated = createSupabaseSecrets().publishableKey;
      expect((await request(instance.api_hostname, "/functions/v1/shelter-probe", {
        key: unrelated,
      })).status).toBe(401);
      expect((await request(instance.api_hostname, "/functions/v1/shelter-probe", {
        key: secrets.publishableKey, token: unrelated,
      })).status).toBe(401);
      expect(
        (await runtime.functionFiles(instance)).get("shelter-probe"),
      ).toContain("function-retained");
      const functionProbe = await runtime.request(instance, {
        url: "http://functions:9000/shelter-probe",
        token: secrets.anonKey,
      });
      expect(functionProbe.status).toBe(200);
      expect(functionProbe.body).toContain("function-retained");
      expect(
        (
          await runtime.request(instance, {
            url: "http://functions:9000/__shelter_validate",
            token: secrets.anonKey,
            method: "POST",
            validation: candidateJob,
          })
        ).status,
      ).toBe(403);

      expect(
        (await request(instance.api_hostname, "/functions/v1/shelter-probe"))
          .status,
      ).toBe(401);
      expect(
        (
          await request(instance.api_hostname, "/functions/v1/shelter-probe", {
            key: secrets.anonKey.slice(0, -5) + "wrong",
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(instance.api_hostname, "/functions/v1/main", {
            key: secrets.anonKey,
          })
        ).status,
      ).toBe(404);
      for (const route of [
        "/",
        "/pg/health",
        "/api/platform/profile",
        "/mcp",
        "/realtime/v1/api/tenants",
        "//pg/health",
        "/rest/v1/../../pg/health",
        "/rest/v1/%2e%2e/%2e%2e/pg/health",
        "/rest/v1/%2f..%2fpg/health",
      ]) {
        const result = await request(instance.api_hostname, route, {
          key: secrets.serviceKey,
        });
        expect([400, 403, 404], route).toContain(result.status);
      }
      expect(
        (
          await request("unassigned.invalid", "/rest/v1/", {
            key: secrets.serviceKey,
          })
        ).status,
      ).toBe(404);
      expect(
        (await request(instance.api_hostname, "/auth/v1/health")).status,
      ).toBe(401);
      expect(
        (
          await request(instance.api_hostname, "/auth/v1/health", {
            key: secrets.anonKey,
          })
        ).status,
      ).toBe(200);
      await sql(
        "CREATE TABLE public.shelter_probe(id integer PRIMARY KEY, value text); INSERT INTO public.shelter_probe VALUES(1,'retained'); ALTER TABLE public.shelter_probe ENABLE ROW LEVEL SECURITY; GRANT SELECT ON public.shelter_probe TO anon; NOTIFY pgrst, 'reload schema';",
      );
      // Cross-origin app clients must reach the gateway before they can send
      // their public key. An OPTIONS response must never serve protected data.
      const browserOrigin = "https://app.integration.invalid";
      const requested = ["apikey", "authorization", "x-client-info", "accept-profile"];
      for (const resource of [
        "/rest/v1/shelter_probe", "/auth/v1/health", "/storage/v1/object/probe/retained.json",
        "/functions/v1/shelter-probe",
      ]) {
        const preflight = await request(instance.api_hostname, resource, {
          method: "OPTIONS",
          origin: browserOrigin,
          clientHeaders: {
            "access-control-request-headers": requested.join(","),
            "access-control-request-method": "GET",
          },
        });
        expect(preflight.status).toBe(200);
        expect(preflight.body.length).toBe(0);
        expect(preflight.allowOrigin).toBe(browserOrigin);
        expect(preflight.allowMethods?.split(/,\s*/)).toContain("GET");
        expect(preflight.allowHeaders?.toLowerCase().split(/,\s*/)).toEqual(expect.arrayContaining(requested));
      }
      // Schema reload is asynchronous. Establish table visibility before testing RLS denial.
      let probe = await request(
        instance.api_hostname,
        "/rest/v1/shelter_probe",
        { key: secrets.serviceKey },
      );
      for (
        let attempt = 0;
        attempt < 10 &&
        probe.status === 404 &&
        probe.body.includes('"PGRST205"');
        attempt++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        probe = await request(instance.api_hostname, "/rest/v1/shelter_probe", {
          key: secrets.serviceKey,
        });
      }
      expect(probe.status).toBe(200);
      expect(probe.body).toContain("retained");
      expect(
        (
          await request(instance.api_hostname, "/rest/v1/shelter_probe", {
            key: secrets.anonKey,
          })
        ).body,
      ).toBe("[]");

      const restricted = await request(instance.api_hostname, "/rest/v1/shelter_probe", {
        key: secrets.publishableKey,
      });
      expect(restricted.status).toBe(200);
      expect(restricted.body === "[]").toBe(true);
      expect((await request(instance.api_hostname, "/auth/v1/health", { key: unrelated })).status).toBe(401);
      expect((await request(instance.api_hostname, "/auth/v1/health", { key: secrets.publishableKey })).status).toBe(200);
      await sql(
        "CREATE POLICY public_read ON public.shelter_probe FOR SELECT TO anon USING (true);",
      );
      expect(
        (
          await request(instance.api_hostname, "/rest/v1/shelter_probe", {
            key: secrets.anonKey,
          })
        ).body,
      ).toContain("retained");
      expect((await request(instance.api_hostname, "/rest/v1/shelter_probe", {
        key: secrets.publishableKey,
      })).body.includes("retained")).toBe(true);
      const publishableSocket = await request(
        instance.api_hostname,
        `/realtime/v1/websocket?apikey=${secrets.publishableKey}&vsn=1.0.0`,
        { websocket: true },
      );
      expect(publishableSocket.status).toBe(101);
      const ws = await request(
        instance.api_hostname,
        `/realtime/v1/websocket?apikey=${secrets.anonKey}&vsn=1.0.0`,
        { websocket: true },
      );
      expect(ws.status).toBe(101);
      expect(
        (
          await request(instance.api_hostname, "/storage/v1/bucket", {
            key: secrets.serviceKey,
            method: "POST",
            body: '{"id":"probe","name":"probe","public":false}',
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(
            instance.api_hostname,
            "/storage/v1/object/probe/retained.json",
            {
              key: secrets.serviceKey,
              method: "POST",
              body: '{"stored":"retained-object"}',
            },
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await request(
            instance.api_hostname,
            "/storage/v1/object/probe/retained.json",
            { key: secrets.serviceKey },
          )
        ).body,
      ).toContain("retained-object");
      const privateObject = await request(instance.api_hostname, "/storage/v1/object/probe/retained.json", {
        key: secrets.publishableKey,
      });
      expect([400,401,403,404]).toContain(privateObject.status);
      expect(privateObject.body.includes("retained-object")).toBe(false);
      const email = "probe@example.invalid";
      const credentials = { email, password: randomBytes(22).toString("hex") + "Aa1!" };
      expect(
        (
          await request(instance.api_hostname, "/auth/v1/admin/users", {
            key: secrets.serviceKey,
            method: "POST",
            body: JSON.stringify({ ...credentials, email_confirm: true }),
          })
        ).status,
      ).toBe(200);
      const signIn = () => request(instance.api_hostname, "/auth/v1/token?grant_type=password", {
        key: secrets.anonKey,
        method: "POST",
        body: JSON.stringify(credentials),
      });
      expect((await signIn()).status).toBe(200);
      // Exercise the real JavaScript client's header and session choices. Only
      // the HTTP transport is adapted for the isolated Docker network.
      const { createClient } = await import("@supabase/supabase-js");
      const origin = "https://" + instance.api_hostname;
      const transport: typeof fetch = async (input, init) => {
        const outgoing = new Request(input, init);
        const url = new URL(outgoing.url);
        if (url.origin !== origin || !/^\/(rest|auth|functions|storage)\/v1\//.test(url.pathname))
          throw new Error("Unexpected SDK request");
        const clientHeaders: Record<string,string> = {};
        for (const header of ["apikey","authorization","content-type","accept","x-supabase-api-version","prefer"]) {
          const value = outgoing.headers.get(header);
          if (value) clientHeaders[header] = value;
        }
        const res = await request(instance.api_hostname, url.pathname + url.search, {
          method:outgoing.method, body:await outgoing.text(), clientHeaders,
        });
        return new Response(res.status === 204 ? null : res.body, {
          status:res.status, headers:{"content-type":"application/json"},
        });
      };
      await sql(`
        GRANT SELECT ON public.shelter_probe TO authenticated;
        CREATE POLICY signed_read ON public.shelter_probe FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
        CREATE POLICY signed_file ON storage.objects FOR SELECT TO authenticated
          USING (bucket_id='probe' AND auth.uid() IS NOT NULL);
      `);
      for (const key of [secrets.publishableKey, secrets.anonKey]) {
        const client = createClient(origin,key,{
          global:{fetch:transport},
          auth:{autoRefreshToken:false, persistSession:false,detectSessionInUrl:false},
        });
        const file = () => client.storage.from("probe").download("retained.json");
        const invoke = async () => {
          const result = await client.functions.invoke<{message:string}>("shelter-probe",{body:{sample:true}});
          expect(result.data?.message==="function-retained" && !result.error).toBe(true);
        };
        expect((await client.from("shelter_probe").select("id")).data).toEqual([{id:1}]);
        await invoke();
        expect(Boolean((await file()).error)).toBe(true);
        const login = await client.auth.signInWithPassword(credentials);
        expect(Boolean(login.data.session && login.data.user)).toBe(true);
        expect((await client.auth.getUser()).data.user?.email === email).toBe(true);
        expect((await client.from("shelter_probe").select("id")).data).toEqual([{id:1}]);
        await invoke();
        const download = await file();
        expect((await download.data?.text())?.includes("retained-object")).toBe(true);
        expect((await client.auth.signOut({scope:"local"})).error === null).toBe(true);
        expect(Boolean((await file()).error)).toBe(true);
      }

      // Exercise two real identities against the same table and private file.
      // Fixtures live only in this throwaway instance. Keep tokens out of assertions.
      const other = { email: "second@example.invalid", password: randomBytes(22).toString("hex") + "Aa1!" };
      expect((await request(instance.api_hostname, "/auth/v1/admin/users", {
        key: secrets.serviceKey, method: "POST", body: JSON.stringify({ ...other, email_confirm: true }),
      })).status).toBe(200);
      await sql(`
        INSERT INTO public.shelter_probe VALUES (2,'second');
        ALTER POLICY public_read ON public.shelter_probe USING (false);
        ALTER POLICY signed_read ON public.shelter_probe USING (
          (id=1 AND auth.jwt()->>'email'='probe@example.invalid') OR
          (id=2 AND auth.jwt()->>'email'='second@example.invalid')
        );
        ALTER POLICY signed_file ON storage.objects USING (
          bucket_id='probe' AND auth.jwt()->>'email'='probe@example.invalid'
        );
      `);
      for (const [index, account] of [undefined, credentials, other].entries()) {
        const client = createClient(origin, secrets.publishableKey, {
          global: { fetch: transport },
          auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
        });
        if (account) expect(!!(await client.auth.signInWithPassword(account)).data.session).toBe(true);
        expect((await client.from("shelter_probe").select("id")).data).toEqual(index ? [{ id: index }] : []);
        const file = await client.storage.from("probe").download("retained.json");
        expect(!!file.error).toBe(index !== 1);
        if (account) await client.auth.signOut({ scope: "local" });
      }
      await sql(`
        DELETE FROM public.shelter_probe WHERE id=2;
        ALTER POLICY public_read ON public.shelter_probe USING (true);
      `);

      // Generate the same recovery link as Auth without a real mail service.
      // Never follow a returned URL. Send only the validated path to our gateway.
      const callback = "https://login.integration.invalid/reset";
      const link = await request(instance.api_hostname, "/auth/v1/admin/generate_link", {
        key: secrets.serviceKey,
        method: "POST",
        body: JSON.stringify({ type: "recovery", email, redirect_to: callback }),
      });
      expect(link.status).toBe(200);
      const action = new URL(JSON.parse(link.body).action_link);
      expect(action.origin).toBe("https://" + instance.api_hostname);
      expect(action.pathname).toBe("/auth/v1/verify");
      expect(action.searchParams.get("type")).toBe("recovery");
      const verify = () => request(instance.api_hostname, action.pathname + action.search);
      const verified = await verify();
      expect([302, 303]).toContain(verified.status);
      const target = new URL(verified.location!);
      expect(target.origin + target.pathname).toBe(callback);
      const fragment = new URLSearchParams(target.hash.slice(1));
      expect(fragment.get("type")).toBe("recovery");
      const token = fragment.get("access_token");
      expect(Boolean(token)).toBe(true);
      credentials.password = randomBytes(22).toString("hex") + "Aa1!";
      const updated = await request(instance.api_hostname, "/auth/v1/user", {
        key: secrets.anonKey,
        token: token!,
        method: "PUT",
        body: JSON.stringify({ password: credentials.password }),
      });
      expect(updated.status).toBe(200);
      const repeat = await verify();
      expect(Boolean(repeat.location?.includes("access_token="))).toBe(false);
      const session = await signIn();
      expect(session.status).toBe(200);
      const refreshToken = (
        JSON.parse(session.body) as { refresh_token: string }
      ).refresh_token;
      await runtime.revokeSessions(instance);
      const oldKey = secrets.serviceKey;
      const previousPublishable = secrets.publishableKey;
      rotateSupabaseKeys(secrets);
      await runtime.stop(instance, true);
      await runtime.start(instance, secrets, false);
      expect([401,403]).toContain((await request(instance.api_hostname, "/auth/v1/health", {
        key: previousPublishable,
      })).status);
      expect((await request(instance.api_hostname, "/auth/v1/health", { key: secrets.publishableKey })).status).toBe(200);
      expect([401, 403]).toContain(
        (
          await request(instance.api_hostname, "/rest/v1/shelter_probe", {
            key: oldKey,
          })
        ).status,
      );
      expect(
        (
          await request(instance.api_hostname, "/rest/v1/shelter_probe", {
            key: secrets.serviceKey,
          })
        ).body,
      ).toContain("retained");
      expect(
        (
          await request(
            instance.api_hostname,
            "/auth/v1/token?grant_type=refresh_token",
            {
              key: secrets.anonKey,
              method: "POST",
              body: JSON.stringify({ refresh_token: refreshToken }),
            },
          )
        ).status,
      ).toBe(400);
      const oldPassword = secrets.studioPassword;
      secrets.studioPassword = randomBytes(24).toString("hex");
      await runtime.removeGateway(instance);
      await runtime.start(instance, secrets, false);
      expect(
        (
          await request(instance.studio_hostname, "/api/platform/profile", {
            basic: true,
            basicPassword: oldPassword,
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await request(instance.studio_hostname, "/api/platform/profile", {
            basic: true,
          })
        ).status,
      ).toBe(200);
      await runtime.stop(instance);
      const archive = path.join(directory, "snapshot.tgz"),
        encrypted = path.join(directory, "snapshot.enc"),
        plain = path.join(directory, "restored.tgz");
      await runtime.snapshot(instance, archive);
      await encryptSupabaseBackup(
        archive,
        encrypted,
        config.APP_SECRET,
        instance.id,
      );
      await decryptSupabaseBackup(
        encrypted,
        plain,
        config.APP_SECRET,
        instance.id,
      );
      await runtime.stop(instance, true);
      await runtime.snapshot(restored, plain, true);
      await runtime.start(restored, secrets, false);
      expect(
        (
          await request(instance.api_hostname, "/functions/v1/shelter-probe", {
            key: secrets.anonKey,
          })
        ).body,
      ).toContain("function-retained");
      expect(
        (await sql("SELECT value FROM public.shelter_probe WHERE id=1")).stdout,
      ).toBe("retained");
      expect(
        (
          await request(
            instance.api_hostname,
            "/storage/v1/object/probe/retained.json",
            { key: secrets.serviceKey },
          )
        ).body,
      ).toContain("retained-object");
      expect(
        (await request(instance.studio_hostname, "/api/platform/profile"))
          .status,
      ).toBe(401);
      expect(
        (
          await request(instance.api_hostname, "/rest/v1/shelter_probe", {
            key: secrets.anonKey,
          })
        ).body,
      ).toContain("retained");
    } finally {
      await runtime.stop(instance, true);
      await runtime.discardVolumes(instance);
      await runtime.discardVolumes(restored);
      for (const network of [names.frontend, names.backend])
        await docker(["network", "rm", network]);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
  1200_000,
);

it.runIf(process.env.SHELTER_TEST_SUPABASE_DOCKER === "1")(
  "recovers interrupted function uploads and rejects a symlink entrypoint with real Docker",
  async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "shelter-function-recovery-"),
    );
    const config = loadConfig({
      NODE_ENV: "test",
      DATA_DIR: directory,
      APP_SECRET: randomBytes(32).toString("hex"),
    });
    const instance: SupabaseInstance = {
      id: `sb_${randomBytes(16).toString("hex")}`,
      generation: `gen_${randomBytes(16).toString("hex")}`,
      name: "Recovery",
      version: "self-hosted/v0.8.3",
      api_hostname: "api.invalid",
      studio_hostname: "studio.invalid",
      settings_json: "{}",
      encrypted_secrets: "",
      status: "stopped",
      database_port: null,
      error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const runtime = new SupabaseRuntime(config),
      volume = supabaseNames(instance).volume("functions"),
      jobId = `sbj_${randomBytes(16).toString("hex")}`;
    const edit = async (script: string) =>
      runCommand("docker", [
        "run",
        "--rm",
        "--network",
        "none",
        "--cap-drop",
        "ALL",
        "--mount",
        `type=volume,source=${volume},target=/functions`,
        "-e",
        `STAGED_NAME=.${jobId}.tmp`,
        nodeImage,
        "node",
        "-e",
        script,
      ]);
    try {
      await runtime.ensureTestNetworks(instance);
      for (const network of [
        supabaseNames(instance).backend,
        supabaseNames(instance).frontend,
      ])
        expect(
          (
            await runCommand("docker", [
              "network",
              "inspect",
              "--format",
              "{{.Internal}}",
              network,
            ])
          ).stdout.trim(),
        ).toBe("true");
      await runtime.ensureVolumes(instance);
      await edit(
        "const fs=require('fs');fs.mkdirSync('/functions/recovery-probe');fs.writeFileSync('/functions/recovery-probe/'+process.env.STAGED_NAME,'incomplete');",
      );
      const source = "Deno.serve(()=>new Response('recovered'));";
      await runtime.writeFunction(instance, "recovery-probe", source, jobId);
      expect(
        (
          await edit(
            "console.log(require('fs').readFileSync('/functions/recovery-probe/index.ts','utf8'))",
          )
        ).stdout,
      ).toBe(source);
      await edit(
        "const fs=require('fs');fs.writeFileSync('/functions/sentinel','untouched');fs.unlinkSync('/functions/recovery-probe/index.ts');fs.symlinkSync('../sentinel','/functions/recovery-probe/index.ts');",
      );
      await expect(
        runtime.writeFunction(
          instance,
          "recovery-probe",
          "replacement",
          `sbj_${randomBytes(16).toString("hex")}`,
        ),
      ).rejects.toThrow();
      expect(
        (
          await edit(
            "console.log(require('fs').readFileSync('/functions/sentinel','utf8'))",
          )
        ).stdout,
      ).toBe("untouched");
    } finally {
      await runtime.discardVolumes(instance);
      await runtime.discardNetworks(instance);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
  60000,
);

it.runIf(process.env.SHELTER_TEST_SUPABASE_DOCKER === "1")(
  "starts an isolated recovery stack without requiring a published database port",
  async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "shelter-isolated-recovery-"),
    );
    const config = loadConfig({
      NODE_ENV: "test",
      DATA_DIR: directory,
      APP_SECRET: randomBytes(32).toString("hex"),
    });
    const instance: SupabaseInstance = {
      id: `sb_${randomBytes(16).toString("hex")}`,
      generation: `gen_${randomBytes(16).toString("hex")}`,
      name: "Isolated recovery",
      version: "self-hosted/v0.8.3",
      api_hostname: "api.recovery.invalid",
      studio_hostname: "studio.recovery.invalid",
      settings_json: JSON.stringify({
        siteUrl: "https://app.recovery.invalid",
        redirectUrls: [],
        functionsEnabled: false,
      }),
      encrypted_secrets: "",
      status: "stopped",
      database_port: null,
      error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const runtime = new SupabaseRuntime(config),
      secrets: SupabaseSecrets = createSupabaseSecrets();
    // Recovery must also work for archives created before publishable keys.
    delete secrets.publishableKey;
    delete secrets.gatewaySecretKey;
    try {
      await runtime.startIsolated(instance, secrets);
      expect(await runtime.inventory(instance)).toMatchObject({postgres:17,users:0,tables:0,objects:0});
      expect(await runtime.verifyIsolatedData(instance,secrets)).toMatchObject({auth:true,storage:true,database:true,restoredFile:false});
      expect((await runtime.verifyIsolatedData(instance,secrets)).restoredFile).toBe(true);
      expect(
        (
          await runtime.request(instance, {
            url: "http://auth:9999/health",
            token: secrets.anonKey,
          })
        ).status,
      ).toBe(200);
      for (const network of [
        supabaseNames(instance).backend,
        supabaseNames(instance).frontend,
      ])
        expect(
          (
            await runCommand("docker", [
              "network",
              "inspect",
              "--format",
              "{{.Internal}}",
              network,
            ])
          ).stdout.trim(),
        ).toBe("true");
      const db = await runtime.inspect(instance, "db");
      expect(
        Object.values(db!.NetworkSettings.Ports).flat().filter(Boolean),
      ).toEqual([]);
    } finally {
      await runtime.stop(instance, true);
      await runtime.discardVolumes(instance);
      await runtime.discardNetworks(instance);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
  300000,
);
