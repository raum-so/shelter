import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildMarketplace } from "./build-marketplace.mjs";
import { readConsistentRepositoryVersion } from "./lib/development-policy.mjs";

const root = resolve(import.meta.dirname, "..");
const read = file => readFile(join(root, file), "utf8");
const version = readConsistentRepositoryVersion(await read("package.json"), await read("package-lock.json"), "repository");
const { name, description, license, homepage, repository, bugs, type, bin, engines } = JSON.parse(await read("apps/mcp/package.json"));
if (name !== "@shelter/mcp" || bin["shelter-mcp"] !== "dist/index.js") throw new Error("Unexpected MCP identity.");
const destination = join(root, "dist/mcp");
const stage = await mkdtemp(join(tmpdir(), "shelter-mcp-"));
const hash = data => "sha512-" + createHash("sha512").update(data).digest("base64");
const bundle = await read("apps/mcp/dist/index.js");
if (!bundle.startsWith("#!/usr/bin/env node") || execFileSync(process.execPath, ["apps/mcp/dist/index.js", "--version"],
  { cwd: root, encoding: "utf8" }).trim() !== version) throw new Error("Rebuild MCP for the current version.");

try {
  await mkdir(destination, { recursive: true });
  await mkdir(join(stage, "dist"));
  for (const file of ["index.js", "index.js.map", "index.js.LEGAL.txt"]) {
    await copyFile(join(root, "apps/mcp/dist", file), join(stage, "dist", file));
  }
  await chmod(join(stage, "dist/index.js"), 0o755);
  await copyFile(join(root, "apps/mcp/README.md"), join(stage, "README.md"));
  await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
  await writeFile(join(stage, "package.json"), JSON.stringify({
    name, version, description, license, homepage, repository, bugs, type, bin, engines,
    files: ["dist", "README.md", "LICENSE"], publishConfig: { access: "public", registry: "https://registry.npmjs.org/" }
  }, null, 2) + "\n");
  const [packed] = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts"], {
    cwd: stage, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"]
  }));
  if (packed.name !== name || packed.version !== version || !/^[a-z0-9.-]+\.tgz$/.test(packed.filename)) {
    throw new Error("Unexpected MCP package.");
  }
  const bytes = await readFile(join(stage, packed.filename));
  if (hash(bytes) !== packed.integrity) throw new Error("MCP integrity mismatch.");
  await writeFile(join(destination, "shelter-mcp.tgz"), bytes);

  const zip = await buildMarketplace(root, version);
  await writeFile(join(destination, "shelter-codex.zip"), zip);
  await writeFile(join(destination, "metadata.json"), JSON.stringify({
    name, version, integrity: packed.integrity, marketplaceIntegrity: hash(zip)
  }, null, 2) + "\n");
  console.log(`Packed ${name}@${version} and the offline Codex marketplace in ${destination}`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
