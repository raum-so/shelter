import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { zipSync } from "fflate";

export async function buildMarketplace(root, version) {
  const marketplace = join(root, "dist/marketplace");
  const read = file => readFile(join(root, file), "utf8");
  const bundle = await read("apps/mcp/dist/index.js");
  // The offline marketplace must work without npm, npx or a globally installed
  // binary. Copy only declared resources, never a user's config or dependencies.
  const paths = [".agents/plugins/marketplace.json", "plugins/shelter/assets/icon.png", "LICENSE",
    ...["setup","deploy","debug","manage"].map(skill => `plugins/shelter/skills/shelter-${skill}/SKILL.md`)];
  const files = Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(join(root, path))])));
  const metadata = JSON.parse(await read("plugins/shelter/plugin.json"));
  metadata.version = version;
  const mcp = JSON.parse(await read("plugins/shelter/mcp.json"));
  mcp.mcpServers.shelter = { type: "stdio", command: "node", args: ["${PLUGIN_ROOT}/bin/shelter.mjs", "stdio"] };
  files["plugins/shelter/plugin.json"] = Buffer.from(JSON.stringify(metadata, null, 2) + "\n");
  files["plugins/shelter/mcp.json"] = Buffer.from(JSON.stringify(mcp, null, 2) + "\n");
  files["plugins/shelter/bin/shelter.mjs"] = Buffer.from(bundle);
  files["plugins/shelter/bin/index.js.LEGAL.txt"] = await readFile(join(root, "apps/mcp/dist/index.js.LEGAL.txt"));
  files["plugins/shelter/LICENSE"] = files.LICENSE;
  files["README.md"] = Buffer.from(await read("plugins/shelter/README.md"));
  await rm(marketplace, { recursive: true, force: true });
  for (const [file, contents] of Object.entries(files)) {
    const path = join(marketplace, file);
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, contents);
  }
  // ZIP stores local wall-clock fields without a timezone. Use the same
  // calendar time everywhere so desktop and container builds hash identically.
  const zip = zipSync(files, { level: 8, mtime: new Date(2020, 0, 1) });
  await mkdir(join(root, "apps/server/dist"), { recursive: true });
  await writeFile(join(root, "apps/server/dist/shelter-codex.zip"), zip);
  return zip;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(import.meta.dirname, "..");
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  await buildMarketplace(root, version);
}
