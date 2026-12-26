import type { Database } from "../../src/lib/database.js";
import { AnalyticsStore } from "../../src/services/analytics-store.js";

export function seedAnalytics(database: Database) {
  database.sqlite.exec(`
    INSERT INTO projects (id, name, slug, source_type, active_deployment_id, created_at, updated_at)
    VALUES ('prj_analytics', 'Studio', 'studio', 'git', 'dep_analytics', datetime('now'), datetime('now'));
    INSERT INTO deployments (id, project_id, status, internal_port, runtime_kind, runtime_container, created_at)
    VALUES ('dep_analytics', 'prj_analytics', 'ready', 3000, 'node', 'shelter-run-analytics', datetime('now'));
    INSERT INTO domains (id, project_id, hostname, status, created_at)
    VALUES ('dom_analytics', 'prj_analytics', 'studio.example', 'active', datetime('now'));
  `);
  return new AnalyticsStore(database).configure("dom_analytics", {
    enabled: true,
    pages: ["/", "/pricing"],
    goals: [
      { name: "Thank you", path: "/success", method: "GET", status: 200 },
      { name: "Sign up", path: "/api/signup", method: "POST", status: 201 }
    ]
  });
}
