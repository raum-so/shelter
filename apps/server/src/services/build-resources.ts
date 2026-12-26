import { isWorkerOnline } from "../lib/worker-heartbeat.js";
import { parseDockerMemoryBytes, type AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";

export const BUILD_MEMORY_SETTING = "system.build-memory";
export const APPLIED_BUILD_MEMORY_SETTING = "worker.build-memory";
export const BUILD_MEMORY_OPTIONS = ["1g", "2g", "3g", "4g", "5g", "6g"] as const;

export function buildMemoryOptions(config: AppConfig): string[] {
  const ceiling = parseDockerMemoryBytes(config.BUILD_MEMORY);
  return BUILD_MEMORY_OPTIONS.filter((value) => parseDockerMemoryBytes(value) <= ceiling);
}

export function selectedBuildMemory(config: AppConfig, database: Database): string | null {
  const saved = database.getSetting(BUILD_MEMORY_SETTING);
  // A reduced operator budget also bounds an older persisted panel selection.
  return saved && buildMemoryOptions(config).includes(saved) ? saved : null;
}

export function effectiveBuildMemory(config: AppConfig, database: Database): string {
  return selectedBuildMemory(config, database) ?? config.BUILD_MEMORY;
}

export function buildResourceState(config: AppConfig, database: Database) {
  const workerOnline = isWorkerOnline(database.getSetting("worker.heartbeat"));
  const effectiveMemory = effectiveBuildMemory(config, database);
  const applied = database.getSetting(APPLIED_BUILD_MEMORY_SETTING);
  const appliedBytes = applied ? parseDockerMemoryBytes(applied) : NaN;
  const appliedMemory = applied && /^\d+(?:\.\d+)?[bkmg]?$/i.test(applied)
    && Number.isFinite(appliedBytes) && appliedBytes >= 64 * 1024 ** 2 && appliedBytes <= 64 * 1024 ** 3 ? applied : null;
  const busy = Boolean(database.sqlite.prepare(
    "SELECT 1 FROM deployments WHERE status IN ('queued','preparing','building','checking','switching') LIMIT 1"
  ).get() || database.sqlite.prepare(
    "SELECT 1 FROM project_deletions WHERE status IN ('preparing','queued','running') LIMIT 1"
  ).get() || database.sqlite.prepare(
    "SELECT 1 FROM inference_jobs WHERE phase='preparing-runtime' LIMIT 1"
  ).get());
  return {
    memoryLimit: selectedBuildMemory(config, database), effectiveMemory,
    maximumMemory: config.BUILD_MEMORY, availableOptions: buildMemoryOptions(config),
    appliedMemory, pending: !appliedMemory || parseDockerMemoryBytes(appliedMemory) !== parseDockerMemoryBytes(effectiveMemory),
    workerOnline, busy
  };
}
