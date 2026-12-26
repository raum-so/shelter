import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { Script } from "node:vm";
import { expect, it, vi } from "vitest";

const script = new Script(readFileSync(new URL("../assets/inference/gateway.cjs", import.meta.url), "utf8"));
const runtime = "shelter-ai-run-" + "0".repeat(31) + "f";
const router = "shelter-ai-router-" + "d".repeat(32);
type GatewayRequest = Readable & Pick<IncomingMessage, "url" | "method" | "headers" | "headersDistinct">;
type Handler = (req: GatewayRequest, res: Partial<ServerResponse>) => Promise<void>;

function gateway(task: "classify" | "generate", relay = "") {
  const handlers = new Map<number, Handler>();
  const http = {
    createServer(...args: [Handler] | [unknown, Handler]) {
      const handler = args.length === 1 ? args[0] : args[1];
      return {
        listen(port: number) { handlers.set(port, handler); },
        setTimeout() {},
      };
    },
  };
  const fetch = vi.fn(async () => Response.json(task === "classify" ? { label: "Billing" } : { content: "Hi" }));
  const key = crypto.randomUUID();
  script.runInNewContext({
    require(name: string) {
      if (name === "node:http") return http;
      if (name === "node:crypto") return crypto;
      if (name === "node:util") return { TextDecoder };
      throw new Error("Unexpected dependency");
    },
    process: {
      env: { KEY: key, UPSTREAM_KEY: crypto.randomUUID(), TASK: task, ROUTER: relay },
      exit() { throw new Error("Rejected configuration"); },
    },
    AbortSignal, Buffer, fetch,
  });
  async function send(port: number, url: string, expected?: string) {
    const body = task === "classify" ? { text: "Invoice", labels: ["Billing", "Delivery"] } : { text: "Hello" };
    const authorization = "Bearer " + key;
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      url, method: url === "/stats" ? "GET" : "POST",
      headersDistinct: { authorization: [authorization] },
      headers: { authorization, "content-type": "application/json", ...(expected && { "x-shelter-expected": expected }) },
    });
    let status = 0;
    let data: unknown;
    await handlers.get(port)!(req, {
      writeHead: vi.fn().mockImplementation((code: number) => { status = code; }),
      end: vi.fn().mockImplementation((value: string) => { data = JSON.parse(value); }),
    });
    return { status, data };
  }
  return { send, fetch };
}

it("keeps the active runtime separate from probes and preserves leading zeroes", async () => {
  const { send, fetch } = gateway("generate");
  expect((await send(8700, "/generate")).status).toBe(503);
  expect((await send(8809, "/probe/" + runtime)).status).toBe(200);
  expect(fetch).toHaveBeenCalledWith("http://" + runtime + ":8080/completion", expect.objectContaining({ redirect: "error" }));
  expect((await send(8809, "/stats")).data).toMatchObject({ active: null });
  expect((await send(8809, "/switch/" + runtime)).data).toEqual({ active: runtime });
  expect((await send(8809, "/stats")).data).toMatchObject({ active: runtime });
  expect((await send(8700, "/generate", "other")).status).toBe(409);
  expect(fetch).toHaveBeenCalledOnce();
  expect((await send(8700, "/generate", runtime)).data).toEqual({ text: "Hi" });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("only accepts exact runtime IDs and the fixed classification destination", async () => {
  const { send, fetch } = gateway("classify");
  for (const name of ["invalid", router, runtime.slice(1), runtime + "0", runtime + "/extra", runtime + "?extra"]) {
    expect((await send(8809, "/switch/" + name)).status).toBe(400);
    expect((await send(8809, "/probe/" + name)).status).toBe(400);
  }
  expect(fetch).not.toHaveBeenCalled();
  expect((await send(8809, "/second/" + runtime)).status).toBe(200);
  expect(fetch).toHaveBeenCalledWith("http://" + runtime + ":8000/classify", expect.objectContaining({ redirect: "error" }));
});

it("limits a relay to its configured private router", async () => {
  expect(() => gateway("generate", runtime)).toThrow("Rejected configuration");
  const { send, fetch } = gateway("classify", router);
  expect((await send(8809, "/switch/" + runtime)).status).toBe(404);
  expect((await send(8700, "/classify")).status).toBe(200);
  expect(fetch).toHaveBeenCalledWith("http://" + router + ":8700/classify", expect.objectContaining({ redirect: "error" }));
});
