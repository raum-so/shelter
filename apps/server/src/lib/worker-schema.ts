// The existing job rows are the durable receipts. Store only timing and
// capacity hints here. Never copy a log message, command or secret.
const clock = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
function jobs(table: string, key: string, start: string, waiting: string) {
  return `
    CREATE TRIGGER IF NOT EXISTS progress_${table}_status AFTER UPDATE OF status ON ${table}
    WHEN OLD.status IS NOT NEW.status BEGIN
      INSERT INTO worker_progress(id,started_at,progress_at,attempt)
        VALUES(NEW.${key},CASE WHEN NEW.status='${start}' THEN ${clock} END,${clock},NEW.status='${start}')
        ON CONFLICT(id) DO UPDATE SET
          started_at=CASE WHEN NEW.status='${start}' THEN ${clock} ELSE started_at END,
          progress_at=${clock},attempt=attempt+(NEW.status='${start}'),reason=NULL,retry_at=NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS progress_${table}_delete AFTER DELETE ON ${table} BEGIN
      DELETE FROM worker_progress WHERE id=OLD.${key};
    END;
    INSERT OR IGNORE INTO worker_progress(id,started_at,progress_at,attempt)
      SELECT ${key},${waiting},${waiting},1 FROM ${table}
        WHERE status IN (${table === "deployments" ? "'preparing','building','checking','switching'" : "'running'"});
  `;
}
export const workerSchema = `
  CREATE TABLE IF NOT EXISTS deployment_runtime_settings(
    deployment_id TEXT PRIMARY KEY REFERENCES deployments(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS worker_progress(
    id TEXT PRIMARY KEY,started_at TEXT,progress_at TEXT,attempt INTEGER NOT NULL DEFAULT 0,reason TEXT,retry_at INTEGER,
    completed_bytes INTEGER NOT NULL DEFAULT 0
  );
  ${jobs("deployments", "id", "preparing", "started_at")}
  ${jobs("supabase_jobs", "id", "running", "updated_at")}
  ${jobs("project_deletions", "project_id", "running", "updated_at")}
  CREATE TRIGGER IF NOT EXISTS progress_deployment_log AFTER INSERT ON deployment_logs BEGIN
    UPDATE worker_progress SET progress_at=NEW.created_at WHERE id=NEW.deployment_id AND
      (progress_at IS NULL OR substr(progress_at,1,19)<substr(NEW.created_at,1,19));
  END;
  CREATE TRIGGER IF NOT EXISTS progress_database_operation AFTER UPDATE OF phase ON supabase_operations BEGIN
    UPDATE worker_progress SET progress_at=${clock} WHERE id=NEW.job_id;
  END;
  CREATE TRIGGER IF NOT EXISTS progress_database_job AFTER INSERT ON supabase_job_progress BEGIN
    UPDATE worker_progress SET progress_at=${clock} WHERE id=NEW.job_id;
  END;
  CREATE TRIGGER IF NOT EXISTS progress_database_update AFTER UPDATE OF phase ON supabase_job_progress BEGIN
    UPDATE worker_progress SET progress_at=${clock} WHERE id=NEW.job_id;
  END;
  CREATE TRIGGER IF NOT EXISTS progress_model_delete AFTER DELETE ON inference_jobs BEGIN
    DELETE FROM worker_progress WHERE id=OLD.id;
  END;
`;
