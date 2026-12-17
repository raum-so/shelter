import { setTimeout as pause } from "node:timers/promises";
import { readResponse } from "./response.js";
import { normalizeServerUrl } from "./config.js";

export interface Pairing {
  serverUrl: string;
  verificationUrl: string;
  code: string;
}

// Pairing takes place before authentication. In particular a CLI login to a
// different host must never include an existing bearer or follow a redirect.
export async function pairDevice(
  url: string,
  present: (pairing: Pairing) => Promise<boolean>,
  send: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<string> {
  const serverUrl = normalizeServerUrl(url);
  const post = async (path: string, body: object) => {
    const timeout = AbortSignal.timeout(15_000);
    const response = await send(serverUrl + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
    if (!response.ok) throw new Error("Pairing failed or expired. Check the server and start a new login.");
    return JSON.parse(await readResponse(response, 4096)) as Record<string, unknown>;
  };
  const { device, code } = await post("/api/agents/devices", {});
  if (typeof device !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(device)
    || typeof code !== "string" || !/^[A-F0-9]{10}$/.test(code)) throw new Error("Invalid pairing response.");
  const deadline = Date.now() + 600_000;
  const accepted = await present({ serverUrl, code, verificationUrl: serverUrl + "/settings/api?agent=pair" });
  if (!accepted) throw new Error("Pairing cancelled.");
  while (Date.now() < deadline) {
    const response = await post("/api/agents/devices/exchange", { device });
    if (response.pending === false && typeof response.token === "string" && /^shelter_pat_v1_[A-Za-z0-9_-]{43}$/.test(response.token)) {
      return response.token;
    }
    if (response.pending !== true) throw new Error("Invalid device response.");
    await pause(3000, undefined, { signal });
  }
  throw new Error("Pairing expired.");
}
