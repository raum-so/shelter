// Absence of a grant always means no access, including after a project is deleted.
export const agentSchema = `
CREATE TABLE IF NOT EXISTS agent_resource_policies (
  token_id TEXT PRIMARY KEY REFERENCES api_tokens(id) ON DELETE CASCADE,
  all_projects INTEGER NOT NULL CHECK(all_projects IN (0,1)),
  all_instances INTEGER NOT NULL CHECK(all_instances IN (0,1))
);
CREATE TABLE IF NOT EXISTS agent_projects (
  token_id TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  PRIMARY KEY (token_id,project_id)
);
CREATE TABLE IF NOT EXISTS agent_instances (
  token_id TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL REFERENCES supabase_instances(id) ON DELETE CASCADE,
  PRIMARY KEY (token_id,instance_id)
);
CREATE TABLE IF NOT EXISTS agent_devices (
  device_hash TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  bearer_hash TEXT NOT NULL,
  hint TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  token_id TEXT REFERENCES api_tokens(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS agent_oauth_requests (
  id TEXT PRIMARY KEY,
  redirect_uri TEXT NOT NULL,
  state TEXT NOT NULL,
  challenge TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  token_id TEXT REFERENCES api_tokens(id) ON DELETE CASCADE,
  code_hash TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS agent_oauth_requests_expiry ON agent_oauth_requests(expires_at);
CREATE INDEX IF NOT EXISTS agent_devices_expiry ON agent_devices(expires_at);
CREATE TABLE IF NOT EXISTS agent_upload_receipts (
  upload_id TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
  archive_sha TEXT NOT NULL, deployment_id TEXT NOT NULL, token_id TEXT NOT NULL,
  manifest TEXT NOT NULL, created INTEGER NOT NULL
);
-- Keep delegation after a token is deleted. Otherwise queued work could
-- silently become an unscoped administrator request.
CREATE TABLE IF NOT EXISTS agent_worker_grants (
  operation_id TEXT PRIMARY KEY, token_id TEXT NOT NULL,
  scopes_json TEXT NOT NULL CHECK(json_valid(scopes_json)),
  project_id TEXT, instance_id TEXT, expected_revision TEXT, live_id TEXT, redirect_url TEXT,
  started_at TEXT
);
CREATE TRIGGER IF NOT EXISTS agent_finished_deployment AFTER DELETE ON deployments BEGIN
  DELETE FROM agent_worker_grants WHERE operation_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS agent_finished_database_job AFTER DELETE ON supabase_jobs BEGIN
  DELETE FROM agent_worker_grants WHERE operation_id=OLD.id;
END;
CREATE TABLE IF NOT EXISTS agent_requests (
  id TEXT PRIMARY KEY,
  token_id TEXT NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  action_json TEXT NOT NULL CHECK(json_valid(action_json)),
  target_json TEXT NOT NULL CHECK(json_valid(target_json)),
  state TEXT NOT NULL CHECK(state IN ('pending','executing','rejected','accepted','failed')),
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_requests_token ON agent_requests(token_id,state,expires_at);
CREATE INDEX IF NOT EXISTS agent_requests_created ON agent_requests(created_at);

-- A cleanup can outlive the project, a revoked token and its original plan.
-- Keep distinct outcomes for failed attempts and subsequent approvals.
CREATE TABLE IF NOT EXISTS agent_deletions (
  plan_id TEXT PRIMARY KEY, token_id TEXT NOT NULL, project_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','failed','deleted')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT,
  attempt INTEGER NOT NULL DEFAULT 0, authorized_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_deletions_active ON agent_deletions(project_id)
  WHERE status IN ('queued','running');
CREATE TRIGGER IF NOT EXISTS agent_deletion_status AFTER UPDATE OF status ON project_deletions
WHEN NEW.status IN ('queued','running','failed') AND OLD.status<>NEW.status BEGIN
  UPDATE agent_deletions SET status=NEW.status, updated_at=NEW.updated_at,
    attempt=attempt+(NEW.status='running'),
    started_at=CASE WHEN NEW.status='running' THEN NEW.updated_at ELSE started_at END
    WHERE project_id=NEW.project_id AND status IN ('queued','running');
END;
CREATE TRIGGER IF NOT EXISTS agent_deletion_complete AFTER DELETE ON projects BEGIN
  UPDATE agent_deletions SET status='deleted',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE project_id=OLD.id AND status IN ('queued','running');
END;
`;
