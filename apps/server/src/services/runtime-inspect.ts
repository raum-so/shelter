import type { runCommand } from "../lib/command.js";
import {
  DOCKER_NAMESPACE,
  LEGACY_DOCKER_NAMESPACE,
  MANAGED_LABEL_NAMESPACES,
  managedProjectIdForContainer,
} from "./runtime-identity.js";

// Never inspect environment values or arbitrary image labels. A name from
// storage is only a lookup hint. Docker can reuse names between operations.
const labels = MANAGED_LABEL_NAMESPACES.flatMap((prefix) =>
  ["managed", "project", "deployment", "candidate"].map((key) => prefix + "." + key),
);
const format =
  '{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Config.Image}},"labels":{' +
  labels.map((key) => JSON.stringify(key) + ':{{json (index .Config.Labels "' + key + '")}}').join(",") +
  "}}";

export async function inspectRuntime(command: typeof runCommand, reference: string, signal?: AbortSignal) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,180}$/.test(reference)) throw new Error("Invalid runtime reference");
  const result = await command("docker", ["inspect", "--type", "container", "--format", format, reference], {
    allowFailure: true,
    ...(signal ? { signal } : {}),
    timeoutMs: 12_000,
  });
  if (result.exitCode !== 0) {
    if (/\bno such (?:object|container)\b/i.test(result.stderr)) return null;
    throw new Error("Could not verify the app container.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error("Invalid runtime identity.");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("No runtime identity.");
  const { id, name, image, labels: metadata } = parsed as Record<string, unknown>;
  if (
    typeof name !== "string" ||
    typeof id !== "string" ||
    !/^[a-f0-9]{64}$/.test(id) ||
    typeof image !== "string" ||
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata)
  )
    throw new Error("Incomplete runtime identity.");
  const actual = name.replace(/^\//, "");
  if (reference !== actual && !(/^[a-f0-9]{12,64}$/.test(reference) && id.startsWith(reference)))
    throw new Error("Unexpected runtime identity.");
  const fields = metadata as Record<string, unknown>;
  const projectId = managedProjectIdForContainer(fields, actual, image);
  if (!projectId) return null;
  const prefix = actual.startsWith(DOCKER_NAMESPACE + "-") ? DOCKER_NAMESPACE : LEGACY_DOCKER_NAMESPACE;
  const deployment = fields[prefix + ".deployment"];
  return {
    id,
    name: actual,
    image,
    projectId,
    deploymentId: typeof deployment === "string" && deployment ? deployment : null,
    candidate: fields[prefix + ".candidate"] === "true",
  };
}
