import { envKey, projectId } from "../../server/src/lib/agent-outcome.js";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, mkdir, rename, realpath, unlink, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { configPaths } from "@shelter/client/config";
import { z } from "zod";
import { ToolError } from "./security.js";

export { envKey, projectId };
export const rootPath = z.string().max(240).regex(/^(?:\.|[\w@.-]+(?:\/[\w@.-]+)*)$/)
  .refine(path => path === "." || !path.split("/").some(part => part === ".." || part === "."));
const mapping = z.strictObject({ version: z.literal(1), projectId, rootDirectory: rootPath.optional() });
const gitExec = promisify(execFile);

async function git(cwd: string, ...args: string[]) {
  try {
    const { stdout } = await gitExec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd, timeout: 10_000, maxBuffer: 4096, windowsHide: true
    });
    return stdout.trim();
  } catch (error) {
    // An unborn HEAD or a missing origin is expected. A timeout, a killed
    // process or truncated metadata must never turn a conflicting link into
    // a match. Keep stderr and the local URL out of the tool response.
    const failure = error as { code?: string | number; signal?: string; killed?: boolean };
    if (!failure.signal && !failure.killed &&
        (failure.code === 1 || failure.code === 128 || failure.code === "ENOENT")) return undefined;
    throw new ToolError("GIT_UNAVAILABLE", "Could not read local Git information. Retry before choosing a project.");
  }
}

// Compare canonical host/path pairs without ever forwarding a local remote URL.
export function repositoryKey(value?: string | null) {
  if (!value || /[\s\\?#]/.test(value)) return null;
  try {
    const url = new URL(value.replace(/^git@([^:]+):/, "ssh://git@$1/"));
    if (!["https:", "ssh:"].includes(url.protocol) || url.port && !(url.protocol === "ssh:" && url.port === "22")) return null;
    const path = url.pathname.replace(/\/$/, "").replace(/\.git$/i, "");
    if (!/^\/[\w.-]+(?:\/[\w.-]+)+$/.test(path)) return null;
    const host = url.hostname.toLowerCase();
    return host + (host === "github.com" ? path.toLowerCase() : path);
  } catch {
    return null;
  }
}

async function smallFile(root: string, path: string, limit: number) {
  const full = join(root, path);
  if (await realpath(full) !== full) throw new ToolError("UNSAFE_PATH", "Symbolic links are not allowed.");
  const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) return undefined;
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > limit) return undefined;
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally { await file.close(); }
}

function linkPath(root: string, serverUrl: string) {
  return createHash("sha256").update(serverUrl).update("\0").update(root).digest("hex") + ".json";
}

export async function saveLink(workspace: string, serverUrl: string, id: string, directory = configPaths().directory) {
  const root = await realpath(workspace);
  const links = join(directory, "links");
  await mkdir(links, { recursive: true, mode: 0o700 });
  const temp = join(links, randomBytes(16).toString("hex"));
  try {
    await writeFile(temp, JSON.stringify(mapping.parse({ version: 1, projectId: id })), { flag: "wx", mode: 0o600 });
    await rename(temp, join(links, linkPath(root, serverUrl)));
  } finally { await unlink(temp).catch(() => undefined); }
}

async function readLink(root: string, path: string) {
  try {
    const raw = await smallFile(await realpath(root), path, 2048);
    if (!raw) throw new Error();
    return mapping.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new ToolError("INVALID_MAPPING", "Check the local Shelter mapping. Only version, projectId and rootDirectory are allowed.");
  }
}

type Candidate = {
  id: string; sourceType?: string | null | undefined; repositoryUrl?: string | null | undefined; repositoryBranch?: string | null | undefined;
  githubRepositoryFullName?: string | null | undefined; rootDirectory?: string | undefined;
};

export async function matchProjects<T extends Candidate>(
  projects: T[], serverUrl: string, workspace: string | undefined,
  input: { repository?: string | undefined; branch?: string | undefined; rootDirectory?: string | undefined },
  directory = configPaths().directory
) {
  const cwd = workspace && await realpath(workspace);
  const local = cwd ? await readLink(join(directory, "links"), linkPath(cwd, serverUrl)) : undefined;
  const link = local ?? (cwd ? await readLink(cwd, ".shelter/project.json") : undefined);
  const [origin, branch, sha] = await Promise.all([
    input.repository ?? (cwd ? git(cwd, "config", "--local", "--no-includes", "--get", "remote.origin.url") : undefined),
    input.branch ?? (cwd ? git(cwd, "branch", "--show-current") : undefined),
    cwd ? git(cwd, "rev-parse", "--verify", "HEAD") : undefined
  ]);
  const key = repositoryKey(origin);
  const matches = (entry: Candidate) => Boolean(key && (repositoryKey(entry.repositoryUrl) === key ||
    (entry.githubRepositoryFullName && repositoryKey("https://github.com/" + entry.githubRepositoryFullName) === key)));
  const root = input.rootDirectory ?? link?.rootDirectory;
  const candidates = link ? projects.filter(project => project.id === link.projectId) : projects.filter(matches);
  const exact = candidates.filter(project => {
    if (root && project.rootDirectory !== root) return false;
    // A manually linked upload has no remote or branch to compare with Git.
    if (local && project.sourceType === "upload") return !input.repository && !input.branch;
    return (!branch || project.repositoryBranch === branch) && (!origin || matches(project));
  });
  const status = exact.length === 1 ? "matched" : exact.length > 1 ? "ambiguous"
    : candidates.length ? "mismatch" : link ? "stale" : "not_found";
  return { status, source: local ? "local" : link ? "repository-file" : "git", branch,
    commit: sha && /^[a-f0-9]{40,64}$/.test(sha) ? sha : undefined,
    project: status === "matched" ? exact[0] : null, candidates: status === "matched" ? [] : candidates };
}

