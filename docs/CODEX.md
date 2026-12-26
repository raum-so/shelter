# Shelter for Codex

Connect Codex directly to a self-hosted Shelter installation. The plugin includes a local Model Context Protocol (MCP) server and four skills for setup, deployment, troubleshooting and administration. Shelter operations use typed tools. You can inspect a failure, compare it with local code, deploy a remote branch and follow the result without automating the dashboard.

## Install from your own server

Use a trusted Shelter build that includes **Settings → AI & access → AI agents**, Node.js 24 or newer and a Codex client with plugin and MCP form support. The ZIP includes the executable and all of its runtime dependencies. You do not need to install an npm package.

1. Choose **Install the Codex plugin → Download plugin**. You can also search for **Codex** or **MCP** from anywhere in the panel to open the instructions. Extract the ZIP into its own persistent directory. Keep the hidden `.agents` folder.
2. Run the following in the extracted directory.

   ```sh
   codex plugin marketplace add .
   codex plugin add shelter@shelter-tools
   ```

3. Start a Codex chat and ask it to connect to your trusted panel, for example “Connect Shelter at https://panel.example.com.” The plugin opens the Shelter sign-in page on macOS and Linux desktops. Check that the browser shows your installation.
4. Sign in if prompted. On the consent screen choose the projects, databases and models you want Codex to access. Projects and databases each have an optional setting for all current and future resources. Models are always selected individually. Choose permissions and confirm with your administrator password in Shelter. Codex receives the authorization automatically.
5. Return to Codex and ask it to list projects. If the browser was closed during sign-in, ask Codex to restart the connection. After approval, use the Shelter tools in the same chat.

Browser sign-in starts from the Codex chat and does not require the MCP approval dialog. While enrollment is pending, the plugin pauses other Shelter operations. Use `shelter_whoami` to check the destination. If the login changes during a confirmation or a hidden input prompt, review the change again under the new grant. Mutation tools still require interactive confirmation. The legacy device-code and hidden token options remain available through the interactive form. The CLI login is also recognized automatically. Use a new agent grant to change permissions.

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
| “Connect this project to Supabase and test the connection.” | Variable conflicts, whether to publish, app version and deployment-specific Auth check |
| “Can my server run https://huggingface.co/Infin8-AI/laya?” | Current server sample, estimated peak usage and exact revision. Installing or binding it requires a separate approval. |

For a Git project, Shelter fetches the configured **remote branch at build time**. Uncommitted changes and commits that exist only locally are excluded. A new push may move the branch between review and fetch. A configured push webhook may already have queued a build. A normal deployment of an upload project reuses its saved archive. Use the reviewed local upload tools below to supply new files. Do not treat a successful local build or an accepted job as a successful rollout.

The deployment skill checks the selected app, tests and build, required keys and live state. It follows the deployment until terminal, checks `activeDeploymentId` and compares the resulting SHA. After a failure the previous version may still be serving traffic. Cancellation is cooperative and stops being available during atomic activation. Rollback queues a new deployment of a retained image. It leaves database state unchanged. Verify public reachability separately if required.

### Project card in Codex

Ask for recent deployments, or for the version currently live, by hostname
or project ID. The inline project card shows the active production release,
the latest attempt, and recent deployment history. Open Build logs to inspect
a bounded excerpt. When the latest commit differs from the active commit,
expand Compare commits to see both hashes and open GitHub when linked.

The project overview, domains, pull request previews, logs, databases, model
checks, production diagnostics and traffic summaries also render inline in
compatible hosts. The cards use the host's language and light or dark theme.
The plugin embeds its logo and fonts. Rendering a card requires no asset
requests to an outside service.

Domain and preview requests accept a project hostname or ID. Logs can be
filtered by stream. The database list opens job and backup details with a
read-only tool call.

The local plugin lists its tools before pairing so the same Codex chat can
use them after approval. Each call checks the current authorization and the
project or database grant. Every write still requires interactive confirmation.

### Workspaces and monorepos

Codex can start the plugin in its installation directory. The plugin asks you to approve the actual repository with `shelter_use_workspace` before inspecting it. The selection and local upload preview apply to one session and login. Pairing again or changing the grant on the same server requires a new review. A direct stdio server uses its working directory by default. Remote connections have no local filesystem access. You can pass a credential-free Git URL, branch and application root to `shelter_find_project` without workspace access.

