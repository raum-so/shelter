import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { expect, it, vi } from "vitest";

const control = new Script(readFileSync(new URL("../assets/inference/control.cjs", import.meta.url), "utf8"));
const target = "shelter-ai-run-" + "a".repeat(32);

async function invoke(path: string, warm: boolean, status: number) {
  const request = vi
    .fn(async () => Response.json({ result: 4, latency: 23 }))
    .mockResolvedValueOnce(Response.json({}, { status }));
  const write = vi.fn();
  const pause = vi.fn(async () => {});
  const process = { env: { CONTROL: path, WARM: warm ? "1" : "0" }, stdout: { write }, exitCode: 0 };
  await control.runInNewContext({
    AbortSignal,
    process,
    fetch: request,
    require: (id: string) => {
      if (id !== "node:timers/promises") throw new Error();
      return { setTimeout: pause };
    },
  });
  return { request, write, pause, status: process.exitCode };
}

it("reuses the loopback client for a synthetic cold probe until it actually answers", async () => {
  const flow = await invoke("probe/" + target, true, 503);
  expect(flow.status).toBe(0);
  expect(flow.request).toHaveBeenCalledTimes(2);
  expect(flow.request).toHaveBeenCalledWith(
    "http://127.0.0.1:8809/probe/" + target,
    expect.objectContaining({ redirect: "error", method: "POST" }),
  );
  expect(flow.pause).toHaveBeenCalledWith(1000);
  expect(flow.write).toHaveBeenCalledWith(JSON.stringify({ result: 4, latency: 23 }));
});

it.each([
  ["switch/" + target, true, 503, 3],
  ["stats", true, 503, 3],
  ["probe/" + target, false, 503, 3],
  ["probe/" + target, true, 429, 29],
  ["second/" + target, true, 401, 3],
] as const)("never replays %s after a non-retryable response", async (path, warm, code, expected) => {
  const flow = await invoke(path, warm, code);
  expect(flow.status).toBe(expected);
  expect(flow.request).toHaveBeenCalledOnce();
  expect(flow.pause).not.toHaveBeenCalled();
  expect(flow.write).not.toHaveBeenCalled();
});

it("pins the same patched CPU build of PyTorch for both Laya images", () => {
  const asset = (file: string) => readFileSync(new URL("../assets/inference/laya/" + file, import.meta.url), "utf8");
  const pins = asset("requirements.txt").split("\n").filter((line) => line.startsWith("torch=="));
  expect(pins).toHaveLength(1);
  const version = /^torch==(\d+)\.(\d+)\.(\d+)$/.exec(pins[0]!);
  expect(version).not.toBeNull();
  const major = Number(version![1]);
  const minor = Number(version![2]);
  expect(major > 2 || (major === 2 && minor >= 13)).toBe(true);
  for (const file of ["Dockerfile", "Dockerfile.managed"]) {
    expect(asset(file)).toContain("--index-url https://download.pytorch.org/whl/cpu " + pins[0] + " &&");
  }
});
