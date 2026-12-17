# Shelter for Codex

Use a trusted marketplace bundle with Node.js 24+ and Codex. From the directory containing the hidden `.agents` folder, run the following.

```sh
codex plugin marketplace add .
codex plugin add shelter@shelter-tools
```

The ZIP from **Shelter → Settings → API & CLI → AI agents** includes the MCP server. A Git checkout uses an installed `shelter-mcp` executable on PATH. The bundled version needs no global package.

Start a new chat in the app repository. Ask Codex to connect Shelter and identify the current project. Enter the trusted panel origin in the connection dialog. Use the hidden desktop prompt for an existing dedicated token or pair your device in the panel. Start with read access to a single project. Keep credentials, pairing codes and environment values out of chat.

Ask Codex to inspect a failed build, check missing variable names or verify the deployed commit. Changes require an explicit permission and confirmation. A Git deployment fetches the configured remote branch at build time. Local edits are excluded. Disconnect locally and revoke unused grants in Shelter.

[Setup, permissions and troubleshooting](https://github.com/raum-so/shelter/blob/dev/docs/CODEX.md)
