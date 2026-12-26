import { createHash } from "node:crypto";

// Shared by the bundled local MCP and the API. Only ordinary app sources
// belong here. A missing file requires review, never a broader fallback.
export const maxLocalBytes = 2 * 1024 * 1024;
export const maxLocalFiles = 128;
export interface LocalFile {
  path: string;
  data: string;
}
const privatePart =
  /(?:^|[-_.])(env|local|private|secrets?|credentials?|passwords?|tokens?|keystore|auth[-_]?keys?|id_rsa|id_ed25519|service[-_]?account|service[-_]?role|db[-_]?dump|backup|fixtures?|temp|tmp|logs?|__tests__|__pycache__|node_modules|vendor|coverage|dist|build|target|out|cache|generated)(?:[-_.]|$)/i;
export function localPathAllowed(path: string, directory = false) {
  const segments = path.split("/");
  if (
    !path ||
    path.length > 180 ||
    segments.length > 12 ||
    segments.some(
      (segment) =>
        !/^[a-zA-Z0-9_@+()[\]-][a-zA-Z0-9_@+.()[\]-]{0,95}$/.test(segment) ||
        segment.endsWith(".") ||
        /^(?:__proto__|constructor|prototype)$/i.test(segment) ||
        privatePart.test(segment),
    )
  )
    return false;
  return (
    directory ||
    /^(?:Dockerfile|package(?:-lock)?\.json|[\w-]+\.config\.json|tsconfig(?:\.[\w-]+)?\.json|yarn\.lock|pnpm-lock\.yaml|requirements\.txt|pyproject\.toml|[\w@+.()[\]-]+\.(?:[mc]?[jt]sx?|py|go|rs|astro|vue|svelte|html?|css|scss|less|svg|png|jpe?g|woff2?|webp|ico))$/i.test(
      segments.at(-1)!,
    )
  );
}
export function localContentAllowed(path: string, data: Buffer) {
  // A file extension alone cannot exempt text from local credential checks.
  // These signatures are a format filter, not an assurance about file contents.
  const ext = path.split(".").at(-1)?.toLowerCase();
  let binary = true;
  switch (ext) {
    case "png":
      if (data.length < 24 || data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return false;
      break;
    case "jpg":
    case "jpeg":
      if (data.length < 4 || data.subarray(0, 3).toString("hex") !== "ffd8ff") return false;
      break;
    case "webp":
      if (
        data.length < 16 ||
        data.toString("latin1", 0, 4) !== "RIFF" ||
        data.toString("latin1", 8, 12) !== "WEBP"
      )
        return false;
      break;
    case "woff":
    case "woff2":
      if (data.length < 44 || data.toString("latin1", 0, 4) !== (ext === "woff" ? "wOFF" : "wOF2"))
        return false;
      break;
    case "ico":
      if (data.length < 22 || data.readUInt32LE(0) !== 65536 || !data.readUInt16LE(4)) return false;
      break;
    default:
      binary = false;
  }
  const text = data.toString(binary ? "latin1" : "utf8");
  if (!binary && (data.includes(0) || text.includes("\ufffd"))) return false;
  // Split userinfo at the first colon so later colons cannot trigger repeated rescans.
  return !/(?:-----BEGIN [^-\n]*PRIVATE KEY|shelter_pat_|github_pat_|sb_secret_[\w-]{12,}|hf_[a-z\d]{28,}|gh[pousr]_[a-z\d]{20}|sk-[\w-]{24}|AKIA[A-Z\d]{16}|eyJ[\w-]{12,}\.eyJ[\w-]{12,}|:\/\/[^/:\s]*:[^/\s]+@|(?:api[_-]?key|token|password|secret|authorization)["']?\s*[:=]\s*["'][^"'\n]{8})/i.test(
    text,
  );
}
export function localManifest(files: LocalFile[]) {
  const digest = createHash("sha256");
  let size = 0;
  let previous = "";
  for (const file of files) {
    const bytes = Buffer.from(file.data, "base64");
    size += bytes.length;
    const key = file.path.toLowerCase();
    if (
      previous >= key ||
      files.length > maxLocalFiles ||
      size > maxLocalBytes ||
      !localPathAllowed(file.path) ||
      bytes.toString("base64") !== file.data ||
      !localContentAllowed(file.path, bytes)
    )
      throw new Error("Unsupported local source");
    digest.update(JSON.stringify([file.path, file.data])).update("\n");
    previous = key;
  }
  if (!files.length || !size) throw new Error("Empty local source");
  return { fileCount: files.length, size, manifest: digest.digest("base64url") };
}
