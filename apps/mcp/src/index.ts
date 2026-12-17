#!/usr/bin/env node
import { once } from "node:events";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { deleteConfig, normalizeServerUrl, writeConfig } from "@shelter/client/config";
import { pairDevice } from "@shelter/client/device";
import { agentPaths, connect, localCredentials } from "./security.js";
import { createShelterServer, version } from "./server.js";
import { gateway } from "./http.js";

async function start() {
  const { positionals, values } = parseArgs({
    options: { version: { type: "boolean" }, help: { type: "boolean" }, "read-only": { type: "boolean" },
      server: { type: "string" }, port: { type: "string" }, origin: { type: "string" }, "allow-writes": { type: "boolean" } },
    allowPositionals: true
  });
  const [mode = "stdio"] = positionals;
  if (values.version) return console.log(version);
  if (values.help) return console.log(`Shelter MCP ${version}
shelter-mcp [stdio] [--read-only]
shelter-mcp login --server <https-origin>
shelter-mcp logout
shelter-mcp serve --origin <public-https-origin> [--port 7081] [--allow-writes]`);
  if (positionals.length > 1 || (values["read-only"] && values["allow-writes"])) throw new Error();
  if (mode === "login" && values.server && process.stderr.isTTY) {
    const serverUrl = normalizeServerUrl(values.server);
    const token = await pairDevice(serverUrl, async ({ verificationUrl, code }) => {
      process.stderr.write(`Open ${verificationUrl} and enter ${code}. Only link a device you control.\n`);
      return true;
    });
    await connect({ serverUrl, token });
    await writeConfig({ serverUrl, token }, agentPaths());
    process.stderr.write(`Connected to ${serverUrl}.\n`);
    return;
  }
  if (mode === "logout") {
    await deleteConfig(agentPaths());
    process.stderr.write("Local agent login removed. CLI credentials and environment overrides are unchanged.\n");
    return;
  }
  if (mode === "serve" && values.origin && process.env.SHELTER_MCP_GATEWAY_TOKEN) {
    const port = Number(values.port ?? "7081");
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    const credentials = await localCredentials();
    const { identity } = await connect(credentials);
    if (identity.legacyRead) throw new Error();
    const http = gateway(values.origin, process.env.SHELTER_MCP_GATEWAY_TOKEN, credentials, values["allow-writes"]);
    http.listen(port, "127.0.0.1");
    await once(http, "listening");
    return;
  }
  if (mode !== "stdio") throw new Error();
  const server = createShelterServer({ readOnly: Boolean(values["read-only"]) });
  await server.connect(new StdioServerTransport());
}

start().catch(() => {
  process.stderr.write("Shelter MCP could not start. Check --help, credentials, server URL and terminal access.\n");
  process.exitCode = 1;
});
