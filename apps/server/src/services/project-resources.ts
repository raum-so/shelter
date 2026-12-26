import { parseDockerMemoryBytes, type AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import type { ProjectRow } from "../types/models.js";

export function projectResources(config: AppConfig, database: Database, project: ProjectRow) {
  const now = Date.now();
  const sample = database.latestServerMetricSample();
  const fresh = sample && sample.sampled_at <= now && now - sample.sampled_at <= config.METRICS_INTERVAL_SECONDS * 2_500;
  if (!fresh || sample.memory_total_bytes <= 0 || sample.cpu_logical_cores <= 0) return { sampledAt: null, capacity: null };
  const others = database.sqlite.prepare("SELECT * FROM projects WHERE id != ?").all(project.id) as ProjectRow[];
  const otherMemory = others.reduce((sum, other) => sum + Math.max(0, parseDockerMemoryBytes(other.memory_limit) || 0), 0);
  const otherCpu = others.reduce((sum, other) => sum + Math.max(0, Number(other.cpu_limit) || 0), 0);
  // Leave space for the OS/control plane. Limits are planning budgets, not reservations.
  const systemMemory = Math.min(sample.memory_total_bytes, Math.max(1024 ** 3, sample.memory_used_bytes - sample.application_memory_used_bytes));
  const own = database.latestProjectMetricSample(project.id);
  const ownMemory = own && own.sampled_at <= now && now - own.sampled_at <= config.METRICS_INTERVAL_SECONDS * 2_500 ? own.memory_used_bytes : 0;
  return {
    sampledAt: new Date(sample.sampled_at).toISOString(),
    capacity: {
      memory: {
        totalBytes: sample.memory_total_bytes,
        availableBytes: sample.memory_available_bytes,
        otherProjectLimitsBytes: otherMemory,
        systemHeadroomBytes: systemMemory,
        maximumBytes: Math.max(0, Math.min(sample.memory_total_bytes - systemMemory - otherMemory, sample.memory_available_bytes + ownMemory))
      },
      cpu: {
        totalCores: sample.cpu_logical_cores,
        usagePercent: sample.cpu_usage_percent,
        otherProjectLimitsCores: otherCpu,
        maximumCores: Math.max(0, sample.cpu_logical_cores - otherCpu)
      }
    }
  };
}