const ignore = new Set(["node_modules","dist","build","out","vendor","coverage","target","__tests__","fixtures"]);
const example = /^\.env(?:\.[a-z0-9_-]+)*\.(?:example|sample)$/i;
const manifest = /^(?:package\.json|package-lock\.json|pnpm-workspace\.yaml|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Dockerfile|index\.html|(?:next|astro|vite)\.config\.[cm]?[jt]sx?)$/;
const configFile = /^(?:next|astro|vite)\.config\.(?:js|cjs|mjs|ts|jsx|tsx)$/;
const frameworkDeps = new Set(["vite","next","astro","@astrojs/node","react","react-dom","react-scripts","express","fastify","typescript","nuxt","vue","svelte"]);

// Only a reduced dependency inventory and the presence of scripts leave the
// machine. Actual script commands, registry URLs and example values stay local.
export function manifestSummary(raw: string) {
  const pkg = z.object({
    packageManager: z.string().optional(), scripts: z.record(z.string(), z.unknown()).optional(),
    dependencies: z.record(z.string(), z.unknown()).optional(), devDependencies: z.record(z.string(), z.unknown()).optional(),
    workspaces: z.unknown().optional()
  }).parse(JSON.parse(raw));
  const dependencies = Object.fromEntries(Object.entries({ ...pkg.devDependencies, ...pkg.dependencies })
    .filter(([name]) => frameworkDeps.has(name)).map(([name, version]) =>
      [name, typeof version === "string" && /^[~^<>=\d.x* -]{1,32}$/.test(version) ? version : "*"]));
  const scripts = Object.fromEntries(["build","start","dev"].filter(key => typeof pkg.scripts?.[key] === "string")
    .map(key => [key, "present"]));
  const packageManager = /^(npm|pnpm|yarn|bun)@[\d.]+/.exec(pkg.packageManager ?? "")?.[0];
  return JSON.stringify({ dependencies, scripts, packageManager, ...(pkg.workspaces ? { workspaces: ["*"] } : {}) });
}

// Reconstruct only literal output hints. Do not execute arbitrary config
// modules or forward imports, callbacks, plugins or other configuration.
function outputHints(name: string, raw: string) {
  const output = /\boutput\s*:\s*["'](export|server|hybrid|static)["']/.exec(raw)?.[1];
  const directory = /\boutDir\s*:\s*["'](?:\.\/)?([\w./-]{1,160})["']/.exec(raw)?.[1];
  const outDir = directory && rootPath.safeParse(directory).success ? directory : undefined;
  if (name.startsWith("next.")) return output === "export" ? 'export default { output: "export" }' : "";
  if (name.startsWith("vite.")) return outDir ? `export default { build: { outDir: "${outDir}" } }` : "";
  const properties = [output && `output: "${output}"`, outDir && `outDir: "${outDir}"`];
  const standalone = /from\s*["']@astrojs\/node["']/.test(raw) && /\bmode\s*:\s*["']standalone["']/.test(raw);
  if (standalone) properties.push('adapter: node({ mode: "standalone" })');
  return (standalone ? 'import node from "@astrojs/node";\n' : "") + `export default { ${properties.filter(Boolean).join(", ")} }`;
}

export async function fileFacts(workspace: string) {
  const root = await realpath(workspace);
  const files: { path: string; content?: string }[] = [];
  let visited = 0;
  let bytes = 0;
  let truncated = false;
  async function visit(dir: string, depth: number) {
    if (depth > 10 || await realpath(dir) !== dir) { truncated = true; return; }
    for await (const entry of await opendir(dir)) {
      if (++visited > 10_000 || files.length >= 1000 || bytes > 512 * 1024) { truncated = true; break; }
      const { name } = entry;
      if (ignore.has(name) || name.startsWith(".") && !example.test(name)) continue;
      const full = join(dir, name);
      const path = relative(root, full).split(sep).join("/");
      if (path.length > 240 || /[\\\p{C}]/u.test(path) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { if (!example.test(name)) await visit(full, depth + 1); continue; }
      if (!entry.isFile() || !(manifest.test(name) || example.test(name))) continue;
      let content: string | undefined;
      if (name === "package.json" || example.test(name) || configFile.test(name)) {
        const raw = await smallFile(root, path, 65536);
        if (raw === undefined) { truncated = true; continue; }
        if (name === "package.json") {
          try { content = manifestSummary(raw); } catch { truncated = true; continue; }
        } else if (configFile.test(name)) content = outputHints(name, raw);
        else content = [...raw.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]{0,99})\s*=/gm)]
          .map(match => match[1] + "=").join("\n");
        bytes += Buffer.byteLength(content);
        if (bytes > 512 * 1024) { truncated = true; break; }
      }
      files.push({ path, ...(content === undefined ? {} : { content }) });
    }
  }
  if (!(await lstat(root)).isDirectory()) throw new ToolError("NO_WORKSPACE", "Choose a project directory.");
  await visit(root, 0);
  return { files, truncated };
}
