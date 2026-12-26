import { parse } from "tldts";
import type { Database } from "../lib/database.js";

export const TRAFFIC_SCHEMA = `
CREATE TABLE IF NOT EXISTS analytics_traffic (
  domain_id TEXT NOT NULL REFERENCES analytics_domains(domain_id) ON DELETE CASCADE,
  bucket INTEGER NOT NULL,
  dimension TEXT NOT NULL,
  label TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0),
  UNIQUE(domain_id, bucket, dimension, label)
);
CREATE INDEX IF NOT EXISTS analytics_traffic_expiry ON analytics_traffic(bucket);
`;

const tags = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "utm_id", "utm_source_platform", "utm_creative_format", "utm_marketing_tactic"] as const;
type Dimension = "page" | "referrer" | typeof tags[number];
export type TrafficCounts = Map<Dimension, Map<string, number>>;

function sensitive(value: string) {
  return /(?:\d{7,}|[a-f0-9]{12,}|[a-z0-9]{24,}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|\b\d{1,3}(?:\.\d{1,3}){3}\b)/i.test(value);
}

function pageLabel(path: string) {
  if (!path.startsWith("/") || path.length > 512) return ":hidden";
  const parts = path.split("/").filter(Boolean);
  if (parts.length > 10) return ":hidden";
  const result = [];
  for (const raw of parts) {
    let part: string;
    try { part = decodeURIComponent(raw).normalize("NFC"); } catch { return ":hidden"; }
    if (!/^[\p{L}\p{N}_.~-]{1,72}$/u.test(part) || /^\.+$/.test(part) || sensitive(part) || /^\d+$/.test(part)) {
      result.push(":id");
    } else {
      result.push(part);
      if (/^(?:account|admin|auth|callback|confirm|invite|login|magic-link|oauth|password|profile|reset(?:-password)?|session|token|users?|verify)$/i.test(part)) {
        if (result.length < parts.length) result.push(":private");
        break;
      }
    }
  }
  return "/" + result.join("/");
}

function referrerLabel(raw: unknown, hostname: string) {
  if (!raw) return ":direct";
  if (typeof raw !== "string" || raw.length > 2048) return ":hidden";
  try {
    const url = new URL(raw);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return ":hidden";
    if (url.hostname === hostname) return ":internal";
    const host = parse(url.hostname);
    if (!host.isIcann || !host.domain || sensitive(host.domain)) return ":hidden";
    return host.domain;
  } catch {
    return ":hidden";
  }
}

// Aggregate dimensions independently. No stored tuple joins a page to a source or a visitor.
export function countDocument(counts: TrafficCounts, target: string, referrer: unknown, hostname: string) {
  function count(key: Dimension, label: string) {
    const values = counts.get(key) ?? new Map<string, number>();
    values.set(label, (values.get(label) ?? 0) + 1);
    counts.set(key, values);
  }
  const [path, query] = target.split("?", 2);
  count("page", pageLabel(path ?? ""));
  count("referrer", referrerLabel(referrer, hostname));
  if (!query || query.length > 4096) return;
  const params = new URLSearchParams(query);
  for (const tag of tags) {
    const values = params.getAll(tag);
    const value = values[0]?.trim().normalize("NFC");
    if (values.length !== 1 || !value) continue;
    if (/^[\p{L}\p{M}\p{N} ._~+-]{1,80}$/u.test(value) && !sensitive(value)) count(tag, value);
  }
}

// Called inside the same immediate transaction as the domain/generation check.
export function saveTraffic(db: Database, domainId: string, counts: TrafficCounts, now: number) {
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  const keys = db.sqlite.prepare("SELECT label FROM analytics_traffic WHERE domain_id=? AND bucket=? AND dimension=?").pluck();
  const add = db.sqlite.prepare(`
    INSERT INTO analytics_traffic(domain_id,bucket,dimension,label,amount) VALUES (?,?,?,?,?)
    ON CONFLICT(domain_id,bucket,dimension,label) DO UPDATE SET amount=amount+excluded.amount
  `);
  for (const [dimension, values] of counts) {
    const known = new Set(keys.all(domainId, hour, dimension));
    const limit = dimension === "page" ? 512 : 80;
    for (const [label, amount] of values) {
      const key = known.size >= limit && !known.has(label) ? ":other" : label;
      known.add(key);
      add.run(domainId, hour, dimension, key, amount);
    }
  }
}

export function trafficReport(db: Database, domainId: string, start: number, now: number) {
  const rows = db.sqlite.prepare(`
    WITH totals AS (
      SELECT dimension,label,SUM(amount) AS amount FROM analytics_traffic
      WHERE domain_id=? AND bucket>=? AND bucket<=? GROUP BY dimension,label
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY dimension ORDER BY amount DESC,label) AS position FROM totals
    )
    SELECT dimension, CASE WHEN position>1000 THEN ':other' ELSE label END AS value, SUM(amount) AS total
    FROM ranked GROUP BY dimension,value ORDER BY total DESC,value
  `).all(domainId, start, now) as { dimension: Dimension; value: string; total: number }[];
  return { start, rows };
}
