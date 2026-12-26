# Shelter MCP

Run Shelter tools in Codex or another MCP client with Node.js 24 or newer. Use the tested package from a trusted Shelter build. The bundled Codex marketplace already includes the executable.

```sh
shelter-mcp login --server https://panel.example.com
codex mcp add shelter -- shelter-mcp stdio
```

Pair your own device in **Settings → AI & access → AI agents**. The plugin also supports interactive setup with `shelter_connect`. Local agent credentials are separate from the CLI, which is used as a fallback. Run `shelter-mcp logout` to remove the agent file. Revoke the grant in Shelter to disable it on all clients.

Use `--read-only` for diagnosis. Changes require a dedicated permission and a client supporting interactive MCP form elicitation. The optional HTTP bridge is single-operator, loopback-only and read-only by default. See the [operator guide](https://github.com/raum-so/shelter/blob/dev/docs/CODEX.md) before enabling it.
