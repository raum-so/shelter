import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../apps/server/dist/app.js";
import { loadConfig } from "../../apps/server/dist/config.js";
import { Database } from "../../apps/server/dist/lib/database.js";

// The ephemeral admin stays in the test process. Only the single-use
// device flow crosses into the MCP subprocess or the Codex test profile.
export async function testPanel(t) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "shelter-e2e-")));
  let app;
  t.after(async () => {
    try {
      await app?.close();
    } finally {
      // Codex can finish removing its temporary marketplace clone just after exit.
      await rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  });
  const password = randomBytes(32).toString("base64url");
  const config = loadConfig({
    NODE_ENV: "test", WEB_DIST: join(temp, "empty"), DATA_DIR: join(temp, "data"), LOG_LEVEL: "silent",
    ADMIN_EMAIL: "test@example.org", ADMIN_PASSWORD: password, APP_SECRET: randomBytes(32).toString("hex")
  });
  const db = new Database(config);
  app = await createApp(config, db);
  const serverUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: config.ADMIN_EMAIL, password } });
  assert.equal(login.statusCode, 200);
  const headers = { cookie: login.cookies.map(c => c.name + "=" + c.value).join("; "), "x-csrf-token": login.json().csrfToken };
  const pair = async (message, grant) => {
    assert.ok(message.includes(serverUrl + "/settings/api?agent=pair"));
    const deviceCode = message.match(/\b[A-F0-9]{10}\b/)?.[0];
    assert.ok(deviceCode);
    const response = await app.inject({ method: "POST", url: "/api/settings/api-tokens", headers, payload: {
      access: "agent", name: "Codex", currentPassword: password, deviceCode, ...grant
    } });
    assert.equal(response.statusCode, 201);
    assert.equal("secret" in response.json(), false);
    return response.json().apiToken.id;
  };
  return { app, temp, config, db, serverUrl, headers, pair };
}
