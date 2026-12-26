import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse } from "node:path";
import ignore from "ignore";
import {
  localContentAllowed,
  localManifest,
  localPathAllowed,
  maxLocalBytes,
  maxLocalFiles,
  type LocalFile,
} from "../../server/src/lib/local-publish.js";
import { ToolError } from "./security.js";

export async function collectLocalSource(workspace: string) {
  const root = await realpath(workspace);
  if (parse(root).root === root || root === homedir() || root !== workspace || /[\p{C}]/u.test(root))
    throw new ToolError("INVALID_WORKSPACE", "Choose an individual project folder.");
  let visited = 0,
    size = 0,
    excluded = 0;
  const files: LocalFile[] = [];
  const invalid = () =>
    new ToolError("SOURCE_CHANGED", "Check for links, special files or changed content, then preview again.");
  const large = () =>
    new ToolError("SOURCE_LIMIT", "Use an individual app with at most 128 files and 2 MiB of source.");
  async function read(path: string, max: number) {
    if ((await realpath(path)) !== path) throw invalid();
    const st = await lstat(path);
    if (!st.isFile() || st.nlink !== 1) throw invalid();
    if (st.size > max) throw large();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const current = await file.stat();
      if (
        !current.isFile() ||
        current.ino !== st.ino ||
        current.dev !== st.dev ||
        current.nlink !== 1 ||
        current.size !== st.size ||
        (await realpath(path)) !== path
      )
        throw invalid();
      const data = Buffer.alloc(st.size + 1);
      const { bytesRead } = await file.read(data, 0, data.length, 0);
      if (bytesRead !== st.size || (await file.stat()).mtimeMs !== st.mtimeMs) throw invalid();
      return data.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }
  type Rule = (path: string) => boolean;
  async function visit(dir: string, relative: string, parents: Rule[]) {
    if ((await realpath(dir)) !== dir) throw invalid();
    const ignores = ignore.default();
    for (const name of [".gitignore", ".shelterignore"]) {
      try {
        ignores.add((await read(join(dir, name), 32768)).toString("utf8"));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    }
    const rules = [...parents, (path: string) => ignores.ignores(path.slice(relative.length))];
    for await (const entry of await opendir(dir)) {
      if (++visited > 6000) throw large();
      const path = relative + entry.name;
      if (
        !localPathAllowed(path, entry.isDirectory()) ||
        entry.isSymbolicLink() ||
        rules.some((rule) => rule(path + (entry.isDirectory() ? "/" : "")))
      ) {
        excluded++;
        continue;
      }
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) await visit(absolute, path + "/", rules);
      else if (entry.isFile()) {
        if (files.length >= maxLocalFiles) throw large();
        const data = await read(absolute, maxLocalBytes - size);
        if (!localContentAllowed(path, data))
          throw new ToolError(
            "PRIVATE_SOURCE",
            "Potential credentials or unsupported data detected. Exclude private files with .shelterignore and preview again.",
          );
        size += data.length;
        files.push({ path, data: data.toString("base64") });
      } else throw invalid();
    }
  }
  try {
    await visit(root, "", []);
    files.sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : 1));
    const summary = localManifest(files);
    return { files, preview: { ...summary, excluded, paths: files.map((f) => f.path) } };
  } catch (e) {
    if (e instanceof ToolError) throw e;
    throw invalid();
  }
}
