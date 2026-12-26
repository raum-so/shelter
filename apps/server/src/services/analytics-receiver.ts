import { BinaryReader, WireType } from "@bufbuild/protobuf/wire";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { analyticsRouters } from "./analytics-proxy.js";
import { analyticsEligible } from "./analytics-rules.js";
import { AnalyticsStore } from "./analytics-store.js";
import { countDocument, saveTraffic, type TrafficCounts } from "./analytics-traffic.js";
import { updatePending } from "./control-plane-updates.js";

const decompress = promisify(gunzip);
const maxWireBytes = 2 * 1024 * 1024;

// Only traverse the OTLP ExportLogsServiceRequest path to LogRecord.body.string_value.
// Skip resource metadata, attributes, trace IDs and all other protobuf fields.
function* messages(bytes: Uint8Array, field: number): Generator<Uint8Array> {
  const reader = new BinaryReader(bytes);
  while (reader.pos < reader.len) {
    const [number, wire] = reader.tag();
    if (number === field && wire === WireType.LengthDelimited) yield reader.bytes();
    else reader.skip(wire, number, 4);
  }
}

export function decodeDocuments(bytes: Uint8Array) {
  const documents: { router: string; path: string; referrer: unknown }[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let records = 0;
  for (const resource of messages(bytes, 1)) {
    for (const scope of messages(resource, 2)) {
      for (const record of messages(scope, 2)) {
        if (++records > 1024) throw new Error("Too many records");
        const body = messages(record, 5).next().value;
        const text = body && messages(body, 1).next().value;
        if (!text || text.length > 32768) continue;
        const log: unknown = JSON.parse(decoder.decode(text));
        if (!log || typeof log !== "object" || !("RouterName" in log) || typeof log.RouterName !== "string"
          || !("DownstreamStatus" in log) || log.DownstreamStatus !== 200
          || !("RequestPath" in log) || typeof log.RequestPath !== "string" || !log.RequestPath.startsWith("/")) continue;
        const match = /^(analytics-[a-f0-9]{32})@file$/.exec(log.RouterName);
        if (match) documents.push({ router: match[1]!, path: log.RequestPath,
          referrer: "request_Referer" in log ? log.request_Referer : undefined });
      }
    }
  }
  return documents;
}

export function ingestDocuments(db: Database, documents: ReturnType<typeof decodeDocuments>, now = Date.now()) {
  if (!documents.length) return;
  const store = new AnalyticsStore(db);
  db.sqlite.transaction(() => {
    // Match generation-specific names afresh so queued batches from before a
    // reset, pause, protection change or domain deletion cannot reappear.
    const targets = new Map<string, { id: string; hostname: string }>();
    for (const domain of store.enabledDomains()) {
      const settings = store.settings(domain.id);
      if (!settings.enabled || !settings.discovery || !analyticsEligible(db, domain)) continue;
      for (const { name, series } of analyticsRouters(domain.id, settings)) {
        if (series.method === "GET") targets.set(name, domain);
      }
    }
    const grouped = new Map<string, TrafficCounts>();
    for (const { router, path, referrer } of documents) {
      const domain = targets.get(router);
      if (!domain) continue;
      const counts: TrafficCounts = grouped.get(domain.id) ?? new Map();
      countDocument(counts, path, referrer, domain.hostname);
      grouped.set(domain.id, counts);
    }
    for (const [id, counts] of grouped) saveTraffic(db, id, counts, now);
  }).immediate();
}

export function startAnalyticsReceiver(config: AppConfig, db: Database) {
  if (config.ANALYTICS_RECEIVER !== "true") return;
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096 }, async (req, res) => {
    if (req.socket.remoteAddress !== config.TRUSTED_PROXY_IP || req.method !== "POST" || req.url !== "/v1/logs"
      || req.headers["content-type"] !== "application/x-protobuf") {
      res.writeHead(403, { connection: "close" }).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxWireBytes) {
          res.writeHead(413, { connection: "close" }).end();
          return;
        }
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      const body = req.headers["content-encoding"] === "gzip"
        ? await decompress(bytes, { maxOutputLength: 8 * 1024 * 1024 }) : bytes;
      if (server.listening && !updatePending(config)) ingestDocuments(db, decodeDocuments(body));
      res.writeHead(200, { "content-type": "application/x-protobuf" }).end();
    } catch {
      // The input can contain credentials. Never include a record or parse error in logs.
      res.writeHead(400).end();
    }
  });
  server.maxConnections = 4;
  server.on("error", () => console.warn("Web analytics receiver unavailable"));
  server.listen(4318, config.WORKER_CONTROL_IP);
  return server;
}
