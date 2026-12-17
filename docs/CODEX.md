# Shelter for Codex

Connect Codex directly to a self-hosted Shelter installation. The plugin includes a local Model Context Protocol (MCP) server and four skills for setup, deployment, troubleshooting and administration. Shelter operations use typed tools. You can inspect a failure, compare it with local code, deploy a remote branch and follow the result without automating the dashboard.

## Install from your own server

Use a trusted Shelter build that includes **Settings → API & CLI → AI agents**, Node.js 24 or newer and a Codex client with plugin and MCP form support. The ZIP includes the executable and all of its runtime dependencies. You do not need to install an npm package.

1. Choose **Install the Codex plugin → Download plugin**. Extract the ZIP into its own persistent directory. Keep the hidden `.agents` folder.
2. Run the following in the extracted directory.

   ```sh
   codex plugin marketplace add .
   codex plugin add shelter@shelter-tools
   ```

3. Start a Codex chat and ask it to connect to your trusted panel, for example “Connect Shelter at https://panel.example.com.” The plugin opens the Shelter sign-in page on macOS and Linux desktops. Check that the browser shows your installation.
4. Sign in if prompted. On the consent screen select projects and databases, or explicitly grant all current and future resources of either type. Choose permissions and confirm with your administrator password in Shelter. Codex receives the authorization automatically.
5. Return to Codex and ask it to list projects. If the browser was closed during sign-in, ask Codex to restart the connection. Refresh MCP discovery or start a new chat if your client cached the initial tool list.

Browser sign-in starts from the Codex chat and does not require the MCP approval dialog. Mutation tools still require interactive confirmation. The legacy device-code and hidden token options remain available through the interactive form. The CLI login is also recognized automatically. Use a new agent grant to change permissions.

Only pair a code from a session you started. Never send a token, password, pairing code, variable value or session cookie in chat. Do not authorize a server address supplied by an untrusted repository.

## Use it

| Ask Codex | What to check |
| --- | --- |
| “Which Shelter project is this repository linked to?” | Origin, branch, application root, candidate project IDs and local HEAD |
| “Why did the last build fail? Fix it locally and run the tests.” | Failure category, bounded logs, deployed commit, live deployment and local changes |
| “Check the environment for the preview of this app.” | Missing names and the isolated preview environment |
| “Deploy this project's configured branch and verify the active commit.” | Production target, current release, operator approval, new deployment ID and SHA |
| “Roll back to the last healthy image.” | Exact ready production image, new deployment ID and final active version |
| “Show the last backup for this database.” | Granted instance, job and backup metadata, completion and version |

For a Git project, Shelter fetches the configured **remote branch at build time**. Uncommitted changes and commits that exist only locally are excluded. A new push may move the branch between review and fetch. A configured push webhook may already have queued a build. An upload project reuses its saved source archive. Do not treat a successful local build or an accepted job as a successful rollout.

The deployment skill checks the selected app, tests and build, required keys and live state. It follows the deployment until terminal, checks `activeDeploymentId` and compares the resulting SHA. After a failure the previous version may still be serving traffic. Cancellation is cooperative and stops being available during atomic activation. Rollback queues a new deployment of a retained image. It leaves database state unchanged. Verify public reachability separately if required.

### Workspaces and monorepos

Codex can start the plugin in its installation directory. The plugin asks you to approve the actual repository with `shelter_use_workspace` before inspecting it. The selection applies to one session and server. A direct stdio server uses its working directory by default. Remote connections have no local filesystem access. You can pass a credential-free Git URL, branch and application root to `shelter_find_project` without workspace access.

1. `shelter_link_project` stores an explicit mapping under the local Shelter configuration directory, keyed by server origin and canonical workspace path.
2. Without a local link, an optional `.shelter/project.json` in the workspace can suggest a project. No additional fields are accepted.
3. Otherwise the plugin matches Git origin, branch and optional root. GitHub SSH and HTTPS forms are comparable. The local remote and Git credentials stay on the workstation.
4. For an upload project, an approved local link can identify the project in a Git checkout. Deployments still use the stored archive.
5. Choose the root explicitly when multiple applications share a repository. Resolve stale mappings, branch differences and conflicting remotes before making changes. No repository file selects a server or grants authority.

```json
{
  "version": 1,
  "projectId": "prj_123",
  "rootDirectory": "apps/web"
}
```

Analysis sends supported relative paths, a reduced dependency and script inventory, literal framework output hints and names from example environment files. It does not execute build scripts or configuration modules. Real environment files, script bodies, example values, application source and symlinks are excluded. The scan is limited to 10 levels, 10,000 entries, 1,000 facts, 64 KiB per input file and 512 KiB of fact content. Results are advisory. Review dynamic configuration and compare required key names from the application before deploying. The worker inspects the actual source again.