1. `shelter_link_project` stores an explicit mapping under the local Shelter configuration directory, keyed by server origin and canonical workspace path.
2. Without a local link, an optional `.shelter/project.json` in the workspace can suggest a project. No additional fields are accepted.
3. Otherwise the plugin matches Git origin, branch and optional root. GitHub SSH and HTTPS forms are comparable. The local remote and Git credentials stay on the workstation.
4. For an upload project, an approved local link can identify the project in a Git checkout. A linked project still uses the stored archive until a separate local upload is approved.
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

An agent receives `agent:read` and only the extra permissions selected during setup. A grant initially names up to 50 projects, 50 instances and 50 models. Models always require explicit selection or creation with this grant. An empty list grants no access to existing resources of that type. New resources created through this grant are added to it. The administrator can instead choose **All current and future projects**, **All current and future databases**, or both. These independent choices are checked at request time and only expand resource visibility. They leave the action permissions and expiry unchanged. Grants expire in 1–365 days. The wizard defaults to 30 days.

| Profile | Included permissions |
| --- | --- |
| Observer | Read granted projects, deployments, redacted build logs, variable names, domains, previews and selected database metadata. Analyze reduced manifests. |
| Developer | Observer plus `agent:deploy`, `agent:cancel` and `agent:preview` |
| Operator | Developer plus `agent:rollback`, `agent:runtime` and installation-wide `agent:host` |
| Connect Supabase | `agent:supabase`, `agent:environment`, `agent:deploy`. Add domain access separately when provisioning a new database. |
| Host AI models | `agent:model-read`, `agent:model-provision`, `agent:model-bind`, `agent:model-invoke` and `agent:deploy`. Choose existing model IDs separately. |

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
| `agent:backup-copy` | Send a backup to the saved storage. Also needed when creating a new backup with external replication enabled. Requires `agent:supabase`. |
| `agent:restore` | Restore a ready, version-compatible backup for the selected instance. Also requires `agent:supabase` |
| `agent:delete` | Request irreversible project deletion |
| `agent:analytics` | Read aggregate counts and measurement coverage for an opted-in domain. No collection settings or visitor details. |
| `agent:upload` | Review and publish a small local app with `agent:deploy`. Creating a project also needs `agent:create`. |
| `agent:model-read` | Inspect explicitly granted models and visible connections. Required for every model tool. |
| `agent:model-provision` | Inspect a public repository and server fit, install, update, start or stop. |
| `agent:model-bind` | Connect or disconnect an explicitly granted app and publish it. Requires `agent:deploy`. |
| `agent:model-invoke` | Run one of two built-in synthetic examples. No arbitrary prompts. |
| `agent:model-delete` | Remove an unbound model after confirming the repository name. |

The plugin never exposes an arbitrary HTTP or shell tool. It cannot change account security, manage provider credentials, read stored variable values, retrieve private database keys, or install control-plane updates. Administrator sessions retain those duties. Manage device grants under **AI agents**. To change privileges, revoke the existing grant and issue a new one. Revocation applies to subsequent requests. The worker rechecks delegated operations before protected steps such as activating an app. Work already performed, including a provider request, may still have effects.

### Approvals and recovery

Shelter checks token scope and resource membership for every request. A change starts with a plan tied to the issuing token, normalized operation and current target. The plugin asks for a decision in the MCP client's native form. Only the operator can supply the decision through that interface. Removing a domain, deleting a project or model, and restoring a database require the exact target text. A rejected or cancelled prompt never submits an approved change.

The server checks permissions and the target snapshot again, then consumes the five-minute plan atomically. A changed target requires a fresh review. Use `shelter_wait_for_action` to follow an accepted change for up to 30 seconds. After a timeout, call `shelter_get_action` with the same plan ID and inspect the project or job. Never replay a mutation with an uncertain outcome. Plan records are pruned on new requests after 24 hours. **Security activity** records agent identifiers and operations without request bodies.

