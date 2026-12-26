import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { AnalyticsStore } from "../src/services/analytics-store.js";
import { seedAnalytics } from "./fixtures/analytics.js";

const project = "prj_analytics";
const alias = "dom_analytics";
const base = "/api/projects/" + project;
const url = base + "/domain-forwarding";
const direct = { primaryDomainId: null, redirectDomainIds: [] as string[] };
const forwarding = { primaryDomainId: "main", redirectDomainIds: [alias] };
const payload = { expected: direct, next: forwarding };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const task of cleanups.splice(0)) await task(); });

async function fixture() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shelter-domains-"));
  const secret = randomUUID();
  const config = loadConfig({
    NODE_ENV: "test", LOG_LEVEL: "silent", DATA_DIR: temp, WEB_DIST: path.join(temp, "web"),
    ADMIN_EMAIL: "admin@example.org", ADMIN_PASSWORD: secret
  });
  const db = new Database(config);
  const initial = seedAnalytics(db);
  db.sqlite.exec(`
    INSERT INTO projects(id,name,slug,source_type,created_at,updated_at)
      VALUES('prj_other','Other','other','git',datetime('now'),datetime('now'));
    INSERT INTO domains(id,project_id,hostname,status,created_at) VALUES
      ('main','prj_analytics','www.studio.example','active',datetime('now')),
      ('other','prj_analytics','customer.example','active',datetime('now')),
      ('pending','prj_analytics','waiting.example','pending',datetime('now')),
      ('foreign','prj_other','other.example','active',datetime('now'));
    INSERT INTO external_domains(domain_id,zone_id,cname_target,verification_token,phase,next_check_at)
      VALUES('other','zone','panel.example','test','active',9999999999999);
  `);
  const app = await createApp(config, db);
  cleanups.push(async () => { await app.close(); fs.rmSync(temp, { recursive: true, force: true }); });
  const login = await app.inject({
    method: "POST", url: "/api/auth/login", payload: { email: config.ADMIN_EMAIL, password: secret }
  });
  const session = login.cookies.find(c => c.name === "shelter_session")!;
  const headers = { cookie: session.name + "=" + session.value, "x-csrf-token": String(login.json().csrfToken) };
  const save = (next = forwarding as { primaryDomainId: string | null; redirectDomainIds: string[] }, expected: typeof next = direct) =>
    app.inject({ method: "PUT", url, headers, payload: { expected, next } });
  return { db, config, app, headers, secret, initial, save, analytics: new AnalyticsStore(db) };
}

it("saves a primary, keeps new domains independent and pauses alias analytics without erasing rules", async () => {
  const { db, config, app, headers, initial, save, analytics } = await fixture();
  expect(db.listDomains(project).every(domain => !domain.is_primary && !domain.redirect_to_domain_id)).toBe(true);
  expect((await save()).statusCode).toBe(200);
  expect(db.getDomain("main")?.is_primary).toBe(1);
  expect(db.getDomain(alias)?.redirect_to_domain_id).toBe("main");
  expect(analytics.enabledDomains()).toEqual([]);
  expect(analytics.settings(alias)).toMatchObject({ enabled: false, goals: initial.goals });
  expect(analytics.settings(alias).generation).not.toBe(initial.generation);
  expect(() => analytics.configure(alias, { enabled: true, pages: ["/"], goals: [] })).toThrow();
  db.sqlite.exec("INSERT INTO domains(id,project_id,hostname,status,created_at) VALUES('new','prj_analytics','added.example','active',datetime('now'))");
  const list = (await app.inject({ url: base + "/domains", headers })).json().domains;
  expect(list[0]).toMatchObject({ id: "main", isPrimary: true, redirectToDomainId: null });
  expect(list).toContainEqual(expect.objectContaining({ id: "new", redirectToDomainId: null }));
  expect(list).toContainEqual(expect.objectContaining({ id: alias, redirectToDomainId: "main" }));
  const detail = (await app.inject({ url: base, headers })).json().project;
  expect(detail.domains[0]).toMatchObject({ id: "main", isPrimary: true });
  const reopened = new Database(config);
  try { expect(reopened.getDomain(alias)?.redirect_to_domain_id).toBe("main"); }
  finally { reopened.close(); }

  const remove = (id: string) => app.inject({ method: "DELETE", url: base + "/domains/" + id, headers });
  expect((await remove("main")).json().code).toBe("PRIMARY_DOMAIN_IN_USE");
  const changed = { primaryDomainId: "other", redirectDomainIds: ["main"] };
  expect((await save(changed, forwarding)).statusCode).toBe(200);
  expect((await remove("other")).json().code).toBe("PRIMARY_DOMAIN_IN_USE");
  expect(db.getDomain("other")?.status).toBe("active");
  expect(analytics.settings(alias).enabled).toBe(false);
  expect((await save(direct, changed)).statusCode).toBe(200);
  expect(db.getDomain("main")?.redirect_to_domain_id).toBeNull();
  expect(db.getDomain("other")?.is_primary).toBe(0);
  expect(analytics.settings(alias).enabled).toBe(false);
});