## Permissions

An agent receives `agent:read` and only the extra permissions selected during setup. A grant initially names up to 50 projects and 50 instances. An empty list grants no access to existing resources of that type. New resources created through this grant are added to it. The administrator can instead choose **All current and future projects**, **All current and future databases**, or both. These independent choices are checked at request time and only expand resource visibility. They leave the action permissions and expiry unchanged. Grants expire in 1–365 days. The wizard defaults to 30 days.

| Profile | Included permissions |
| --- | --- |
| Observer | Read granted projects, deployments, redacted build logs, variable names, domains, previews and selected database metadata. Analyze reduced manifests. |
| Developer | Observer plus `agent:deploy`, `agent:cancel` and `agent:preview` |
| Operator | Developer plus `agent:rollback`, `agent:runtime` and installation-wide `agent:host` |

Customize the profile before granting access. Production and preview changes have separate checks.

| Permission | Additional capability |
| --- | --- |
| `agent:deploy` | Deploy the current source to production |
| `agent:cancel` | Cancel a build. Preview builds also require `agent:preview` |
| `agent:rollback` | Queue an eligible production image |
| `agent:preview` | Change GitHub PR preview settings or close previews. Disabling closes all previews. PR events trigger new builds. |
| `agent:runtime` | Read bounded runtime logs and the latest sample for the active deployment only |
| `agent:host` | Read the latest reduced server capacity sample |
| `agent:create` | Create a public HTTPS Git project and start its initial deployment. Also requires `agent:deploy` |
| `agent:domains` | Add, verify or remove domain bindings using Shelter ownership, collision and TLS checks |
| `agent:environment` | Set one named variable while preserving the others. Preview variables also require `agent:preview` |
| `agent:supabase` | Start, stop and back up granted instances. Connect an app with `agent:environment`. Provision a new instance and its domains with both `agent:environment` and `agent:domains`. |
| `agent:restore` | Restore a ready, version-compatible backup for the selected instance. Also requires `agent:supabase` |
| `agent:delete` | Request irreversible project deletion |

The plugin never exposes an arbitrary HTTP or shell tool. It cannot change account security, manage provider credentials, read stored variable values, retrieve private database keys, or install control-plane updates. Administrator sessions retain those duties. Manage device grants under **AI agents**. To change privileges, revoke the existing grant and issue a new one. Revocation applies to subsequent requests. Previously queued work may continue.

### Approvals and recovery

Shelter checks token scope and resource membership for every request. A change starts with a plan tied to the issuing token, normalized operation and current target. The plugin asks for a decision in the MCP client's native form. Only the operator can supply the decision through that interface. Removal of a domain, project deletion and database restore require the exact target text. A rejected or cancelled prompt never submits an approved change.

The server checks permissions and the target snapshot again, then consumes the five-minute plan atomically. A changed target requires a fresh review. After a timeout, call `shelter_get_action` with the plan ID and inspect the project or job. Never replay a mutation with an uncertain outcome. Plan records are pruned on new requests after 24 hours. **Security activity** records agent identifiers and operations without request bodies.

**Trust boundary.** Interactive approval is enforced by this MCP server. The underlying agent bearer can call the scoped plan and execution API directly, including supplying its own decision. A compromised workstation, MCP client or token holder can exercise the entire grant. Use narrow, short-lived grants, protect local files and review destructive actions carefully. Treat provider output, repository metadata and logs as untrusted. Redaction reduces risk but cannot identify every secret.

### Variables, domains and databases

`shelter_set_environment` accepts only project, key and target. After approval, an independent local system prompt collects the value on macOS or Linux with `/usr/bin/zenity`. A separately managed stdio process can receive `SHELTER_MCP_VALUE_<KEY>` from a trusted secret manager instead. This is also the option for headless systems or multiline values. A configured variable takes precedence over the prompt. Desktop clients may filter inherited environment variables. Never save secrets in plugin manifests. Check the key name after saving and deploy separately when necessary. Production settings are never inherited by previews.

Inspect external domains with `shelter_list_domains`. The response includes the public DNS instructions where applicable. The customer publishes the required records, then `shelter_verify_domain` checks ownership and provisioning. Verify TLS and routing before declaring success. See [external domains](EXTERNAL-DOMAINS.md).

Check database dependencies before a stop, cold backup or restore. Other applications can share the instance. Use `shelter_get_supabase` to follow the returned job ID and verify backup availability. Restoring replaces data and storage. See [managed Supabase](SUPABASE.md) for downtime and recovery details.

