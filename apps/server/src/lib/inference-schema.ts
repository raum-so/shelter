// A job outlives a deleted model and a revoked token. Never cascade their
// deletion into the audit receipt or silently elevate a delegated job.
export const inferenceSchema = `
CREATE TABLE IF NOT EXISTS inference_reviews(
  id TEXT PRIMARY KEY, actor TEXT NOT NULL, spec_json TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inference_models(
  id TEXT PRIMARY KEY, desired_json TEXT NOT NULL, active_json TEXT, active_job_id TEXT,
  state TEXT NOT NULL, encrypted_key TEXT NOT NULL, error_code TEXT, revision INTEGER NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, checked_at TEXT, tested_at TEXT,
  metrics_json TEXT, example_json TEXT
);
CREATE TABLE IF NOT EXISTS inference_jobs(
  id TEXT PRIMARY KEY, model_id TEXT NOT NULL, kind TEXT NOT NULL, token_id TEXT,
  project_id TEXT, app_revision TEXT, previous_deployment_id TEXT, deployment_id TEXT,
  previous_job_id TEXT, previous_spec TEXT, sample INTEGER NOT NULL DEFAULT 1,
  phase TEXT NOT NULL, error_code TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  cancel INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS inference_one_job ON inference_jobs(model_id)
  WHERE phase NOT IN ('completed','cancelled','failed');
CREATE INDEX IF NOT EXISTS inference_history ON inference_jobs(model_id,created_at);
CREATE TABLE IF NOT EXISTS inference_bindings(
  id TEXT PRIMARY KEY, project_id TEXT UNIQUE NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  model_id TEXT NOT NULL REFERENCES inference_models(id) ON DELETE RESTRICT,
  encrypted_token TEXT NOT NULL, stage TEXT NOT NULL, job_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS inference_weights(
  digest TEXT PRIMARY KEY, spec_json TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_models(
  token_id TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES inference_models(id) ON DELETE CASCADE,
  PRIMARY KEY (token_id,model_id)
);
`;
