import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ToolError } from "./security.js";

const run = promisify(execFile);

// Elicitation forms are visible to the MCP client. Ask only for approval there.
// The actual value travels through a private pipe, never a tool argument,
// client message, command line, log or temporary file.
const dialog = `on run argv
  set answer to display dialog (item 1 of argv) with title "Shelter" default answer "" with hidden answer buttons {"Cancel", "Save"} default button "Save" cancel button "Cancel"
  return text returned of answer
end run`;

export async function readValue(
  serverUrl: string, input: { key: string; projectId: string; target: string }, signal: AbortSignal
) {
  const variable = "SHELTER_MCP_VALUE_" + input.key;
  const supplied = process.env[variable];
  if (supplied !== undefined) return supplied;
  const label = `Shelter · ${serverUrl}\n${input.projectId} · ${input.target}\n${input.key}`;
  return promptHidden(label, signal, `Use a local desktop prompt or supply ${variable} to the local MCP process. Never send its value in chat.`);
}

export async function readAgentToken(serverUrl: string, signal: AbortSignal) {
  const token = (await promptHidden(`Shelter · ${serverUrl}\nEnter a dedicated API token issued by this server.`,
    signal, "Use device pairing or sign in locally using the Shelter CLI.")).trim();
  if (!/^shelter_pat_v1_[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new ToolError("INVALID_TOKEN", "Check the format of your Shelter token.");
  }
  return token;
}

async function promptHidden(label: string, signal: AbortSignal, unavailable: string) {
  const opts = { signal, timeout: 120_000, maxBuffer: 256 * 1024, encoding: "utf8" as const };
  try {
    if (process.platform === "darwin") {
      const { stdout } = await run("/usr/bin/osascript", ["-e", dialog, label], opts);
      return stdout.replace(/\n$/, "");
    }
    if (process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
      const { stdout } = await run("/usr/bin/zenity", ["--password", "--title=" + label.replaceAll("\n", " · ")], opts);
      return stdout.replace(/\n$/, "");
    }
  } catch (error) {
    // execFile failures may contain captured output. Never forward them.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new ToolError("NOT_CONFIRMED", "Local value entry was cancelled or failed. No value was submitted.");
    }
  }
  throw new ToolError("SECRET_UNAVAILABLE", unavailable);
}
