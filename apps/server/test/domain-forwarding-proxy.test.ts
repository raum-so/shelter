import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { reconcileRouting } from "../src/services/routing.js";
import { seedAnalytics } from "./fixtures/analytics.js";

const alias = "prj-analytics-dom-analytics";
const primary = "prj-analytics-primary";
const other = "prj-analytics-other";
const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) close();
});

function fixture() {
  const config = loadConfig({
    NODE_ENV: "test", DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "shelter-forwarding-")),
    ADMIN_EMAIL: "admin@example.org"
  });
  const database = new Database(config);
  cleanup.push(() => {
    database.close();
    fs.rmSync(config.DATA_DIR, { recursive: true, force: true });
  });
  seedAnalytics(database);
  const sql = (statement: string) => database.sqlite.exec(statement);
  sql(`
    INSERT INTO domains (id, project_id, hostname, status, created_at)
    VALUES ('primary', 'prj_analytics', 'main.example', 'active', datetime('now')),
           ('other', 'prj_analytics', 'other.example', 'active', datetime('now'));
    INSERT INTO project_primary_domains (project_id, domain_id) VALUES ('prj_analytics', 'primary');
    INSERT INTO domain_redirects (project_id, domain_id) VALUES ('prj_analytics', 'dom_analytics');
  `);
  const routing = () => {
    reconcileRouting(config, database);
    return parse(fs.readFileSync(config.traefikConfigPath, "utf8")).http;
  };
  return { database, sql, routing };
}

describe("Primary domain routing", () => {
  it("only redirects selected hosts, preserves escaped paths and queries and supports switching and disabling", () => {
    const { sql, routing } = fixture();
    // Simulate stale analytics metadata. An alias must not get a higher priority page or POST route.
    sql("UPDATE analytics_domains SET enabled = 1");
    const { routers, middlewares } = routing();
    expect(Object.keys(routers).sort()).toEqual([alias, `${alias}-acme`, primary, other].sort());
    expect(routers[alias]).toEqual({
      rule: "Host(`studio.example`)", entryPoints: ["web"], service: "noop@internal",
      middlewares: ["secure-headers", "compress", `redirect-${alias}`]
    });
    expect(routers[primary].service).toBe("prj-analytics");
    expect(routers[other].service).toBe("prj-analytics");
    const { regex, replacement, permanent } = middlewares[`redirect-${alias}`].redirectRegex;
    expect(permanent).toBe(false);
    for (const suffix of ["/", "/a%2Fb/caf%C3%A9/?from=a+b&x=%3F&x=%26", "/?next=https://other.example/"]) {
      expect(("http://studio.example:80" + suffix).replace(new RegExp(regex), replacement))
        .toBe("https://main.example" + suffix);
    }
    sql("UPDATE project_primary_domains SET domain_id='other'");
    expect(routing().middlewares[`redirect-${alias}`].redirectRegex.replacement).toBe("https://other.example$1");
    sql("DELETE FROM domain_redirects");
    const direct = routing();
    expect(direct.routers[alias].service).toBe("prj-analytics");
    expect(direct.middlewares[`redirect-${alias}`]).toBeUndefined();
    expect(direct.routers[`${alias}-acme`]).toBeUndefined();
  });

  it("keeps HTTPS, source password and noindex protections, with separate access and ACME routes", () => {
    const { sql, routing } = fixture();
    sql(`
      UPDATE domains SET password_protection_enabled=1 WHERE id IN ('dom_analytics', 'primary');
      INSERT INTO external_domains (domain_id, zone_id, cname_target, verification_token, phase)
      VALUES ('dom_analytics', 'zone', 'panel.example', 'test', 'active');
    `);
    const { routers, middlewares } = routing();
    const guards = ["external-https", `site-access-${alias}`, `noindex-${alias}`, "secure-headers", "compress"];
    expect(routers[alias].middlewares).toEqual([...guards, `redirect-${alias}`]);
    expect(middlewares[`site-access-${alias}`].forwardAuth.address)
      .toBe("http://api:7080/api/site-access/authorize?domainId=dom_analytics");
    expect(routers[`${alias}-acme`]).toMatchObject({
      rule: "Host(`studio.example`) && PathPrefix(`/.well-known/acme-challenge/`)",
      service: "prj-analytics", middlewares: guards
    });
    expect(routers[`${alias}-access`]).toMatchObject({
      rule: "Host(`studio.example`) && PathPrefix(`/_shelter/access`)",
      service: "shelter-access", priority: 1000,
      middlewares: ["external-https", `noindex-${alias}`, "secure-headers", "compress"]
    });
    expect(routers[primary].middlewares).toContain(`site-access-${primary}`);
  });

  it.each([
    "UPDATE domains SET status='pending' WHERE id='primary'",
    "UPDATE domains SET status='error' WHERE id='dom_analytics'",
    "UPDATE domains SET hostname='https://invalid.example/path' WHERE id='primary'",
    "UPDATE domains SET hostname='invalid$1.example' WHERE id='primary'",
    "INSERT INTO domain_redirects VALUES ('primary', 'prj_analytics')"
  ])("omits unavailable or unsafe forwarding routes (%s)", statement => {
    const { sql, routing } = fixture();
    sql(statement);
    const { routers, middlewares } = routing();
    expect(routers[alias]).toBeUndefined();
    expect(routers[`${alias}-acme`]).toBeUndefined();
    expect(middlewares[`redirect-${alias}`]).toBeUndefined();
    expect(routers[other].service).toBe("prj-analytics");
  });

  it("does not publish an alias or its backend if only a different project's primary is available", () => {
    const { database, routing } = fixture();
    // Model an inconsistent snapshot even though the composite foreign keys prevent this assignment.
    const rows = database.listDomains("prj_analytics").filter(domain => domain.id !== "other");
    vi.spyOn(database, "listDomains").mockReturnValue(rows.map(domain =>
      domain.id === "primary" ? { ...domain, project_id: "foreign" } : domain));
    const { routers, services } = routing();
    expect(Object.keys(routers)).toEqual(["noop"]);
    expect(Object.keys(services)).toEqual(["noop"]);
  });
});