During longer tasks, report the current step, the last progress time and any stated reason for waiting. A model download can report the byte count. Follow the original receipt through the app deployment and connection check. A successful build alone cannot establish that the database is reachable. When closing a preview or deleting a project, wait for `closed` or `deleted` on the same receipt. A failed cleanup stays failed even if a separate, newly approved attempt succeeds.

**Trust boundary.** Interactive approval is enforced by this MCP server. The underlying agent bearer can call the scoped plan and execution API directly, including supplying its own decision. A compromised workstation, MCP client or token holder can exercise the entire grant. Use narrow, short-lived grants, protect local files and review destructive actions carefully. Treat provider output, repository metadata and logs as untrusted. Redaction reduces risk but cannot identify every secret.

### Complete tasks

Start with `shelter_whoami`. The client checks the connected installation's features and the current grant. A missing tool can mean the server is older, the grant lacks a permission or the current client cannot ask for approval. A limited card shows the resources this device can see. It cannot certify that no other apps use a service.

| Ask Codex | What to expect |
| --- | --- |
| “Why did the last deployment fail? Is the live app affected?” | `shelter_diagnose_project` separates the active version from the last attempt and checks the worker and route. Fresh runtime measurements require `agent:runtime`. Inspect the scoped build log for evidence. |
| “Make www primary and redirect the old address.” | `shelter_set_primary_domain` reviews the addresses, the optional previous-primary redirect and its analytics impact. It rechecks the mapping and ownership. Verify public DNS, TLS and redirect behavior independently. |
| “How did traffic change?” | `shelter_get_traffic` reports successful page requests, measurement coverage and a comparison if available. A gap in collection is not evidence of zero traffic. |
| “Connect my app to this database and verify the update.” | `shelter_publish_with_supabase` uses an existing instance. `shelter_create_supabase_and_publish` provisions one. Both require environment, database and deploy rights. Creating domains or adding a new sign-in destination needs domain rights. Review the impact on production and follow the same plan through deployment and its connection probe. |
| “Has this backup been tested?” | Inspect `shelter_get_supabase` for local, external and restore evidence. Use `shelter_verify_supabase_backup` for an isolated test. Restoring to production is a separate, destructive decision. |
| “Save this recovery point outside the server.” | Use `shelter_copy_supabase_backup` with the exact ready archive. Review the date and saved destination. Confirm the job outcome and the copy evidence while the database stays online. |
| “Will this Hugging Face model run here?” | `shelter_inspect_model` returns the exact revision and capacity estimate. Only a separate `shelter_create_model` approval downloads and tests it. Use `shelter_list_models` to verify readiness, then `shelter_connect_model` to approve the app update. |

Read the app's [next step](API.md#agent-database-diagnostics) with `shelter_get_supabase`. Wait during setup, publication, a running check or an automatic database recheck. For a live app missing only its test, use `shelter_test_supabase_connection` after approval. Repeating the publication could start another build. A successful connectivity test can still leave a sign-in destination to review. `shelter_allow_supabase_redirect` adds the current primary URL after review. `shelter_disconnect_supabase` removes managed settings. Check the live deployment separately after changes. See [managed Supabase](SUPABASE.md) and [private models](MODELS.md) for what each check proves.

### Publish a small local app

1. Select the app directory with `shelter_use_workspace` if needed. Review the directory before allowing inspection. Use the local stdio plugin for this workflow.
2. Run `shelter_preview_local_upload`. Confirm the scan. Codex sees the proposed names, byte count, exclusion count and a manifest digest. Source stays local during preview. The scanner applies `.gitignore` and `.shelterignore` and limits the selection to ordinary app sources and supported assets. It excludes links, private paths, generated output, unsafe names and common credential patterns. Supported binary images and fonts must also match their expected file signatures. Review the files yourself because these checks cannot identify all private data.
3. Review the **exact file list**. An app is limited to 128 files and 2 MiB. Check that the selected folder is complete. For larger sources, use Git or the normal panel upload. Use `shelter_create_local_project` for a new app or `shelter_publish_local_project` for an existing upload project. Approve only the intended deployment. Changes to the files require a new preview.
4. The API validates the digest, builds a ZIP and uses the regular upload path. The worker rechecks the archive before building. Follow the returned plan and verify the live app. Local files are never pushed to GitHub by this operation.

