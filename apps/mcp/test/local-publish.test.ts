import { it, afterEach, expect } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync, linkSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { collectLocalSource } from "../src/local-publish.js";
import { localContentAllowed, localPathAllowed } from "../../server/src/lib/local-publish.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function folder() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "source-review-")));
  roots.push(root);
  writeFileSync(join(root, "index.html"), "<p>Shelter</p>");
  return root;
}
it("limits local review to eligible source and binds the content to the manifest", async () => {
  const root = folder();
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "index.ts"), "console.log(1)");
  writeFileSync(join(root, ".shelterignore"), "skip.js");
  writeFileSync(join(root, "src", ".gitignore"), "ignored.ts");
  writeFileSync(join(root, "src", "ignored.ts"), "ignored");
  writeFileSync(join(root, "skip.js"), "ignore");
  symlinkSync(join(root, "index.html"), join(root, "copy.html"));
  const { preview } = await collectLocalSource(root);
  expect(preview.paths).toEqual(["index.html", "src/index.ts"]);
  expect(JSON.stringify(preview)).not.toContain("console.log");
  writeFileSync(join(root, "src", "index.ts"), "console.log(2)");
  expect((await collectLocalSource(root)).preview.manifest).not.toBe(preview.manifest);
  for (const name of [
    "../out.js",
    "node_modules/app/lib.js",
    "/var/log/index.ts",
    "src/.env.local",
    "data/credentials.json",
    "key.pem",
    "secret.ts",
    "dist/app.js",
    "src/.shelter/foo.ts",
    "x\\y.ts",
    "settings.local.ts",
  ])
    expect(localPathAllowed(name)).toBe(false);
});
it("refuses hardlinks, oversized files and likely private content", async () => {
  const root = folder(),
    file = join(root, "index.js");
  linkSync(join(root, "index.html"), file);
  await expect(collectLocalSource(root)).rejects.toMatchObject({ code: "SOURCE_CHANGED" });
  rmSync(file);
  writeFileSync(file, Buffer.alloc(2097153));
  await expect(collectLocalSource(root)).rejects.toMatchObject({ code: "SOURCE_LIMIT" });
  writeFileSync(file, 'const token = "synthetic-placeholder"');
  await expect(collectLocalSource(root)).rejects.toMatchObject({ code: "PRIVATE_SOURCE" });
});

it("checks file signatures and screens embedded credential markers before approving assets", async () => {
  const root = folder();
  const file = join(root, "icon.png");
  writeFileSync(file, "ordinary text");
  await expect(collectLocalSource(root)).rejects.toMatchObject({ code: "PRIVATE_SOURCE" });
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==",
    "base64",
  );
  writeFileSync(file, png);
  expect((await collectLocalSource(root)).preview.paths).toContain("icon.png");
  writeFileSync(file, Buffer.concat([png, Buffer.from('const token = "synthetic-placeholder"')]));
  await expect(collectLocalSource(root)).rejects.toMatchObject({ code: "PRIVATE_SOURCE" });
});

it("screens URL credentials without rescanning long colon-separated values", () => {
  const allowed = (text: string) => localContentAllowed("index.ts", Buffer.from(text));
  expect(allowed("https://example.org:8443/path")).toBe(true);
  expect(allowed("https://example.org/a:b@c")).toBe(true);
  expect(allowed("https://user:example:part@example.org/")).toBe(false);
  expect(allowed("https://:example@example.org/")).toBe(false);
  const long = "https://user:" + "part:".repeat(20_000);
  expect(allowed(long)).toBe(true);
  expect(allowed(long + "@example.org")).toBe(false);
});
