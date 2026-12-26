import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileFacts, matchProjects, repositoryKey, rootPath, saveLink } from "../src/workspace.js";

const origin = "https://panel.example.org";
const remote = "https://github.com/example/example.git";
const project = { id: "prj_one", repositoryUrl: remote, repositoryBranch: "main", rootDirectory: "apps/a" };
const other = { ...project, id: "prj_two", rootDirectory: "apps/b" };
let base: string;
let root: string;
let directory: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "shelter-workspace-")));
  root = join(base, "repo");
  directory = join(base, "config");
  await mkdir(root);
});
afterEach(() => rm(base, { recursive: true, force: true }));

describe("repository identity and manifest analysis", () => {
  it("normalizes GitHub SSH and HTTPS remotes without leaking credentials or treating unrelated origins as equal", () => {
    const key = "github.com/example/example";
    expect(repositoryKey("git@GitHub.com:Example/Example.git")).toBe(key);
    expect(repositoryKey("ssh://git@github.com:22/example/example.git")).toBe(key);
    expect(repositoryKey("https://x:" + randomBytes(10).toString("hex") + "@github.com/Example/Example")).toBe(key);
    expect(repositoryKey("https://git.example.com/Org/Repo")).toBe("git.example.com/Org/Repo");
    for (const url of ["https://github.com:22/example/example", remote + "#version", "file:///repo/name", "http://host/example/git", "/x"]) {
      expect(repositoryKey(url)).toBeNull();
    }
    for (const path of ["..", "x/../y", "/x", "x\\y", "./apps"]) expect(rootPath.safeParse(path).success).toBe(false);
  });

  it("uses real Git metadata, requires a root for ambiguity and preserves origin-scoped links outside the repo", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "--initial-branch=main");
    git("remote", "add", "origin", "git@github.com:Example/Example.git");
    const find = (input = {}, url = origin) => matchProjects([project, other], url, root, input, directory);
    expect(await find()).toMatchObject({ status: "ambiguous", project: null, branch: "main" });
    expect(await find({ rootDirectory: "apps/b" })).toMatchObject({ status: "matched", project: other });
    expect(await find({ branch: "release" })).toMatchObject({ status: "mismatch", project: null });
    await saveLink(root, origin, project.id, directory);
    expect(await find()).toMatchObject({ status: "matched", project, source: "local" });
    expect(await find({}, "https://other.example.org")).toMatchObject({ status: "ambiguous" });
    expect(await find({ repository: "https://other.example.org/org/repo" })).toMatchObject({ status: "mismatch" });
    expect(await find({ repository: "file:///repo" })).toMatchObject({ status: "mismatch" });
    const [file] = await readdir(join(directory, "links"));
    if (process.platform !== "win32") expect((await stat(join(directory, "links", file!))).mode & 0o777).toBe(0o600);
    expect(await readdir(root)).toEqual([".git"]);
  });

  it("does not claim a match when Git metadata was truncated", async () => {
    execFileSync("git", ["init","--initial-branch=main"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["remote","add","origin","https://example.org/org/" + "a".repeat(5200)], { cwd: root, stdio: "ignore" });
    await saveLink(root, origin, project.id, directory);
    await expect(matchProjects([project], origin, root, {}, directory)).rejects.toMatchObject({
      code: "GIT_UNAVAILABLE",
      message: expect.not.stringContaining("example.org")
    });
  });

  it("accepts a trusted local link to an uploaded source in a Git checkout without claiming to deploy its remote", async () => {
    const uploaded = { id: "prj_upload", sourceType: "upload", rootDirectory: "." };
    execFileSync("git", ["init","--initial-branch=main"], { cwd: root, stdio: "ignore" });
    execFileSync("git", ["remote","add","origin",remote], { cwd: root, stdio: "ignore" });
    const find = (input = {}) => matchProjects([uploaded], origin, root, input, directory);
    await mkdir(join(root, ".shelter"));
    await writeFile(join(root, ".shelter/project.json"), JSON.stringify({ version: 1, projectId: uploaded.id }));
    expect(await find()).toMatchObject({ status: "mismatch", project: null });
    await saveLink(root, origin, uploaded.id, directory);
    expect(await find()).toMatchObject({ status: "matched", source: "local", project: uploaded });
    for (const input of [{ branch: "main" }, { repository: remote }, { rootDirectory: "other" }]) {
      expect(await find(input)).toMatchObject({ status: "mismatch", project: null });
    }
  });

  it("does not accept stale, symlinked or origin-setting repository declarations", async () => {
    const find = () => matchProjects([project], origin, root, {}, directory);
    await mkdir(join(root, ".shelter"));
    const path = join(root, ".shelter", "project.json");
    await writeFile(path, JSON.stringify({ version: 1, projectId: other.id }));
    expect(await find()).toMatchObject({ status: "stale", project: null });
    await writeFile(path, JSON.stringify({ version: 1, projectId: project.id, serverUrl: "https://other.example.com" }));
    await expect(find()).rejects.toMatchObject({ code: "INVALID_MAPPING" });
    await rm(path);
    const external = join(base, "outside.json");
    await writeFile(external, JSON.stringify({ version: 1, projectId: project.id }));
    await symlink(external, path);
    await expect(find()).rejects.toMatchObject({ code: "INVALID_MAPPING" });
  });

  it("sends only allowlisted facts and key names and never follows hardlinks or symlinks", async () => {
    const privateData = randomBytes(16).toString("base64url");
    await writeFile(join(root, "package.json"), JSON.stringify({ name: privateData, scripts: { build: privateData },
      dependencies: { next: "^15.0.0", express: privateData, anything: "file://" + privateData }, privateData }));
    await writeFile(join(root, "next.config.mjs"), `export default { output: "export", value: "${privateData}" }`);
    await writeFile(join(root, ".env.example"), "SAMPLE=" + privateData + "\nexport SECOND=ignored\n");
    await writeFile(join(root, "app.ts"), privateData);
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "node_modules", "package.json"), "{}");
    const outside = join(base, "outside");
    await writeFile(outside, privateData);
    await symlink(outside, join(root, ".env"));
    await symlink(outside, join(root, "vite.config.ts"));
    await link(outside, join(root, ".env.local.sample"));
    await symlink(base, join(root, "cycle"), "dir");
    const facts = await fileFacts(root);
    expect(facts.truncated).toBe(true);
    expect(facts.files.map(row => row.path).sort()).toEqual([".env.example","next.config.mjs","package.json"]);
    expect(facts.files.find(row => row.path === ".env.example")?.content).toBe("SAMPLE=\nSECOND=");
    expect(facts.files.find(row => row.path === "next.config.mjs")?.content).toContain('output: "export"');
    expect(JSON.stringify(facts).includes(privateData)).toBe(false);
    expect(JSON.parse(facts.files.find(row => row.path === "package.json")!.content!))
      .toEqual({ scripts: { build: "present" }, dependencies: { next: "^15.0.0", express: "*" } });
  });

  it("bounds bytes and depth while retaining safe literal output directories", async () => {
    await writeFile(join(root, "vite.config.ts"), 'export default { build: { outDir: "public/site" } }');
    await writeFile(join(root, "package.json"), " ".repeat(65_537));
    const deep = join(root, ...Array(12).fill("a"));
    await mkdir(deep, { recursive: true });
    await writeFile(join(deep, "Dockerfile"), "");
    expect(await fileFacts(root)).toEqual({ files: [{ path: "vite.config.ts",
      content: 'export default { build: { outDir: "public/site" } }' }], truncated: true });
  });
});
