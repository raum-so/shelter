import { z } from "zod";
import type { Database } from "../lib/database.js";
import { conflict } from "../lib/errors.js";
import { normalizeHostname } from "../lib/security.js";
import type { DomainRow } from "../types/models.js";

// Composite domain references keep the destination and every source inside
// one project. Future customer domains remain independent until selected.
export const DOMAIN_FORWARDING_SCHEMA = `
CREATE UNIQUE INDEX IF NOT EXISTS domains_project_id_key ON domains(project_id, id);
CREATE TABLE IF NOT EXISTS project_primary_domains (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  domain_id TEXT NOT NULL,
  FOREIGN KEY(project_id, domain_id) REFERENCES domains(project_id, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS domain_redirects (
  domain_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project_primary_domains(project_id) ON DELETE CASCADE,
  FOREIGN KEY(project_id, domain_id) REFERENCES domains(project_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS domain_redirects_project_idx ON domain_redirects(project_id);
CREATE TRIGGER IF NOT EXISTS analytics_disable_redirect
AFTER INSERT ON domain_redirects
BEGIN
  UPDATE analytics_domains SET enabled=0, generation=lower(hex(randomblob(16))), counters='{}',
    process_started_at=NULL WHERE domain_id=NEW.domain_id AND enabled=1;
END;
`;

export const DOMAIN_SELECT = `SELECT d.*,
  CASE WHEN e.domain_id IS NULL THEN 'cloudflare' ELSE 'external' END AS connection,
  CASE WHEN p.domain_id=d.id THEN 1 ELSE 0 END AS is_primary,
  CASE WHEN r.domain_id IS NOT NULL THEN p.domain_id END AS redirect_to_domain_id
  FROM domains d LEFT JOIN external_domains e ON e.domain_id=d.id
  LEFT JOIN project_primary_domains p ON p.project_id=d.project_id
  LEFT JOIN domain_redirects r ON r.domain_id=d.id AND r.project_id=d.project_id`;

export function forwardingFields(domain: DomainRow) {
  return {
    isPrimary: domain.is_primary === 1,
    redirectToDomainId: domain.redirect_to_domain_id ?? null
  };
}

const id = z.string().min(1).max(128);
const selection = z.strictObject({
  primaryDomainId: id.nullable(),
  redirectDomainIds: z.array(id).max(1000)
}).refine(({ primaryDomainId, redirectDomainIds: sources }) =>
  new Set(sources).size === sources.length && (primaryDomainId ? !sources.includes(primaryDomainId) : !sources.length)
);
export const forwardingInput = z.strictObject({ expected: selection, next: selection });

// Called inside the same immediate transaction that publishes routing.
export function setDomainForwarding(database: Database, projectId: string, input: z.infer<typeof forwardingInput>) {
  const { expected, next } = input;
  const domains = database.listDomains(projectId);
  const primary = domains.find(d => d.is_primary)?.id ?? null;
  const aliases = new Set(domains.filter(d => d.redirect_to_domain_id).map(d => d.id));
  if (primary !== expected.primaryDomainId || aliases.size !== expected.redirectDomainIds.length
      || expected.redirectDomainIds.some(id => !aliases.has(id))) {
    throw conflict("Die Weiterleitungen wurden zwischenzeitlich geändert", "FORWARDING_STALE");
  }
  if (next.primaryDomainId) {
    const byId = new Map(domains.map(domain => [domain.id, domain]));
    for (const id of [next.primaryDomainId, ...next.redirectDomainIds]) {
      const domain = byId.get(id);
      if (!domain || domain.status !== "active" || normalizeHostname(domain.hostname) !== domain.hostname) {
        throw conflict("Wähle aktive Domains dieses Projekts aus", "FORWARDING_DOMAIN_UNAVAILABLE");
      }
    }
  }

  // Removing the old primary clears its source set atomically. No automatic
  // reverse redirects are inferred when switching the destination.
  database.sqlite.prepare("DELETE FROM project_primary_domains WHERE project_id=?").run(projectId);
  if (!next.primaryDomainId) return;
  database.sqlite.prepare("INSERT INTO project_primary_domains(project_id,domain_id) VALUES(?,?)").run(projectId, next.primaryDomainId);
  const add = database.sqlite.prepare("INSERT INTO domain_redirects(project_id,domain_id) VALUES(?,?)");
  for (const id of next.redirectDomainIds) add.run(projectId, id);
}

// Preserve the complete set of explicitly selected aliases. A primary change
// must never redirect an unrelated customer hostname as a side effect.
export function primaryDomainPlan(db: Database, projectId:string, domainId:string, redirectPrevious:boolean) {
  const domains = db.listDomains(projectId);
  const primary = domains.find(d=>d.is_primary===1);
  const aliases = domains.filter(d=>d.redirect_to_domain_id);
  const previous = primary?.id ?? null;
  const expected = {primaryDomainId:previous,redirectDomainIds:aliases.map(d=>d.id).sort()};
  const next = {primaryDomainId:domainId,redirectDomainIds:[
    ...expected.redirectDomainIds.filter(id=>id!==domainId),
    ...(previous && previous!==domainId && redirectPrevious ? [previous] : []),
  ].sort()};
  const involved = [domainId,...next.redirectDomainIds].map(id=>{
    const row = domains.find(d=>d.id===id);
    if (!row || row.status!=="active" || (row.connection==="external"
      ? !db.sqlite.prepare("SELECT 1 FROM external_domains WHERE domain_id=? AND verified_at IS NOT NULL AND dns_ready=1 AND tls_status='active' AND phase='active'").get(id)
      : !(row.zone_id && row.dns_record_id)))
      throw conflict("Only active, owned hostnames can be selected.","FORWARDING_DOMAIN_UNAVAILABLE");
    return row;
  });
  const redirects = involved.slice(1).map(d=>d.hostname).join(", ");
  if (redirects.length>1200) throw conflict("Review large redirect sets in the panel.","FORWARDING_REVIEW_REQUIRED");
  return {expected,next,previousHostname:primary?.hostname ?? null, redirects,
    disablesAnalytics:!!(previous && next.redirectDomainIds.includes(previous) && db.sqlite.prepare(
      "SELECT 1 FROM analytics_domains WHERE domain_id=? AND enabled=1").get(previous))};
}
