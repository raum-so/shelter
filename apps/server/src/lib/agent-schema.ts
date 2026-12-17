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
