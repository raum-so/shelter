import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { conflict, HttpError } from "../lib/errors.js";
import { decryptString, encryptString } from "../lib/security.js";
import type { ModelRuntime } from "./inference-runtime.js";
import { modelId, ModelStore, parseSpec } from "./inference-store.js";

const text = z.string().trim().min(1).max(1500);
export const playgroundRequest = z.strictObject({
  modelId,
  revision: z.number().int().positive(),
  input: z.union([
    z.strictObject({ text, maxTokens: z.number().int().min(1).max(128).default(32) }),
    z.strictObject({
      text,
      labels: z
        .array(z.string().trim().min(1).max(32))
        .min(2)
        .max(8)
        .refine((list) => new Set(list).size === list.length),
    }),
  ]),
});
const result = z.object({
  latency: z.number().nonnegative(),
  output: z.union([z.object({ label: z.string().max(32) }), z.object({ text: z.string().max(4096) })]),
});
const socket = (config: AppConfig) => path.join(config.DATA_DIR, "inference-v1.sock");
async function bounded(stream: http.IncomingMessage, limit: number) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const part of stream) {
    length += part.length;
    if (length > limit) throw new Error();
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}
// The API has no access to the Docker socket. This private, fixed-purpose
// channel carries a single encrypted prediction without writing a queue row.
export async function startPlayground(
  config: AppConfig,
  db: Database,
  runtime: Pick<ModelRuntime, "predict">,
) {
  const file = socket(config);
  const old = await fs.lstat(file).catch(() => null);
  if (old?.isSocket()) await fs.unlink(file);
  else if (old) throw new Error("Playground unavailable");
  const store = new ModelStore(config, db);
  const active = new Set<string>();
  const server = http.createServer({ requestTimeout: 5000, headersTimeout: 3000 }, async (req, res) => {
    let held = "";
    try {
      if (req.method === "HEAD" && req.url === "/ready") {
        res.writeHead(204).end();
        return;
      }
      if (req.method !== "POST" || req.url !== "/predict") throw new Error();
      const sealed = await bounded(req, 16384);
      const raw = JSON.parse(decryptString(sealed, config.APP_SECRET));
      if (!Number.isSafeInteger(raw.at) || Math.abs(Date.now() - raw.at) > 5000) throw new Error();
      const { modelId: id, revision, input } = playgroundRequest.parse(raw.body);
      const model = store.get(id);
      if (
        !model.active_job_id ||
        !model.active_json ||
        model.state !== "ready" ||
        model.revision !== revision
      )
        throw new Error();
      if (active.has(id) || active.size >= 4) {
        res.writeHead(429).end();
        return;
      }
      const spec = parseSpec(model.active_json);
      const classification = "labels" in input;
      if ((spec.task === "classify") !== classification) throw new Error();
      active.add(id);
      held = id;
      const start = Date.now();
      const output = await runtime
        .predict(id, model.active_job_id, spec.task, input)
        .catch((error: unknown) => {
          // A missing route needs a new check before an app can be connected.
          // Leave the last successful test alone for busy or slow requests.
          if (
            error instanceof HttpError &&
            ["MODEL_CHANGED", "MODEL_GATEWAY_UNAVAILABLE"].includes(error.code)
          ) {
            db.sqlite
              .prepare(
                `UPDATE inference_models SET checked_at=NULL
            WHERE id=? AND revision=? AND active_job_id=? AND state='ready'`,
              )
              .run(id, revision, model.active_job_id);
          }
          throw error;
        });
      const data = result.parse({ latency: Date.now() - start, output });
      // Record only that this exact version answered. The input, output and
      // any metadata from the user's text must stay out of durable storage.
      const current = db.sqlite
        .prepare(
          `UPDATE inference_models
        SET checked_at=CASE WHEN checked_at IS NULL OR checked_at<? THEN ? ELSE checked_at END
        WHERE id=? AND revision=? AND active_job_id=? AND state='ready'`,
        )
        .run(
          new Date(Date.now() - 90_000).toISOString(),
          new Date().toISOString(),
          id,
          revision,
          model.active_job_id,
        );
      if (!current.changes) throw new Error();
      res.writeHead(200).end(encryptString(JSON.stringify(data), config.APP_SECRET));
    } catch (error) {
      res.writeHead(error instanceof HttpError && error.code === "MODEL_BUSY" ? 429 : 503).end();
    } finally {
      if (held) active.delete(held);
    }
  });
  server.maxConnections = 8;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(file, resolve);
  });
  await fs.chmod(file, 0o600).catch((error) => {
    server.close();
    throw error;
  });
  return server;
}
// A heartbeat can outlive a worker restart. Check the socket before
// offering a test, without sending model input or triggering inference.
export function playgroundAvailable(config: AppConfig): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        socketPath: socket(config),
        method: "HEAD",
        path: "/ready",
        agent: false,
        signal: AbortSignal.timeout(750),
      },
      (reply) => {
        reply.resume();
        resolve(reply.statusCode === 204);
      },
    );
    req.on("error", () => resolve(false));
    req.end();
  });
}

export async function playground(config: AppConfig, body: z.output<typeof playgroundRequest>) {
  const payload = encryptString(JSON.stringify({ body, at: Date.now() }), config.APP_SECRET);
  try {
    const reply = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(
        {
          socketPath: socket(config),
          method: "POST",
          path: "/predict",
          agent: false,
          signal: AbortSignal.timeout(38000),
          headers: { "Content-Length": Buffer.byteLength(payload) },
        },
        resolve,
      );
      req.on("error", reject);
      req.end(payload);
    });
    if (reply.statusCode !== 200) {
      reply.resume();
      if (reply.statusCode === 429) throw conflict("Try again shortly.", "MODEL_BUSY");
      throw new Error();
    }
    const response = await bounded(reply, 65536);
    return result.parse(JSON.parse(decryptString(response, config.APP_SECRET)));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw conflict("Check the model and try again.", "MODEL_PLAYGROUND_UNAVAILABLE");
  }
}
