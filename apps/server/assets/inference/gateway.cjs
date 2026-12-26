// A router can only reach one private model. A relay belongs to one app.
// Neither emits request logs. The control listener binds to loopback only.
const http = require("node:http");
const crypto = require("node:crypto");
const { TextDecoder } = require("node:util");
const router = process.env.ROUTER;
const relay = Boolean(router);
if (relay && !/^shelter-ai-router-[a-f0-9]{32}$/.test(router)) process.exit(1);
const credential = process.env.KEY;
const upstreamKey = process.env.UPSTREAM_KEY;
const task = process.env.TASK;
const path = "/" + task;
if (!["classify", "generate"].includes(task) || !credential || !upstreamKey) process.exit(1);
const hash = (value) => crypto.createHash("sha256").update(value).digest();
const expected = hash("Bearer " + credential);
const send = (res, status, data = {}) => {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...(status === 429 ? { "Retry-After": "3" } : {}),
  });
  res.end(JSON.stringify(data));
};
// Keep the job's numeric ID across the control boundary. The gateway owns
// the Docker hostname, port and path for every outbound request.
const runtimeName = (id) => id === null ? null : "shelter-ai-run-" + id.toString(16).padStart(32, "0");
let activeId = null,
  busy = false,
  windowStart = 0,
  used = 0;
const stats = { busy: 0, failed: 0, completed: 0, latencies: [] };

async function read(stream, limit) {
  let total = 0;
  const chunks = [];
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > limit) throw new Error();
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)));
}
function valid(value) {
  if (typeof value?.text !== "string" || !value.text.trim() || value.text.length > 1500) return false;
  const keys = Object.keys(value);
  if (task === "generate")
    return (
      keys.every((k) => ["text", "maxTokens"].includes(k)) &&
      (value.maxTokens === undefined ||
        (Number.isInteger(value.maxTokens) && value.maxTokens >= 1 && value.maxTokens <= 128))
    );
  return (
    keys.length === 2 &&
    Array.isArray(value.labels) &&
    value.labels.length >= 2 &&
    value.labels.length <= 8 &&
    value.labels.every((l) => typeof l === "string" && l.trim() && l === l.trim() && l.length <= 32) &&
    new Set(value.labels).size === value.labels.length
  );
}
async function request(host, endpoint, body) {
  const response = await fetch("http://" + host + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + upstreamKey },
    redirect: "error",
    signal: AbortSignal.timeout(relay ? 32_000 : 30_000),
    body: JSON.stringify(body),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Object.assign(new Error(), {
      status: [413, 422, 429].includes(response.status) ? response.status : 503,
    });
  }
  return read(response.body, 32768);
}
async function predict(jobId, input) {
  if (relay) return request(router + ":8700", path, input);
  const target = runtimeName(jobId);
  if (!target) throw new Error();
  if (task === "classify") {
    const data = await request(target + ":8000", path, input);
    if (!input.labels.includes(data.label)) throw new Error();
    return { label: data.label };
  }
  const data = await request(target + ":8080", "/completion", {
    prompt: input.text,
    n_predict: input.maxTokens ?? 64,
    stream: false,
    cache_prompt: false,
    temperature: 0,
  });
  if (typeof data.content !== "string" || !data.content.trim()) throw new Error();
  return { text: data.content.slice(0, 4096) };
}
async function execute(jobId, input, res, example = false) {
  if (busy) {
    if (!example) stats.busy++;
    return send(res, 429);
  }
  busy = true;
  const start = Date.now();
  try {
    const output = await predict(jobId, input);
    const latency = Date.now() - start;
    if (example) {
      // Only a fixed classification or a count leaves the synthetic probe.
      const result = task === "classify" ? output.label : output.text.trim().length;
      return send(res, 200, { result, latency });
    }
    stats.latencies = [...stats.latencies.slice(-63), latency];
    stats.completed++;
    send(res, 200, output);
  } catch (error) {
    if (!example) {
      if (error.status === 429) stats.busy++;
      else stats.failed++;
    }
    send(res, error.status ?? 503);
  } finally {
    busy = false;
  }
}

const server = http.createServer(
  { maxHeaderSize: 4096, requestTimeout: 10000, headersTimeout: 5000 },
  async (req, res) => {
    if (req.method !== "POST" || req.url !== path) return send(res, 404);
    if (
      req.headersDistinct.authorization?.length !== 1 ||
      !crypto.timingSafeEqual(expected, hash(req.headers.authorization ?? ""))
    )
      return send(res, 401);
    if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") return send(res, 415);
    if (Date.now() - windowStart >= 60_000) {
      windowStart = Date.now();
      used = 0;
    }
    if (++used > (relay ? 20 : 240)) {
      stats.busy++;
      return send(res, 429);
    }
    if (Number(req.headers["content-length"]) > 8192) return send(res, 413);
    let input;
    try {
      input = await read(req, 8192);
    } catch {
      return send(res, 400);
    }
    if (!valid(input)) return send(res, 422);
    // Compare immediately before dispatch, after the complete body has arrived.
    const target = req.headers["x-shelter-expected"];
    if (!relay && target !== undefined && target !== runtimeName(activeId)) return send(res, 409);
    return execute(activeId, input, res);
  },
);
server.maxConnections = 32;
server.setTimeout(35000);
server.listen(8700, "0.0.0.0");

http
  .createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/stats") return send(res, 200, { ...stats, active: runtimeName(activeId) });
    if (relay || req.method !== "POST") return send(res, 404);
    const match = /^\/(probe|switch|second)\/shelter-ai-run-([a-f0-9]{32})$/.exec(req.url);
    if (!match) return send(res, 400);
    const [, action, hex] = match;
    const jobId = BigInt("0x" + hex);
    if (action === "switch") {
      activeId = jobId;
      return send(res, 200, { active: runtimeName(activeId) });
    }
    const second = action === "second";
    const sample =
      task === "classify"
        ? {
            text: second ? "Where is my package?" : "I need a copy of my invoice.",
            labels: ["Billing", "Delivery"],
          }
        : {
            text: second ? "Counting in order: one, two, three," : "The capital of France is",
            maxTokens: 12,
          };
    return execute(jobId, sample, res, true);
  })
  .listen(8809, "127.0.0.1");