it("requires a session with CSRF and rejects untrusted input or domains outside the project", async () => {
  const { db, app, headers, secret, save } = await fixture();
  expect((await app.inject({ method: "PUT", url, payload })).statusCode).toBe(401);
  expect((await app.inject({ method: "PUT", url, headers: { cookie: headers.cookie }, payload })).statusCode).toBe(403);
  expect((await app.inject({ method: "PUT", url, headers: { ...headers, origin: "https://other.example" }, payload })).statusCode).toBe(403);
  const token = await app.inject({
    method: "POST", url: "/api/settings/api-tokens", headers,
    payload: { name: "Restricted domains", access: "write", expiresInDays: 1, currentPassword: secret }
  });
  expect(token.statusCode).toBe(201);
  expect((await app.inject({
    method: "PUT", url, payload, headers: { authorization: "Bearer " + token.json().secret }
  })).statusCode).toBe(403);
  for (const next of [
    { ...forwarding, redirectDomainIds: ["main"] }, { ...forwarding, redirectDomainIds: [alias, alias] },
    { ...forwarding, primaryDomainId: null }, { ...forwarding, url: "https://elsewhere.example" }
  ]) {
    expect((await save(next)).statusCode).toBe(400);
  }
  for (const id of ["foreign", "unknown", "pending", "https://elsewhere.example"]) {
    expect((await save({ ...forwarding, primaryDomainId: id })).statusCode).toBe(409);
    expect((await save({ ...forwarding, redirectDomainIds: [id] })).statusCode).toBe(409);
  }
  expect(db.getDomain("main")?.is_primary).toBe(0);
  db.sqlite.exec("INSERT INTO project_deletions VALUES ('prj_analytics','failed',NULL,datetime('now'),datetime('now'))");
  expect((await save()).statusCode).toBe(409);
});

it("rolls back a failed routing write and rejects stale settings, cleaning up on project deletion", async () => {
  const { db, config, save, initial, analytics } = await fixture();
  const file = config.traefikConfigPath;
  fs.writeFileSync(path.join(config.DATA_DIR, "blocked"), "test");
  config.traefikConfigPath = path.join(config.DATA_DIR, "blocked", "config.yaml");
  expect((await save()).statusCode).toBe(500);
  expect(db.getDomain(alias)?.redirect_to_domain_id).toBeNull();
  expect(analytics.settings(alias).generation).toBe(initial.generation);
  config.traefikConfigPath = file;
  expect((await save()).statusCode).toBe(200);
  expect((await save(direct)).json().code).toBe("FORWARDING_STALE");
  expect(() => db.sqlite.exec("INSERT INTO domain_redirects(project_id,domain_id) VALUES('prj_analytics','foreign')")).toThrow();
  db.deleteDomain(alias);
  expect(db.sqlite.prepare("SELECT 1 FROM domain_redirects").get()).toBeUndefined();
  expect(db.getDomain("main")?.is_primary).toBe(1);
  db.sqlite.exec("DELETE FROM projects WHERE id='prj_analytics'");
  expect(db.sqlite.prepare("SELECT 1 FROM project_primary_domains").get()).toBeUndefined();
  expect(db.sqlite.pragma("foreign_key_check")).toEqual([]);
});
