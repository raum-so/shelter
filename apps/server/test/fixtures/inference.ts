import { vi } from "vitest";
import type { Database } from "../../src/lib/database.js";
import type { ModelRuntime } from "../../src/services/inference-runtime.js";
import { sample } from "./server-sample.js";
export const repository = "Qwen/Qwen3-0.6B-GGUF";
export const fixtureFile = (rfilename: string, size = 640_000_000) => ({
  rfilename,
  size,
  lfs: { size, sha256: "1".repeat(64) },
});
export const fixtureMetadata = (overrides: Record<string, unknown> = {}) => ({
  id: repository,
  sha: "a".repeat(40),
  private: false,
  gated: false,
  cardData: { license: "apache-2.0" },
  siblings: [fixtureFile("model.Q8.gguf"), fixtureFile("model.Q4_K_M.gguf", 390000000)],
  ...overrides,
});
export const query = (overrides: Record<string, unknown> = {}) =>
  vi.fn(async () => Response.json(fixtureMetadata(overrides)));
export function capacity(db: Database) {
  db.setSetting("worker.heartbeat", new Date().toISOString());
  db.insertServerMetricSample(
    sample(Date.now() - 1000, { memory_available_bytes: 10 * 1024 ** 3, memory_total_bytes: 16 * 1024 ** 3 }),
  );
}
export function fakeRuntime() {
  const operation = () => vi.fn(async () => {});
  return {
    storedWeights: vi.fn<ModelRuntime["storedWeights"]>(async () => null),
    removeWeights: operation(),
    removeRuntime: operation(),
    removeRelay: operation(),
    removeRouter: operation(),
    removeNetwork: operation(),
    removeHelper: operation(),
    prepare: vi.fn(async () => "prepared"),
    weights: vi.fn<ModelRuntime["weights"]>(async () => {}),
    start: operation(),
    gateway: operation(),
    switch: operation(),
    predict: vi.fn(async () => ({ text: "short reply" })),
    probe: vi.fn<ModelRuntime["probe"]>(async () => ({ result: 12, latency: 14 })),
    sample: vi.fn(async () => ({
      selected: true,
      busy: 0,
      completed: 3,
      failed: 0,
      p50: 12,
      p95: 24,
      peakMemory: 123,
    })),
  } satisfies Pick<ModelRuntime, keyof ModelRuntime>;
}
