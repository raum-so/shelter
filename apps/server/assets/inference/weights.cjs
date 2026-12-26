// Runs in a disposable, unprivileged helper. Only the download stage has egress.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { pipeline } = require("node:stream/promises");

function trusted(value) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !(
      url.hostname === "huggingface.co" ||
      url.hostname === "cdn-lfs.huggingface.co" ||
      /^(?:[a-z0-9-]+\.)*(?:cdn|cdn-lfs|xethub)\.hf\.co$/.test(url.hostname)
    )
  )
    throw new Error();
  return url;
}
async function download(input) {
  let url = trusted(input);
  const signal = AbortSignal.timeout(900000);
  for (let hop = 0; hop < 6; hop++) {
    const response = await fetch(url, { signal, redirect: "manual", credentials: "omit" });
    if (response.status === 200 && response.body) return response.body;
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.get("location"))
      throw new Error();
    url = trusted(new URL(response.headers.get("location"), url));
  }
  throw new Error();
}

function rejectFile(code = 43) {
  throw Object.assign(new Error(), { exitCode: code });
}

// Reject extra entries and links before reading any potentially large file.
// The verified catalog allows one level of subdirectories for Laya.
function checkContents(allowed, prefix = "") {
  const dir = fs.opendirSync(path.join("/weights", prefix));
  try {
    let entry;
    while ((entry = dir.readSync())) {
      const file = prefix + entry.name;
      if (!prefix && entry.isDirectory() && [...allowed].some((name) => name.startsWith(file + "/"))) {
        checkContents(allowed, file + "/");
      } else if (!entry.isFile() || !allowed.has(file)) {
        rejectFile();
      }
    }
  } finally {
    dir.closeSync();
  }
}

async function run(spec, write) {
  const files = spec.files.map((meta) => ({
    ...meta,
    name: spec.task === "classify" ? meta.file.replace(/^multilingual\//, "") : "weights.gguf",
  }));
  const allowed = new Set();
  for (const { name } of files) {
    if (
      !/^[\w.-]+(\/[\w.-]+)?$/.test(name) ||
      name.split("/").includes(".") ||
      name.includes("..") ||
      allowed.has(name)
    )
      rejectFile();
    allowed.add(name);
  }
  if (!write) checkContents(allowed);
  let total = 0,
    reported = 0;
  for (const { file, size, sha256, name } of files) {
    const destination = path.join("/weights", name);
    const temporary = destination + ".part";
    if (write) {
      const { bavail, bsize } = fs.statfsSync("/weights");
      if (bavail * bsize < size + Number(process.env.RESERVE)) rejectFile(44);
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o755 });
    }
    const hash = crypto.createHash("sha256");
    let bytes = 0;
    async function* check(stream) {
      for await (const chunk of stream) {
        if (write && (bytes === 0 || (bytes % (8 * 1024 * 1024)) + chunk.byteLength >= 8 * 1024 * 1024)) {
          const { bavail, bsize } = fs.statfsSync("/weights");
          if (bavail * bsize < size - bytes + Number(process.env.RESERVE)) rejectFile(44);
        }
        bytes += chunk.byteLength;
        if (write) {
          total += chunk.byteLength;
          if (total - reported >= 8 * 1024 * 1024) {
            process.stdout.write(String(total) + "\n");
            reported = total;
          }
        }
        if (bytes > size) rejectFile();
        hash.update(chunk);
        yield chunk;
      }
    }
    if (write) {
      const input = await download(
        "https://huggingface.co/" + spec.repository + "/resolve/" + spec.revision + "/" + file,
      );
      await pipeline(input, check, fs.createWriteStream(temporary, { flags: "wx", mode: 0o644 }));
    } else {
      const stat = fs.lstatSync(destination);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size) rejectFile();
      for await (const _ of check(fs.createReadStream(destination, { highWaterMark: 1024 * 1024 }))) {
        /* verify in fixed memory */
      }
    }
    if (bytes !== size || hash.digest("hex") !== sha256) rejectFile();
    if (write) fs.renameSync(temporary, destination);
  }
  if (write) checkContents(allowed);
}
run(JSON.parse(process.env.SPEC), process.env.MODE === "download").catch((error) => {
  // Let pending I/O drain. The parent differentiates corrupt data, full
  // disks and abnormal process exits without reading exception details.
  process.exitCode =
    error.exitCode === 44 || error.code === "ENOSPC"
      ? 44
      : error.exitCode === 43 || (process.env.MODE === "verify" && error.code === "ENOENT")
        ? 43
        : 42;
});