### Variables, domains and databases

`shelter_set_environment` accepts only project, key and target. After approval, an independent local system prompt collects the value on macOS or Linux with `/usr/bin/zenity`. A separately managed stdio process can receive `SHELTER_MCP_VALUE_<KEY>` from a trusted secret manager instead. This is also the option for headless systems or multiline values. A configured variable takes precedence over the prompt. Desktop clients may filter inherited environment variables. Never save secrets in plugin manifests. Check the key name after saving and deploy separately when necessary. Production settings are never inherited by previews.

Inspect external domains with `shelter_list_domains`. The response includes the public DNS instructions where applicable. The customer publishes the required records, then `shelter_verify_domain` checks ownership and provisioning. Verify TLS and routing before declaring success. See [external domains](EXTERNAL-DOMAINS.md).

Check database dependencies before a stop, cold backup or restore. Other applications can share the instance. Use `shelter_get_supabase` to follow the returned job ID and verify backup availability. Restoring replaces data and storage. See [managed Supabase](SUPABASE.md) for downtime and recovery details.

A backup with external replication needs a separate copy grant. Existing grants do not gain it automatically. Storage credentials and retention stay in the administrator's control. The plan shows the destination. If it changes, review a fresh plan. In `shelter_get_supabase`, a historical external timestamp only verifies a copy at the current destination when `currentDestination` is true and there is no upload error. A restore test uses a second database. If the server cannot fit it, explain the capacity error and keep the live service running. Stopping a database for maintenance requires an independent decision.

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
- `npm run test:codex` runs an optional client integration test with the installed Codex CLI on macOS or Linux. It loads both the offline and source marketplaces with temporary homes, ephemeral app-server threads, simulated operator decisions and a loopback Shelter API. It checks tool discovery under different grants and exercises declined and approved database and model operations. No model turn, personal profile or live provider account is needed. It exercises the experimental app-server tool protocol, which may change between CLI versions.
- `npm run mcp:pack` produces `dist/mcp/shelter-mcp.tgz`, `dist/mcp/shelter-codex.zip` and SHA-512 integrity values in `dist/mcp/metadata.json`. The package and bundled plugin use the root version. A locally built artifact does not imply a published release. `npm run check` tests the offline install and the packaged stdio executable against a disposable Shelter API and SQLite database.
- The [source marketplace](../.agents/plugins/marketplace.json) uses `shelter-mcp` on the client's PATH. Install the trusted matching executable first. Once your Git repository contains these files, use `codex plugin marketplace add owner/repo --ref <reviewed-ref>` followed by `codex plugin add shelter@shelter-tools`. Keep the same reviewed revision for the package and skills. No installation step downloads an unverified MCP binary from a registry.
- To update a local installation, unpack a trusted replacement in a fresh directory, remove the old plugin and marketplace with `codex plugin remove shelter@shelter-tools` and `codex plugin marketplace remove shelter-tools`, then repeat installation. Preserve the previous bundle for rollback. Recheck the origin and grant after switching.
- Before a server upgrade, take a [complete backup](../README.md#backup-and-restore). The migration adds agent resource bindings, short-lived device records and action plans. Existing personal token scopes and project data are unchanged. Revoke agent grants before reverting to an older server. Follow [release recovery](RELEASES.md) for a consistent rollback. Never drop tables to downgrade.

See the [API contract](API.md#agent-access), [security model](../SECURITY.md#codex-and-other-mcp-clients) and [Codex plugin documentation](https://developers.openai.com/plugins/build/plugins).

### Diagnose a database connection

Ask “Which apps still need an update after connecting this database?” The
`shelter_get_supabase` card includes only apps granted alongside the instance.
A test result belongs to the current deployment and connection configuration.
Treat `redeploy` as a proposed production change requiring confirmation.
`verified` means the last check passed, not continuous availability.
Older servers may omit connections. A partial list cannot establish that a
database is unused.

If the card reports missing or unverified storage, check the original storage with the operator. A compatible recovery point has the right version and a completed backup job. Confirm its contents with a separate approved `shelter_verify_supabase_backup` test. A full restore needs the dedicated restore grant, selection of the exact backup and typed confirmation. Review existing connections and test them again after the restore.
