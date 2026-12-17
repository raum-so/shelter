// Absence of a grant always means no access, including after a project is deleted.
export const agentSchema = `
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
CREATE INDEX IF NOT EXISTS agent_devices_expiry ON agent_devices(expires_at);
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
`;
