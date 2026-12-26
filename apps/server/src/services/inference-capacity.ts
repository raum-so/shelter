import { isWorkerOnline } from "../lib/worker-heartbeat.js";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { conflict } from "../lib/errors.js";

export function assertInferenceCapacity(config: AppConfig, db: Database) {
  const sample = db.latestServerMetricSample();
  const now = Date.now();
  if (
    !sample ||
    !isWorkerOnline(db.getSetting("worker.heartbeat"), now) ||
    sample.docker_available !== 1 ||
    sample.sampled_at > now ||
    now - sample.sampled_at > config.METRICS_INTERVAL_SECONDS * 2_500
  ) {
    throw conflict("Current server measurements are unavailable", "INFERENCE_METRICS_UNAVAILABLE");
  }
  // Leave headroom for the control plane during the initial model load.
  if (
    sample.cpu_logical_cores < 2 ||
    sample.memory_available_bytes < 5 * 1024 ** 3 ||
    sample.storage_available_bytes < Math.max(10, config.BUILD_MIN_FREE_GB + 5) * 1024 ** 3
  ) {
    throw conflict("Insufficient capacity for this model", "INFERENCE_CAPACITY_LOW");
  }
}
