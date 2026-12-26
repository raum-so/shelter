import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { afterEach, expect, it } from "vitest";
import { parse } from "yaml";
import { loadConfig } from "../src/config.js";
import { Database } from "../src/lib/database.js";
import { analyticsRouters } from "../src/services/analytics-proxy.js";
import { decodeDocuments, ingestDocuments } from "../src/services/analytics-receiver.js";
import { AnalyticsStore } from "../src/services/analytics-store.js";
import { reconcileRouting } from "../src/services/routing.js";
import { seedAnalytics } from "./fixtures/analytics.js";

const id = "dom_analytics";
const now = Date.UTC(2026, 8, 1, 13, 30);
const close: Array<() => void> = [];
afterEach(() => close.splice(0).forEach(fn => fn()));

function context() {
  const config = loadConfig({ NODE_ENV: "test", ADMIN_EMAIL: "admin@example.org",
    DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "shelter-traffic-")) });
  const db = new Database(config);
  close.push(() => { db.close(); fs.rmSync(config.DATA_DIR, { recursive: true, force: true }); });
  const initial = seedAnalytics(db);
  const store = new AnalyticsStore(db);
  const rules = { enabled: true, discovery: true, pages: [], goals: initial.goals };
  const enable = () => store.configure(id, rules, now - 1000);
  const rows = () => store.report(id, "24h", now).traffic.rows;
  const routes = () => {
    reconcileRouting(config, db);
    return parse(fs.readFileSync(config.traefikConfigPath, "utf8")).http.routers;
  };
  return { db, store, rows, enable, routes, initial };
}

function encode(log: unknown) {
  const bytes = Buffer.from(JSON.stringify(log));
  return [1, 5, 2, 2, 1].reduce<Uint8Array>((body, field) =>
    new BinaryWriter().tag(field, WireType.LengthDelimited).bytes(body).finish(), bytes);
}

it("only exports opted-in GET routers and refuses stale generations, POSTs and non-200s", () => {
  const { db, store, enable, rows, initial, routes } = context();
  const old = analyticsRouters(id, initial)[0]!.name;
  expect(routes()[old].observability.accessLogs).toBe(false);
  const routers = analyticsRouters(id, enable());
  const all = routes();
  for (const { name, series } of routers) expect(all[name].observability.accessLogs).toBe(series.method === "GET");
  const router = routers[0]!.name;
  const post = routers.find(r => r.series.method === "POST")!.name;
  const log = { RouterName: router + "@file", RequestPath: "/blog/new/?utm_source=weekly&ignored=x",
    request_Referer: "https://news.example.com/path?private=x", DownstreamStatus: 200 };
  expect(decodeDocuments(encode({ ...log, DownstreamStatus: 404 }))).toEqual([]);
  expect(decodeDocuments(encode({ ...log, RouterName: "panel@file" }))).toEqual([]);
  expect(() => decodeDocuments(Uint8Array.of(10, 50))).toThrow();
  const docs = decodeDocuments(encode(log));
  ingestDocuments(db, [...docs, ...docs, ...[post, old].map(name => ({ ...docs[0]!, router: name }))], now);
  expect(rows()).toEqual([
    { dimension: "page", value: "/blog/new", total: 2 },
    { dimension: "referrer", value: "example.com", total: 2 },
    { dimension: "utm_source", value: "weekly", total: 2 },
  ]);
  expect(store.report(id, "24h", now).series.every(s => s.total === 0)).toBe(true);
  store.reset(id);
  ingestDocuments(db, docs, now);
  expect(rows()).toEqual([]);
  const active = analyticsRouters(id, store.settings(id))[0]!.name;
  db.sqlite.exec("UPDATE domains SET password_protection_enabled=1");
  ingestDocuments(db, [{ ...docs[0]!, router: active }], now);
  expect(rows()).toEqual([]);
});

it("groups only allowed labels, suppresses identifiers and prunes old aggregates", () => {
  const { db, store, enable, rows } = context();
  const router = analyticsRouters(id, enable())[0]!.name;
  ingestDocuments(db, [
    { router, path: "/sale?utm_campaign=Summer+Sale&utm_content=hero&utm_term=red&utm_id=summer&utm_medium=email&utm_source=ignored&utm_source=other", referrer: null },
    { router, path: "/reset/private-code?utm_term=person%40example.org&email=private", referrer: "https://studio.example/path" },
    { router, path: "/shop/12345?utm_content=123456789012", referrer: "http://127.0.0.1" },
    { router, path: "/%xx", referrer: "invalid" }
  ], now);
  expect(rows()).toEqual(expect.arrayContaining([
    { dimension: "page", value: "/reset/:private", total: 1 },
    { dimension: "page", value: "/shop/:id", total: 1 },
    { dimension: "utm_campaign", value: "Summer Sale", total: 1 },
    { dimension: "utm_medium", value: "email", total: 1 },
    { dimension: "referrer", value: ":direct", total: 1 },
    { dimension: "referrer", value: ":internal", total: 1 },
    { dimension: "referrer", value: ":hidden", total: 2 },
  ]));
  expect(JSON.stringify(rows())).not.toMatch(/private-code|12345|person|ignored|utm_source|127\.0|%xx/);
  store.prune(now + 31 * 86400000);
  expect(rows()).toEqual([]);
});

it("bounds new keys, keeps totals and removes a deleted domain's aggregates", () => {
  const { db, enable, rows } = context();
  const router = analyticsRouters(id, enable())[0]!.name;
  ingestDocuments(db, Array.from({ length: 520 }, (_, i) => ({ router, path: "/article-" + i, referrer: null })), now);
  expect(rows()).toContainEqual({ dimension: "page", value: ":other", total: 8 });
  expect(rows().filter(r => r.dimension === "page")).toHaveLength(513);
  db.sqlite.exec("DELETE FROM domains");
  expect(rows()).toEqual([]);
});
