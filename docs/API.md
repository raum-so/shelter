# Shelter API

Shelter exposes the same project and deployment capabilities used by its web panel as an authenticated HTTP API. Every installation serves its own API and OpenAPI document.

## Discover the API

Build resources are also browser-session-only: `GET /api/settings/builds`
returns the selected, effective, and worker-applied memory limits, available
choices, operator ceiling, pending status, and worker/deployment state.
`PUT /api/settings/builds` accepts `{memoryLimit, currentPassword}` with CSRF;
`memoryLimit` is `null` (server default) or `1g` through `6g`, bounded by
`BUILD_MEMORY`. The worker must be online and deployments and project deletions
must be idle. An accepted change is persisted before the worker applies it;
poll GET until `pending` is false and `workerOnline` is true. API tokens cannot
access these routes. This setting does not change application-container limits.

Control-plane updates are browser-session-only endpoints, excluded from the
personal-access-token contract: `GET /api/settings/updates` reads cached release
and host status, `POST /api/settings/updates/check` refreshes verified stable
release metadata, and `POST /api/settings/updates` accepts `{tag, fromVersion,
currentPassword, backupConfirmed: true}` and returns HTTP 202 with the queued
job. Both POST routes require CSRF. No API token scope grants access. See the
[operator setup and recovery instructions](RELEASES.md#updates-from-the-panel).

Replace `https://panel.example.com` with the public URL of your Shelter installation:

```text
https://panel.example.com/api
https://panel.example.com/api/openapi.json
```

The API currently follows the Shelter `1.0.0` contract. It is part of the MVP, so review release notes before upgrading automation across Shelter versions.

## Create an access token

1. Sign in to the Shelter panel.
2. Open **Settings → AI & access**.
3. Choose **Create token**.
4. Give the token a purpose-specific name, choose its access level and expiration, then confirm with the current administrator password.
5. Copy the secret immediately. Shelter stores only its hash and cannot show it again.

Three personal access presets are available. [Agent access](#agent-access) is managed separately.

| Preset | Scopes |
| --- | --- |
| Read only | `projects:read` |
| Project domains only | `domains:write`, restricted to one selected project’s domain endpoints |
| Deploy & manage | `projects:read`, `projects:write`, `deployments:write`, `uploads:write`, `domains:write`, `environment:write` |

Tokens expire after at most 365 days. Revocation takes effect on the next request. Changing the administrator password revokes every active API token.

## Authenticate requests

Send the token in the standard Bearer header:

```sh
export SHELTER_URL=https://panel.example.com
export SHELTER_TOKEN='shelter_pat_v1_…'

curl --fail-with-body \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  "$SHELTER_URL/api/projects"
```

Use HTTPS for every remote Shelter installation. Never put a token in a URL, command argument, repository, image, build log, or issue. Store CI tokens in the CI provider's encrypted secret store and prefer one token per automation.

API-token requests do not use the browser's CSRF header. Browser sessions still require CSRF protection for mutations. Cloudflare and GitHub connection setup, access-token management, password changes, sign-out, web analytics settings, the private model playground and the full observability endpoints require a browser session. Agents have separate reduced diagnostics with explicit grants.

## Agent access

See [Shelter for Codex](CODEX.md) for the permission matrix and operator instructions. A token with `agent:read` has access to a filtered catalog, project details, deployment metadata and logs, PR preview metadata and project analysis. It cannot combine `agent:*` permissions with personal access scopes. The existing `GET /api/api-tokens/current` response includes `projectIds`, `instanceIds`, optional `modelIds` and a `features` list for agents. Projects and instances require a resource binding or an explicit all-resources grant. Models always require a binding. Tools that depend on a feature should be hidden if the feature is missing.

### Pair a client

1. Send `POST /api/agents/devices` with an empty JSON object. The client keeps `device` private and displays `code` to the operator. Both expire after ten minutes. Do not put either in a URL.
2. The operator opens `/settings/api?agent=pair`. The panel submits `POST /api/settings/api-tokens` with the authenticated session, CSRF header, password confirmation, `access: "agent"`, device name, expiry, chosen `projectIds`, `instanceIds`, `modelIds`, `permissions` and `deviceCode`. This response has metadata only. A manual grant returns its secret once.
3. Poll `POST /api/agents/devices/exchange` with the private `device` in a JSON body at the advertised interval. A pending response contains `pending: true`. Approval returns `pending: false` and the bearer once. A revoked or expired request cannot be exchanged.

The device endpoints are unauthenticated and rate-limited. They never authorize a grant themselves. The panel download at `GET /api/settings/agents/plugin` and grant management require an administrator session.

### Browser authorization for the Codex desktop plugin

The fixed public client ID is `shelter-codex`. The plugin opens `GET /api/agents/oauth/authorize` with its random state, S256 challenge and an ephemeral HTTP callback on `127.0.0.1`. The panel redirects the browser to the consent screen. The existing session and CSRF protected grant endpoint takes `oauthRequest` in place of `deviceCode`. On approval it returns the callback for browser navigation. The plugin exchanges the single-use authorization code for a scoped bearer at `POST /api/agents/oauth/token` using OAuth form encoding, PKCE and the exact callback URI. No client secret is needed.

Set `allProjects` and `allInstances` independently on an agent grant to include future resources. Omit the list or send an empty list for a category where you enable its all-resources flag. Each flag and the explicit lists remain visible in token metadata.

### Read and change resources

| Endpoint | Contract |
| --- | --- |
| `GET /api/deployments/{id}/logs` | Agent tail of 40 lines by default. Use `limit` from 1 to 100 and `after` to follow the cursor. Legacy cursors retain their original semantics. |
| `GET /api/agents/projects/{id}/domains` | Project bindings, ownership and TLS state, public DNS instructions |
| `GET /api/agents/projects/{id}/runtime` | Current active deployment, latest matching sample and bounded log tail with `agent:runtime` |
| `GET /api/agents/projects/{id}/diagnosis` | Active version, latest attempt, route, worker, issues and suggested next step. Current runtime data requires `agent:runtime`. |
| `GET /api/agents/projects/{id}/traffic?domainId=…` | Opted-in aggregate totals and coverage with `agent:analytics`. No paths, referrers or visitor identifiers. |
| `GET /api/agents/models` | Granted models and visible app bindings with `agent:model-read`. |
| `POST /api/agents/models/inspect` | Inspect an eligible Hugging Face repository with model read and provision rights. Same input as the administrator inspection endpoint. |
| `GET /api/agents/host` | Reduced capacity sample with `agent:host` |
| `GET /api/agents/supabase` and `GET /api/agents/supabase/{id}` | Selected instances, jobs and backups without credentials |
| `POST /api/agents/plans` | Validate a typed action and return `id`, `action`, `target` and `expiresAt` |
| `POST /api/agents/plans/{id}/execute` | Consume the plan once. Send `approved`, the exact `confirmation` when required and `value` only for an approved environment write. Only approved local upload plans may send `files` matching the manifest. |
| `GET /api/agents/plans/{id}` | Recover the state and a reduced result using the issuing token |

The OpenAPI document contains all action variants in `AgentAction` and the decision in `AgentDecision`. A deployment request has `kind` set to `deploy` and a `projectId`. A cancellation or rollback also requires a `deploymentId`. The server verifies scope, resource ownership, expiration and the reviewed target before claiming a plan. The client is responsible for collecting a real human decision. An agent token itself conveys the listed permissions.

A plan can be `pending`, `expired`, `executing`, `accepted`, `rejected` or `failed`. An accepted deployment, database job or model operation can still fail later. Read the returned `statusPath` and check `progress` for the execution phase and any reported error. A rejected request creates no new work. Never repeat an uncertain execute request. `PLAN_CHANGED` requires a new review. `PLAN_UNAVAILABLE` means the plan expired or was consumed. Each token may hold ten unexpired pending plans. Plan preparation and execution are each rate-limited to 15 requests per minute.

For asynchronous changes, `progress.phase` follows the approved action. During a database or model rollout, `progress.step` can show the current worker step or the phase of a nested app deployment. When present, `state` distinguishes waiting, unavailable worker, insufficient capacity, stalled, working and finished. `lastProgressAt`, `attempt`, `waitMs` and an optional `reason` describe the current job. Model downloads also report `downloadedBytes`. A `cancelling` flag confirms a request to stop, with the final outcome available on the same receipt. Treat these fields as optional on older installations. A stopped worker or stalled operation requires investigation before retrying.

The [Codex guide](CODEX.md) describes the individual action permissions, destructive confirmations and workspace upload limits. The features `diagnostics`, `analytics`, `primary-domain`, `supabase-workflows`, `supabase-copy`, `local-publish` and `models` describe server capabilities. The grant's scopes still apply. The authenticated plan preview describes the impact on the exact resource. Never infer approval from plan creation.

## Core workflows

### Analyze project files

`POST /api/projects/analyze` performs the same bounded, advisory source analysis used by the project form. It requires `projects:read` and accepts file facts rather than an archive:

```sh
curl --fail-with-body \
  --request POST \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{
    "files": [
      {"path":"package.json","content":"{\"scripts\":{\"build\":\"vite build\"},\"dependencies\":{\"react\":\"19.1.0\",\"vite\":\"7.0.0\"}}"},
      {"path":"src/main.tsx","size":1200,"content":"const origin = import.meta.env.VITE_API_ORIGIN"},
      {"path":"package-lock.json","size":42000}
    ]
  }' \
  "$SHELTER_URL/api/projects/analyze"
```

Requests are limited to 10,000 safe relative POSIX paths, 512 KiB of allowlisted text content, at most 64 KiB per supported source file, at most 384 KiB across source files, and a 4 MiB HTTP body. Lockfiles remain presence/size facts. Supported JavaScript, TypeScript, Astro, Vue, and Svelte source can include content for bounded environment-reference detection; tests, fixtures, generated trees, and unsupported source types remain presence-only. Content from real `.env` files is rejected; only explicit example/sample files may be inspected. Responses expose structured environment requirements, keys, source paths, and line numbers but never environment values or source snippets. The result also includes detected applications, framework and rendering mode, package manager, root, commands, output directory, port, confidence, and evidence. Workspace-root manifests and lockfiles should be included when analyzing a monorepo so the recommended commands match the eventual npm, pnpm, Yarn, or Bun build. Treat the result as a recommendation: Shelter validates the checked-out or extracted source again during deployment.

### Verify a token

```sh
curl --fail-with-body \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  "$SHELTER_URL/api/api-tokens/current"
```

### Create a project from public Git

```sh
curl --fail-with-body \
  --request POST \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{
    "name": "Example app",
    "repositoryUrl": "https://github.com/example/app.git",
    "branch": "main"
  }' \
  "$SHELTER_URL/api/projects/git"
```

GitHub App registration, staged replacement upgrades, repository selection, and project linking remain interactive, browser-session-only operations. Provider credentials and a pending replacement App cannot be managed with an API token. Automation can create a project from a public HTTPS Git source and redeploy an already configured GitHub-backed project.

### Deploy current source

```sh
curl --fail-with-body \
  --request POST \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{}' \
  "$SHELTER_URL/api/projects/prj_REPLACE/deploy"
```

The response contains a deployment ID. Poll its state and logs:

```sh
curl --fail-with-body \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  "$SHELTER_URL/api/deployments/dep_REPLACE"

curl --fail-with-body \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  "$SHELTER_URL/api/deployments/dep_REPLACE/logs?after=0"
```

Terminal deployment states are `ready`, `failed`, and `cancelled`.

Deployment responses include structured safety metadata:

- `failureKind` distinguishes timeouts, build failures, health-check failures, activation failures, worker interruptions, superseded builds, and user cancellation.
- `cancelRequestedAt` is set while cooperative cancellation is still stopping the active process and cleaning up.
- `rollbackStatus` and `rollbackDeploymentId` report whether Shelter automatically kept or restored the prior production deployment.

### Cancel a deployment

Queued and running deployments can be cancelled through the deployment resource:

```sh
curl --fail-with-body \
  --request POST \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  "$SHELTER_URL/api/deployments/dep_REPLACE/cancel"
```

Cancellation is cooperative. A running Docker or Git process is terminated and candidate resources are removed before the deployment reaches the terminal `cancelled` state. The short `switching` phase cannot be cancelled because Shelter is completing an atomic traffic transition.

### Roll back to a ready deployment

Rollback creates a new immutable deployment; it does not mutate deployment history:

```sh
curl --fail-with-body \
  --request POST \
  --header "Authorization: Bearer $SHELTER_TOKEN" \
  "$SHELTER_URL/api/deployments/dep_READY_VERSION/rollback"
```

The current production container stays online while the selected image is started and health-checked. Shelter switches routing only after the candidate is healthy.

### Replace uploaded source

For individual files and folders, the panel builds a ZIP locally. The API accepts the same chunked archive format for all three choices.

1. `POST /api/uploads` with the filename and exact byte size.
2. Split the file according to the returned `chunkSize`.
3. `PUT /api/uploads/{uploadId}/chunks/{index}` with each binary chunk.
4. `POST /api/uploads/{uploadId}/complete`.
5. `PUT /api/projects/{projectId}/source` with the completed `uploadId`.

Use the Shelter CLI for this workflow unless direct HTTP integration is required; it handles chunk sizing, cleanup, completion, and optional deployment waiting.

### Manage domains

List active Cloudflare zones with `GET /api/settings/cloudflare/zones`. Add a hostname with `POST /api/projects/{projectId}/domains` and remove it with `DELETE /api/projects/{projectId}/domains/{domainId}`. Domain mutations require a connected Cloudflare account and the `domains:write` scope.

For external customer domains, send `{"hostname":"portal.customer.com","connection":"external"}` to the same creation endpoint, or use a root hostname such as `customer.com`. The operator must first configure Cloudflare for SaaS in Settings. HTTP 202 returns `domain.external.dnsMode` (`cname` for a subdomain, `apex` for a root domain) and the records in `domain.external.records`. An `ALIAS` record represents an ALIAS, ANAME or flattened CNAME at the customer's DNS provider. Repeating creation for the same project and hostname returns the existing binding. Poll `GET /api/projects/{projectId}/domains/{domainId}` or call `POST /api/projects/{projectId}/domains/{domainId}/verify`. Activate your app-side domain mapping once `domain.status` is `active`. `GET /api/projects/{projectId}/domains` returns all bindings and verification details.

A **Project domains only** token is recommended for application integration. The token creation endpoint accepts `access: "domains"` with the required `projectId`, alongside the existing fields. Such tokens can only call that project's domain endpoints and read `GET /api/settings/external-domains`. The session-only `PUT /api/settings/external-domains` validates `{zoneId, cnameTarget}` without modifying the provider fallback. See [setup, both tenancy modes and recovery](EXTERNAL-DOMAINS.md).

Configure sharing and search visibility with:

```http
PUT /api/projects/{projectId}/domains/{domainId}/access
Content-Type: application/json

{
  "passwordProtectionEnabled": true,
  "password": "a separate shared site password",
  "accessSessionTtlHours": 168,
  "seoIndexing": false
}
```

`password` is required when protection is enabled for the first time and otherwise optional; omitting it preserves the current password. It must contain 8–256 characters. Session duration is 1–720 hours. Enabling protection always forces effective search indexing off. The response exposes only `passwordConfigured`, never the password hash.

`POST /api/projects/{projectId}/domains/{domainId}/access/revoke` invalidates every visitor cookie for that domain without changing the password. Both endpoints require `domains:write`.

### Primary domain and forwarding

Project and domain responses expose `isPrimary` and `redirectToDomainId`. The latter is null on addresses serving the application directly. Only the administrator panel session can write `PUT /api/projects/{projectId}/domain-forwarding`. Include the CSRF header and pass both the saved selection and its replacement.

```json
{
  "expected": { "primaryDomainId": null, "redirectDomainIds": [] },
  "next": { "primaryDomainId": "dom_main", "redirectDomainIds": ["dom_www"] }
}
```

Only active addresses belonging to this project are eligible. The destination cannot appear in the source list. Use a null destination and an empty list to clear the setting. Stale selections or unavailable addresses return HTTP 409. Removing a designated primary returns `PRIMARY_DOMAIN_IN_USE` until the setting changes. Forwarding pauses collection on source domains and does not change DNS. See [domain routing](../README.md#domains).

### Web analytics in the administrator panel

These endpoints require an administrator browser session, including for domain-scoped operations. Writes require CSRF protection. No visitor-facing event endpoint exists.

- `GET /api/projects/{projectId}/analytics?domainId={domainId}&range=7d` returns `config`, `generation`, `now` and `report`. The default range is `7d`. Other options are `24h` and `30d`. Before setup, `generation` is an empty string and `report` is null.
- `PUT /api/projects/{projectId}/domains/{domainId}/analytics` replaces the configuration. Send the current generation, including the empty string on first use. To pause, send the same rules with `enabled` set to false.
- `DELETE /api/projects/{projectId}/domains/{domainId}/analytics/data` takes a JSON body containing the current `generation`. It clears stored counts while preserving rules and activation state.

Example first configuration

```json
{
  "generation": "",
  "config": {
    "enabled": true,
    "discovery": true,
    "pages": ["/"],
    "goals": [
      { "name": "Checkout", "method": "GET", "path": "/success", "status": 200 },
      { "name": "Signup", "method": "POST", "path": "/api/signup", "status": 201 }
    ]
  }
}
```

Set `discovery: true` to collect page, referrer and campaign rankings without configuring individual paths. Omitting it leaves discovery off. The legacy `pages` array may be empty. It controls separate chart counters. Existing clients can continue to use it.

`report.traffic` contains an hourly window start in milliseconds and `rows` with `dimension`, `value` and `total`. Dimensions are independent and include `page`, `referrer`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `utm_id`, `utm_source_platform`, `utm_creative_format` and `utm_marketing_tactic`. Special values are `:direct` (missing referrer), `:internal`, `:hidden` and `:other`. Do not add these rows to the separate chart totals.

Use up to 12 unique page paths and 12 goals with unique names and method/path pairs. Names are limited to 60 characters. Paths are limited to 120 characters and use slash-separated ASCII letters, digits, underscores and hyphens. A trailing slash is optional. Paths under `/_shelter`, `/_next`, `/health`, `/healthz`, `/ready`, `/readyz` and `/metrics` are reserved. Only POST goals can target `/api` paths. GET requires status 200. POST supports 200, 201, 202 or 204. Invalid input returns HTTP 400. A changed generation or an ineligible activation returns HTTP 409. Reload before editing again.

Report timestamps use Unix milliseconds. Each `series` entry contains a total, a five-minute count when fresh, and values aligned to `buckets`. Null denotes a missing interval. Sum only entries with `goal: null` for document totals. A null path represents other pages. `coverage` is the observed fraction of the interval. When `comparisonAvailable` is true, `comparableValues` and `previousValues` cover matching complete windows, starting at `comparisonStart` and one period earlier. See [measurement rules and limitations](../README.md#web-analytics).

### Inspect project observability in the administrator panel

The following read-only endpoints intentionally require the administrator's browser session and reject personal access tokens because application output can contain sensitive data:

- `GET /api/projects/{projectId}/observability?range=1h` returns the active production container's CPU, memory and configured limits, network rates, block I/O, uptime, restart count, OOM/health/status, concrete warning states, and at most 180 downsampled history points. Ranges are `15m`, `1h`, `6h`, `24h`, and `48h`.
- `GET /api/projects/{projectId}/runtime-logs?after=0&limit=500` returns bounded structured output for the active deployment only.
- `GET /api/projects/{projectId}/runtime-logs/stream?after=0` forwards newly persisted records over SSE. The worker collects Docker output at `METRICS_INTERVAL_SECONDS`, so this is near-live rather than instantaneous streaming. Connections are rate-limited and rotate after ten minutes.

Runtime output is separate from immutable build/deployment logs. Shelter keeps at most 5,000 lines per project within `METRICS_RETENTION_HOURS` and returns at most 500 at once. The worker redacts exact values of configured project environment variables before persistence. Applications can still print derived, encoded, split, or reformatted secrets, so review runtime logs as sensitive administrator data before sharing them. The API process never receives the Docker socket; only the worker performs the label-validated collection.

## Errors and rate limits

Errors use a stable JSON envelope:

```json
{
  "error": "Human-readable message",
  "code": "MACHINE_READABLE_CODE"
}
```

Typical status codes are:

| Status | Meaning |
| --- | --- |
| `400` | Invalid input |
| `401` | Missing, malformed, expired, or revoked token |
| `403` | Token lacks the required scope, or a browser session is required |
| `404` | Resource does not exist |
| `409` | Current project, upload, deployment, or domain state conflicts with the request |
| `429` | Rate limit exceeded |
| `502` | An upstream provider such as Cloudflare failed |

Clients should use the machine-readable `code`, apply bounded retries only to transient failures, and never retry validation or permission failures blindly.

## Shelter CLI

The [Shelter CLI](../apps/cli/README.md) lives in this monorepo as `@shelter/cli`.
Once its first npm release is published, install with `npm install --global
@shelter/cli` or use `npx --yes @shelter/cli --help`. Until then, build it locally:

```sh
npm ci
npm run build -w @shelter/cli
npm install --global ./apps/cli
shelter login --server https://panel.example.com
shelter projects --json
shelter commands --json
```

The CLI supports projects, configuration, production and preview environments,
upload creation/replacement, deployments, cancellation, rollback, build logs,
domains and domain access, previews, and API discovery. `shelter api METHOD
/api/path --input file.json` covers additional JSON workflows without waiting
for a dedicated command. Use `--input -` for sensitive JSON over stdin.

All requests retain the API's token scopes and session-only restrictions.
Provider setup, API-token management, passwords, web analytics and full observability still
require the administrator panel. Agent grants use separate diagnostic routes. See the
[CLI guide](../apps/cli/README.md) for commands, exit behavior and agent examples.


## Personal workspace preferences

The signed-in panel user can pin projects and choose an optional display name.
These preferences live in the existing SQLite settings store, scoped to the user.
Both writes require a browser session and CSRF protection. Personal access
tokens and agent grants cannot make these changes.

- `PUT /api/auth/display-name` accepts `{ "name": "Alex" }` and returns the
  trimmed name. Up to 48 characters are accepted. Email addresses, control
  characters and bidirectional formatting controls are rejected. Send an empty
  string to clear the preference. The browser's login and session responses
  include `user.name` when set. The login address stays the same.
- `PUT /api/projects/:id/pin` accepts `{ "pinned": true }` or
  `{ "pinned": false }`. The response contains `pinnedProjectIds`, with the most
  recent pin first. Repeating the same request preserves the order.
  `GET /api/overview` includes the ordered IDs for browser sessions and omits
  them for token access. Deleted projects disappear from the list.

These preferences stay separate from the public branding profile.

## Platform branding

`GET /api/branding` publicly returns `{ profile, revision }` because the appearance
is also used before sign-in. It contains only versioned display fields, embedded
PNG images, colors and public links. Treat all branding fields as public.

Branding administration requires a browser session and CSRF protection; API tokens
cannot manage it. `GET /api/settings/branding/export` downloads only the profile.
`POST /api/settings/branding/validate` accepts `{ profile }`, validates an imported
version-1 profile and returns it without saving. `PUT /api/settings/branding`
accepts `{ profile, revision }`; `POST /api/settings/branding/reset` accepts
`{ revision }`. Use the current revision from `GET /api/branding`. A stale revision
returns `409 BRANDING_CONFLICT`; invalid fields or versions return `400 VALIDATION`.
All fields are validated and unknown fields are rejected. Changes do not alter
projects, credentials, hostnames, or provider resources.


## Managed Supabase

`GET /api/supabase` and `GET /api/supabase/:id` require `projects:read` and return
instance, job, and backup metadata without credentials. `POST /api/supabase`
requires both `projects:write` and `domains:write`, accepts `name`, `apiHostname`,
`studioHostname`, `siteUrl`, optional `redirectUrls`, and optional `smtp`, and
returns `202` with an instance and worker job ID.

`POST /api/supabase/:id/actions` requires `deployments:write`. Supply `action`
(`start`, `stop`, `backup`, `restore`, `rotate`, `rotate-keys`, or `archive`). Restore additionally
requires a same-instance, same-version completed `backupId`. Restore, archive, and `rotate-keys`
require `confirmation` equal to the instance name. `rotate` changes the Studio
password only; `rotate-keys` invalidates API keys and user sessions. Busy instances return `409`.

`POST /api/supabase/:id/credentials` requires an administrator browser session,
CSRF, and `currentPassword`. It rejects personal API tokens and returns a
non-cacheable sensitive response. New instances include `publishableKey` in
addition to the original `anonKey`. Both are public client keys. The extra
gateway secret is never returned. `POST /api/supabase/:id/connections` requires
`environment:write`, `projects:write`, and `deployments:write`. It takes `projectId`,
optional `urlVariable`, `keyVariable`, `siteUrl`, `replace`, `revision` and `publish`. Defaults come from the selected app's known Supabase variable pairs
and framework. The connection prepares only the public URL and matching public
key. A publishable key variable falls back to the public anon JWT on older
installations. Exact app sign-in
redirects may require a queued Auth restart. `GET /api/supabase/connections` requires
`projects:read` and returns redacted connection status plus eligible app options.
`DELETE /api/supabase/:id/connections/:projectId` requires `environment:write` and
`projects:write`; it removes unchanged managed variables and preserves edited values.

Review with `POST /api/supabase/connection-preview` using `environment:write` and
`projects:write`. Supply the intended connection fields and `instanceId` for an
existing instance. Omit `instanceId` to preview a new instance. Review changed
names, conflicts, unconfirmed variable references, redirect and app target.
Remove `instanceId` from the connection body when submitting. To explicitly
authorize the production update and its subsequent probe, send `publish: true`
and the exact returned `revision`. An outdated review returns `CONNECTION_CHANGED`.
For a prepare-only workflow, omit `publish` or send `false`. Setting `replace`
requires an explicit decision about conflicting names.
Read the connection's delivery status to distinguish preparation, publication
and testing. An accepted operation does not guarantee completion.
A publication's automatic check retains the original authorization and is bound
to its delivery, job, project, instance and active deployment. The worker
revalidates permissions before the request and when recording the result.
Revoking a token can leave an active deployment with an outstanding check.
Use an authorized standalone test for that deployment instead of resubmitting
the publication. The panel and agent diagnostics share the following
[`nextStep` values](#agent-database-diagnostics).

Creation also accepts `connection: { projectId, urlVariable?, keyVariable?, replace?, revision?, publish? }`.
Publishing with creation additionally requires `deployments:write`.
This requires `environment:write` in addition to the creation scopes. The app's active
website supplies `siteUrl` if omitted. The connection is reserved atomically with
the new instance and applied only after provisioning; conflicts reject the request.
See [app connections](SUPABASE.md#auth-and-application-configuration) for status,
reconnection, redirect and deployment behavior.

The same lifecycle is available through `shelter supabase-list`,
`supabase-instance`, `supabase-create`, `supabase-action`, and `supabase-connect`.
Use `--input -` for JSON containing SMTP credentials. See [Supabase operations](SUPABASE.md)
for network, backup, CLI compatibility, and production verification boundaries.


## Global SMTP

Global SMTP configuration, connection verification, test messages, and applying
settings require a browser session and CSRF for mutations. Personal API tokens
cannot read or change the global mail server. See [Global outgoing email](SMTP.md)
for request fields, revision checks, and instance-consumer behavior.

### Managed Edge Functions (browser session)

`POST /api/supabase/:id/functions` requires an authenticated Shelter browser
session and its CSRF token. The instance must be running and have no active
operation. An empty JSON object enables the pinned Edge Runtime on an existing
instance. `{ "name": "hello", "source": "Deno.serve(() => new Response('Hello'));" }`
queues a single-file TypeScript deployment. Names use lowercase letters,
digits, `_` and `-`, start with a letter, and cannot be `main`. Source is limited
to 256 KiB and encrypted while queued. The response is `202 { "jobId": "..." }`;
poll the instance's jobs for completion. This endpoint executes trusted
administrator code with that Supabase instance's service credentials; personal
API tokens cannot deploy functions. Invoke deployed functions at
`/functions/v1/:name` on the instance's API hostname with a valid Supabase Bearer
token. Function files are included in instance backups.


### Supabase workspace operations

Browser-session-only routes under `/api/supabase/:id` support `GET /functions`,
`POST /functions/refresh`, `GET /functions/:name?versionId=...`,
`POST /functions` (`name`, `source`, `expectedHash`), and
`DELETE /functions/:name` (`expectedHash`). A null expected hash creates a new
function; updates require the hash returned with the current source.
`POST /functions/:name/invoke` accepts `method`, `body`, `query` and
`auth: "anon" | "none"`. No service-role test mode is implicit.

`POST /connections/:projectId/check` tests from the app's owned network namespace.
`GET/PUT /backup-policy` manage `enabled`, `hourUtc`, `verifyWeekly`, `destination`
and optional S3 settings. With S3 configured the response includes `storageTarget`
(host and bucket) and `storageRevision`. Both are read-only. Send the reviewed
`storageRevision` in the JSON body of `POST /backup-policy/check` to test that
destination or `POST /backups/:backupId/upload` to copy a ready archive.
Older clients may send an empty body to snapshot the current destination at
submission. A different destination at execution fails with
`BACKUP_DESTINATION_CHANGED`. Review again before retrying.
`POST /backups/:backupId/verify` runs an isolated restore test.

All POST/PUT/DELETE operations require CSRF and return a queued `jobId` (policy
PUT returns the saved redacted policy). Read a test's bounded, private result
using `GET /operations/:jobId/result`. Instance job metadata includes the
operation kind, phase and timestamps. Source, request bodies, responses and
provider credentials are excluded from public job metadata. A failed action may
coexist with a healthy running instance. Do not automatically repeat an
interrupted function test: its application-side effects may already have happened.

### Administrator login with a second factor

For an administrator with two-factor authentication enabled, `POST /api/auth/login`
returns `{ "mfaRequired": true }` and a short-lived `shelter_mfa` HttpOnly cookie,
without creating an authenticated session. Submit the authenticator or recovery
code to `POST /api/auth/mfa/challenge` using that cookie to obtain the usual
session and CSRF token. Personal API tokens keep their existing scope model;
MFA enrollment and removal require an authenticated browser session and CSRF
protection. Enabling or disabling MFA revokes other sessions and personal tokens.
### Project resource capacity

`GET /api/projects/:id/resources` requires a browser session and returns the latest
fresh host measurements plus a planning budget for the project. The memory budget
accounts for other configured project limits, current available memory (including
this project's measured usage), and at least 1 GiB of system headroom. CPU budget
is the host's logical cores minus other configured project CPU limits. Limits are
ceilings, not reserved resources; instantaneous CPU utilization is shown separately.
Missing or stale measurements return `capacity: null`.

Project settings use these budgets for RAM and CPU sliders while retaining exact
inputs. `PATCH /api/projects/:id` permits limits above the former 64 GiB/64 vCPU
bounds when fresh host measurements justify them. Increases cannot exceed host
capacity; existing limits may be retained or reduced after downsizing. Without fresh
measurements, increases remain bounded by the previous 64 GiB/64 vCPU limits.
Build memory remains independent in Settings → Builds.

### Agent database diagnostics

`GET /api/agents/supabase/{id}` includes up to 50 granted app connections in
creation order. The server checks the instance grant and filters by project
grant before evaluating connection settings. `connectionsTruncated` indicates
more visible rows. Each row contains `projectId`, `projectName`, `status`,
`checkedAt` (nullable) and `nextStep`. Reading the status never starts a test
or deployment. Missing rows do not imply absence of other consumers.

| `nextStep` | Action |
| --- | --- |
| `wait`, `deploying`, `checking` | Wait for preparation, the current publication or the running test. |
| `rechecking` | The worker is verifying the database after missing observations. Wait for the next check. |
| `review_service`, `repair` | Review database availability or connection settings. |
| `redeploy` | Review a production update for staged settings or a new managed key. |
| `test`, `review_test` | Test the active app or investigate its failed check. |
| `review_address` | Review the new sign-in destination after a successful connectivity check. |
| `verified` | The last public-key Auth health request from this deployment succeeded. |

The instance's nullable `recheckAt` is the earliest automatic recheck time.
The agent's optional `schedule` contains only `nextAt` and `missedAt` (nullable
UTC timestamps). The panel backup policy also returns `missedAt`. Neither
time changes the revision required to save a policy.

The response lists the most recent 50 backups with a `compatible` flag. This flag covers readiness and template version. Check `verification.coverage` for evidence tied to the archive. Restore and external upload errors are separate. Use `verification.offsiteAt` with `currentDestination === true` and no `uploadError` to identify a copy verified against the current archive and saved target. Historical times can refer to an older target. A capacity refusal leaves earlier test evidence in place. Check the latest job before reporting the result of a new test. A missing or unverified data volume can leave a running service online while a backup fails. In this case `storage` includes the `issue` (`missing` or `unverified`), `compatibleBackups` count and `nextStep` (`check_storage` or `review_backups`). A null or absent field does not prove that the volumes are available.

When the server advertises `supabase-copy`, agents can request a plan with
`kind: "supabase-copy"`, `instanceId` and `backupId`. A copy needs both
`agent:supabase` and `agent:backup-copy`. The latter is also required for
`supabase-backup` when the saved policy sends copies off the server. Review
the destination and, for an existing archive, its creation time. The plan
binds the archive and destination without returning access credentials.
A new user decision is required after changes. Follow the receipt to completion.

### Additional administrator operations

The following operations require a browser session and CSRF on changes. Use the installed OpenAPI document for the JSON schemas.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/supabase/{id}/connections/{projectId}/check` | Check the current deployment and record a configuration-bound result. |
| `POST /api/supabase/{id}/connections/{projectId}/cancel` | Cancel a still-pending delivery using its `operationId`. |
| `POST /api/supabase/{id}/connections/{projectId}/redirect` | Allow the current primary URL using the exact reviewed `siteUrl`. |
| `POST /api/supabase/{id}/smtp/test-email` | Test the proposed sender with the signed-in administrator's own email address. |
| `GET /api/supabase/import-inventory` | Get a fixed read-only inventory query for the source. |
| `POST /api/supabase/{id}/import-review` | Compare an inventory against the destination. No data transfer. |
| `POST /api/supabase/{id}/backup-policy/check` | Test the reviewed storage with a temporary object. |
| `POST /api/supabase/{id}/backups/{backupId}/upload` | Copy the encrypted backup to the reviewed destination. |
| `POST /api/supabase/{id}/backups/{backupId}/verify` | Queue an isolated recovery test without switching the live database. |

### Managed models (administrator session)

1. `GET /api/models` lists states, serving and requested revisions, test timestamps, measurements, app connections and the latest operation.
2. `POST /api/models/inspect` accepts `repository`, optional `task` (`classify` or `generate`) and optional `file`. Review the returned model and capacity. `suggestedForCapacity` marks a smaller GGUF suggested on an automatic check. Set `file` to keep a particular variant. `capacity.serverBusy` is a scheduling hint. A passing estimate issues a one-use, 15-minute `reviewId`. No download starts yet.
3. `POST /api/models/actions` with `{"action":{"kind":"model-create","reviewId":"…"}}` queues installation. Expect 202 and a job. Subsequent actions use the current numeric `revision` at the top level and `modelId` inside `action`. An update also requires a fresh review. Follow the returned job to a terminal phase.
4. `POST /api/models/predict` accepts a ready `modelId`, its `revision` and `input` with `text` and either `labels` or optional `maxTokens`. See [model limits](MODELS.md).
5. Before `model-bind` or `model-unbind`, use `POST /api/models/connection-preview` with `modelId`, `projectId` and `remove`. Review the target, then submit the model action with both IDs inside `action`, the current model `revision`, plus `appRevision` and `deploymentId` from the preview's `revision` and `activeDeploymentId`.
6. Use `POST /api/models/cancel` with `modelId` and `jobId` while the operation is cancellable. `model-delete` requires the full repository name in `confirmation` and no app bindings.

### CPU inference upload profile

The panel may send `runtimeProfile: "inference-cpu"` with a Dockerfile project
to `POST /api/projects/upload`. This requires an administrator session and CSRF.
The profile sets a 4 GiB memory and two CPU limit on the new project.
Stale measurements and insufficient capacity return 409 with
`INFERENCE_METRICS_UNAVAILABLE` and `INFERENCE_CAPACITY_LOW` respectively.
Omitting the profile keeps the installation defaults. This field selects
resource limits only. All upload and build validation remains in effect.
