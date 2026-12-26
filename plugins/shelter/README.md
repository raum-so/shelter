# Shelter for Codex

Use a trusted marketplace bundle with Node.js 24+ and Codex. From the directory containing the hidden `.agents` folder, run the following.

```sh
codex plugin marketplace add .
codex plugin add shelter@shelter-tools
```

The ZIP from **Shelter → Settings → AI & access → AI agents** includes the MCP server. A Git checkout uses an installed `shelter-mcp` executable on PATH. The bundled version needs no global package.

Start a new chat in the app repository. Ask Codex to connect Shelter and identify the current project. Enter the trusted panel origin in the connection dialog. Use the hidden desktop prompt for an existing dedicated token or pair your device in the panel. Start with read access to a single project. Keep credentials, pairing codes and environment values out of chat.

Ask Codex to inspect a failed build, check missing variable names or verify the deployed commit. Changes require an explicit permission and confirmation. A Git deployment fetches the configured remote branch at build time. For a small local app, ask for a file preview. Inspect the proposed names, then explicitly approve publishing the reviewed files to an upload project. This needs upload and deployment permissions. Disconnect locally and revoke unused grants in Shelter.

Ask Codex to diagnose a live route, review the primary domain, compare opted-in traffic, connect an app to Supabase, verify a backup in isolation or check a public Hugging Face repository against your server. Available tools follow the connected server's features and your grant. Model access and traffic require separate permissions. Test examples are fixed. Manage private prompts, credentials and provider setup in the panel.

A plan is an opportunity to review changes. An accepted operation can still fail while running. Ask Codex to follow the same plan ID through completion and inspect the result before retrying.

[Setup, permissions and troubleshooting](https://github.com/raum-so/shelter/blob/dev/docs/CODEX.md)

Use `shelter_project_card` with a hostname or project ID to open the inline
production view, including the active version, last attempt, and recent deployments.
The local plugin advertises its tools before pairing so an existing Codex chat can
use them as soon as pairing completes. Every call checks the current grant.
