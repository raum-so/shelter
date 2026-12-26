import { build } from "esbuild";
import { join, resolve } from "node:path";
import { appendFile, chmod, readFile } from "node:fs/promises";

const { version } = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
const { metafile } = await build({
  metafile: true,
  entryPoints: ["src/index.ts"],
  bundle: true,
  // MCP Apps must render offline, including inside the standalone Codex plugin.
  loader: { ".png": "dataurl", ".woff2": "dataurl" },
  format: "esm",
  platform: "node",
  target: "node24",
  outfile: "dist/index.js",
  sourcemap: "external",
  legalComments: "linked",
  define: { SHELTER_MCP_VERSION: JSON.stringify(version) },
  banner: { js: 'import {createRequire as __shelterRequire} from "node:module"; const require=__shelterRequire(import.meta.url);' }
});
// esbuild keeps marked comments only. Include the licenses of every
// third-party package that actually contributes bytes to the executable.
const packages = new Set();
for (const [file, { bytesInOutput }] of Object.entries(metafile.outputs["dist/index.js"].inputs)) {
  const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file);
  if (bytesInOutput && match) packages.add(resolve(match[1]));
}
const notices = await Promise.all([...packages].map(async directory => {
  const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
  const license = await readFile(join(directory, manifest.name === "ignore" ? "LICENSE-MIT" : "LICENSE"), "utf8");
  return `${manifest.name} ${manifest.version}\n${license.trim()}\n`;
}));
if (!notices.length) throw new Error("Missing bundled dependency licenses.");
await appendFile("dist/index.js.LEGAL.txt", "\n" + notices.sort().join("\n"));
await chmod("dist/index.js", 0o755);