## Other clients and older servers

Build from a trusted checkout with `npm ci` and `npm run mcp:pack`. To install the separate executable for another client, run the following from the repository root.

```sh
npm install --global --offline --ignore-scripts ./dist/mcp/shelter-mcp.tgz
shelter-mcp login --server https://panel.example.com
```

Configure your client to run `shelter-mcp stdio`. With Codex you can run `codex mcp add shelter -- shelter-mcp stdio` if you only need the server. Avoid registering both the plugin and the standalone server. `--read-only` disables changes. Clients without form support get read tools only.

The local process checks explicit `SHELTER_URL` and `SHELTER_TOKEN` overrides, then `$XDG_CONFIG_HOME/shelter/agent.json` (normally `~/.config/shelter/agent.json`), then the Shelter CLI login in `config.json`. Protect these files. `shelter_disconnect` and `shelter-mcp logout` remove only the local agent login. CLI credentials and environment overrides are independent. Revoke the grant on the server if the device is lost or compromised.

Older installations can use a dedicated `projects:read` token through the existing CLI login or hidden desktop prompt. This legacy grant reads **all projects**. Only supported read operations are available. Legacy build logs start at the supplied cursor, defaulting to the beginning. Agent-only features require an updated server. The plugin refuses broad management and mixed tokens.

### Optional private HTTP bridge

Run `shelter-mcp serve --origin https://gateway.example.com --port 7081` with a dedicated upstream agent login and an independent `SHELTER_MCP_GATEWAY_TOKEN` from a secret manager. Use at least 32 cryptographically random bytes encoded as hex or base64url. The bridge listens only on `127.0.0.1`. Place it behind a trusted TLS proxy at `/mcp`. Preserve the exact public Host, Origin when present, bearer, MCP session headers and event streams. Disable proxy buffering and credential logging. Reject direct public access to the listener.

The downstream client sends the gateway key as a bearer. It never receives the upstream token. All callers share one operator's privileges. This is a private single-operator bridge without multi-tenant identity or OAuth discovery. Use stdio for desktop pairing, repository analysis, local links and environment writes. HTTP is read-only unless launched with `--allow-writes` and a form-capable client. Idle sessions expire after 15 minutes. Rotate both credentials and restart the process after a compromise.

## Build, distribute and upgrade

- `npm run build:plugin` runs as part of `npm run build` and before `npm run dev`. It produces the panel download at `apps/server/dist/shelter-codex.zip` and an unpacked self-contained marketplace at `dist/marketplace`. Use `codex plugin marketplace add ./dist/marketplace` from the repository root for local development.
- `npm run test:codex` runs an optional client integration test with the installed Codex CLI on macOS or Linux. It uses a temporary home, an ephemeral app-server thread, simulated operator decisions and a loopback Shelter API. No model turn, personal profile or live provider account is needed. It exercises the experimental app-server tool protocol, which may change between CLI versions.
- `npm run mcp:pack` produces `dist/mcp/shelter-mcp.tgz`, `dist/mcp/shelter-codex.zip` and SHA-512 integrity values in `dist/mcp/metadata.json`. The package and bundled plugin use the root version. A locally built artifact does not imply a published release. `npm run check` tests the offline install and the packaged stdio executable against a disposable Shelter API and SQLite database.
- The [source marketplace](../.agents/plugins/marketplace.json) uses `shelter-mcp` on the client's PATH. Install the trusted matching executable first. Once your Git repository contains these files, use `codex plugin marketplace add owner/repo --ref <reviewed-ref>` followed by `codex plugin add shelter@shelter-tools`. Keep the same reviewed revision for the package and skills. No installation step downloads an unverified MCP binary from a registry.
- To update a local installation, unpack a trusted replacement in a fresh directory, remove the old plugin and marketplace with `codex plugin remove shelter@shelter-tools` and `codex plugin marketplace remove shelter-tools`, then repeat installation. Preserve the previous bundle for rollback. Recheck the origin and grant after switching.
- Before a server upgrade, take a [complete backup](../README.md#backup-and-restore). The migration adds agent resource bindings, short-lived device records and action plans. Existing personal token scopes and project data are unchanged. Revoke agent grants before reverting to an older server. Follow [release recovery](RELEASES.md) for a consistent rollback. Never drop tables to downgrade.

See the [API contract](API.md#agent-access), [security model](../SECURITY.md#codex-and-other-mcp-clients) and [Codex plugin documentation](https://developers.openai.com/plugins/build/plugins).
