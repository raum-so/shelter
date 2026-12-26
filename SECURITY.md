# Shelter Security Policy

Shelter manages builds, DNS, and containers on a Docker host. A compromised administrator account or worker must therefore be treated as a full compromise of the VPS. This policy describes the current MVP and does not replace hardening the operating system, Docker, or Cloudflare.

## Supported versions

Security fixes currently apply only to the latest state of the primary development branch. There are no long-term support release lines yet. Reports should include the commit or Shelter version, Compose configuration, and affected image versions.

## Reporting a vulnerability

Report vulnerabilities privately. On GitHub, prefer **Security → Report a vulnerability** and GitHub Private Vulnerability Reporting. If no private reporting channel is enabled, first contact the repository owner through a monitored private channel without technical details and arrange a secure disclosure path. Never publish exploit details, credentials, or unpatched vulnerabilities in a public issue.

A useful report includes:

- the affected version or commit,
- prerequisites and reproducible steps,
- expected and observed behavior,
- likely impact and attack scenario,
- the smallest necessary set of already-redacted logs or requests,
- known workarounds.

Never send real administrator passwords, session cookies, CSRF tokens, `APP_SECRET`, Cloudflare OAuth client secrets, access/refresh/API/tunnel tokens, GitHub App private keys, webhook secrets, installation tokens, project variables, or complete `.env` files. Testing must not affect third-party systems, Cloudflare or GitHub accounts, repositories, domains, or data. Destructive tests and persistence on a VPS that was not explicitly approved for testing are prohibited.

## Threat model

### Assets

- the Docker daemon and host operating system,
- administrator account, session, and CSRF token,
- `.env`, including `ADMIN_PASSWORD_B64` and `APP_SECRET`,
- Cloudflare OAuth client secret, access/refresh/API tokens, tunnel ID, and connector token,
- GitHub App private key, webhook secret, and short-lived installation tokens,
- short-lived OAuth values such as `state`, PKCE verifier, callback nonce, and pending account selection,
- project environment variables,
- source archives, Git contents, build/deployment/runtime logs, and generated images,
- SQLite database, DNS mappings, and Traefik routes.

### Trust boundaries

The external request path is Cloudflare Edge → `cloudflared` → Traefik → API or project container. The VPS establishes the tunnel outbound. Traefik selects a target from the Host header and generated file-provider configuration.

The API and worker are separate processes and containers. They share `shelter-data`, including the SQLite database, and `shelter-routing`. The API additionally mounts `shelter-tunnel`; the worker cannot access it. Traefik reads only the routing volume and `cloudflared` reads only the tunnel volume. Only the worker has the Docker socket. The control network connects API, worker, the current Shelter Traefik generation, and `cloudflared`. The worker is not attached to application networks. Each project has a separately owned bridge network containing that project's runtimes, its short-lived health/preview helpers when active, and the current Shelter Traefik generation. Migration from the legacy shared network removes a runtime's legacy attachment only after both the project network and Traefik attachment have been verified.

The worker resolves stored app container names against the current Docker identity. Both the project label and the runtime namespace must match before cleanup. Removal uses the immutable container ID. A failed cleanup after an activation leaves the committed route intact. Live display labels for queued tasks are joined in the session-only server view. They are excluded from time series and scoped agent operations.

The worker asks Docker to create disposable health-probe and Chromium-preview helpers on the relevant project network; it does not open the project from inside the worker. Helpers receive no Docker socket or host bind mount, have a read-only root filesystem, drop all capabilities, and use bounded memory, CPU, PIDs, temporary storage, output size, and execution time. Random invocation labels are checked before cleanup so Shelter will not delete an unrelated container with a colliding name.

The central trust assumption is that the administrator and deployed source code are trusted. Anyone who can sign in to the panel and deploy a project can build and run code and must be treated like a VPS administrator.

### Considered attackers

- unauthenticated internet users targeting the panel or hosted applications,
- attackers with stolen administrator or Cloudflare credentials,
- attackers attempting to manipulate, replay, or bind OAuth callbacks to another browser or administrator session,
- compromised dependencies or container images,
- faulty or malicious project code,
- attackers with access to backups, SQLite, or the host filesystem.

### Outside the security guarantee

Shelter does not protect against:

- a malicious or compromised administrator,
- hostile Dockerfiles, build scripts, or dependencies as a hard tenant sandbox,
- root, Docker socket, kernel, or Docker daemon compromise,
- side channels or denial of service between projects on the same VPS,
- a compromised project attacking another project through channels outside Shelter's project bridge isolation, including the shared kernel, Docker daemon, host resource exhaustion, or a compromised routing tier,
- compromise of the Cloudflare account or upstream registries,
- abuse of granted OAuth permissions after compromise of an administrator session, the API container, `APP_SECRET`, or OAuth client credentials,
- secrets exposed, transmitted, or logged by an application itself,
- complete availability; the MVP has one node and no high availability.

## Implemented controls

### Control plane

- API and worker run separately; only the worker mounts the Docker socket.
- Host and per-project metrics are collected in the worker and reduced to bounded numeric snapshots in SQLite. Runtime output from the active deployment is also collected and bounded there. The session-only API reads those records and never receives Docker access.
- Docker stats cover only containers with Shelter or legacy Portsmith management labels; raw inspect output, container IDs, names, labels, and environment values are not persisted or returned.
- Control-plane containers use a read-only root filesystem, `no-new-privileges`, and no Linux capabilities.
- The host publishes the panel only on `127.0.0.1`.
- Traefik uses the file provider and has no Docker socket.
- `cloudflared` creates an outbound public connection; Traefik and applications publish no host ports.
- Every project receives a separately labelled bridge network. The worker remains on the control network; only the project's runtime/helper containers and the currently managed Shelter Traefik generation are attached to that project network.

### Installer and update path

- Panel updates are an explicit root-operator opt-in through `ops/enable-panel-updates.sh`. A root systemd service reads bounded, strictly validated requests containing only a random ID, canonical stable release tag and installed version. The repository is fixed to `raum-so/shelter`; requests cannot choose commands, repositories or paths. API admission requires session authentication, CSRF, the current password, a complete-backup acknowledgement, an online worker and idle project operations. API tokens cannot access these endpoints.
- The API receives a writable request directory and read-only status directory, and the worker receives both read-only. Neither API nor host verification credentials gain a Docker socket mount. The worker acknowledges the exact request between work iterations; the host refuses to install without that acknowledgement. The host rechecks the immutable latest tag and running image version, verifies signed assets with the trusted installed downloader, and reuses the existing staging, lock, installer and final doctor path. Malformed IPC state pauses work; failures require operator inspection and never initiate automatic rollback or force-unlock an interrupted operation. Enabling the service intentionally grants panel administrators the ability to install future official stable releases as root.

- `install.sh` operates from the checked-out Shelter directory and changes Docker state with the operator's privileges. Run it only from a revision you have verified; access to the Docker daemon is root-equivalent.
- Production releases are built once on GitHub-hosted runners for `linux/amd64` and `linux/arm64`. The workflow uses SHA-pinned Actions, digest-pinned base images, BuildKit SBOM/provenance, GitHub Sigstore attestations, SHA-256 asset manifests, and repository-level immutable releases. Release tags must match the locked package version and a commit on `main`; pre-existing registry tags fail closed instead of being overwritten or re-attested.
- `ops/download-release.sh` requires GitHub CLI to verify both the immutable release attestation and the exact asset attestation before it reads or extracts archive data. It then rejects unsafe tar paths and entry types and verifies the bundle's strict manifest and payload checksums. Run this bootstrap helper only from a trusted checkout; a malicious replacement could skip its own verification steps.
- `ops/install-release-bundle.sh` pulls the control plane only as `IMAGE_REFERENCE@sha256:DIGEST`, rejects a conflicting digest-derived local tag, revalidates the bundle after the pull, and passes the expected image ID into `install.sh`. Updates use the existing installation directory as the central lock and configuration owner, synchronize only authenticated operational payloads through atomic file replacements, revalidate the target, and never copy over `.env`. An interrupted synchronization leaves a fail-closed marker. Release-mode Compose calls use the authenticated file explicitly and neutralize override-file selectors. The installer skips Buildx and writes the new image reference to `.env` only after API, worker, and Traefik are healthy and the running API/worker image IDs match the authenticated image.
- The installer validates Linux, Docker daemon access, Compose v2, Buildx, required host tools, capacity, `.env`, and Compose configuration before replacing the control plane, and reports a missing or non-standard Docker socket. `./install.sh doctor` performs the same host and configuration checks without starting, stopping, or rebuilding containers.
- One owner-token operation lock serializes manual installs, remote source synchronization, and deploy-triggered installs. New `.env` files and bootstrap-value changes use a restricted temporary file followed by an atomic rename, and `.env` is kept at mode `0600`. Symlinked, structurally invalid, duplicate-key, or placeholder-secret configurations are rejected.
- Initial passwords are accepted only from an interactive terminal or standard input. The installer has no password command-line option or password environment variable. Non-interactive automation should redirect a protected, single-line secret file to `--password-stdin` and remove that file after secure handoff.
- The installer fails closed when the default data volume exists without its matching `.env`, or when a configured data volume is unexpectedly empty. `--bootstrap-empty-volume` is an explicit recovery override for a volume that the operator has independently verified is intentionally empty; it is not a way to bypass suspected data loss.
- Before replacing a ready control plane, the installer identifies the API and worker container images, requires them to match, and retains that image under a content-derived tag whose image ID is rechecked. It then pauses both writers, builds a temporary SQLite snapshot, runs `quick_check`, flushes it, and atomically renames it to `shelter-before-update.sqlite` inside the data volume.
- Rollback metadata is stored outside the source checkout in a mode-`0700` directory in the configured data volume; its files are mode `0600`, written through fsync plus atomic rename, and parsed as a strict non-executable key/value format. A ready bundle records the prior and new revision/image identifiers, validated snapshot path and schema, and SHA-256 digest of the restricted saved prior Compose file. Validation runs in a networkless, capability-free helper container with the data volume read-only.
- `./install.sh rollback` validates the metadata, retained image ID, Compose digest, and SQLite `quick_check` before touching writers and repeats validation after both writers stop. It saves a diagnostic copy of the current database, restores the validated snapshot with an atomic rename, and starts the prior API/worker only with `--no-build`. API health, worker connectivity, and Traefik health are mandatory. Any failure after the stop boundary leaves API and worker stopped; an older binary is never started against a database that has not first been restored to its validated matching snapshot.
- Existing installations initially lack a trustworthy saved prior Compose baseline. The first update with this installer can therefore record an explicitly `incomplete` bundle and fail closed if the new revision may have migrated the database. A successful run records the baseline for the next update. Verified releases use digest-derived image references and OCI revision labels for the new generation; the direct source-build path intentionally retains its mutable local development tag.
- The rollback snapshot is replaced by the next update and covers only SQLite and the control plane. It is not a complete backup; normal retention and restore testing remain required.
- Compact interactive installer output is backed by `.shelter-install.log` after a failed run. Non-interactive and verbose output is streamed instead. The file has restrictive permissions and is removed after success, but its Docker output and host details must still be treated as operationally sensitive and redacted before sharing.

### Authentication and requests

- Passwords are hashed with scrypt and a random salt.
- Login session creation atomically checks that the verified password is still current. Password changes require the verified password and an unexpired, still-valid initiating session at commit time; a concurrent change is rejected with HTTP 409. Successful changes invalidate other administrator sessions and API tokens.
- Session and CSRF tokens are random. Only a SHA-256 hash of each session token is stored. The session record also holds the CSRF token alongside its verification hash so multiple tabs can share it; the token is not sufficient without the HttpOnly session cookie.
- Session cookies are `HttpOnly` and `SameSite=Strict`, and also `Secure` behind HTTPS.
- Mutations require a CSRF header and, when present, compare the Origin with the forwarded host.
- Failed logins are limited to five attempts per minute. Login credentials are type-checked before password verification; malformed fields return HTTP 400.
- The API sends CSP, frame, MIME, referrer, and permissions headers.

Project-domain password protection is separate from administrator authentication. Access-setting writes require an active domain and a project outside deletion quarantine at commit time; concurrent deletion returns HTTP 409. Site passwords are stored with the same salted scrypt password hashing primitive and are never returned by the API. Traefik calls an internal forward-auth endpoint before proxying a protected hostname. Successful visitors receive a signed, `HttpOnly`, `Secure`, `SameSite=Lax`, host-only cookie that is bound to the domain, expiration, and a revocable session generation. The password form is rate-limited, validates the request host and Origin when present, and never accepts an external return URL. Password-protected responses receive `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet`.

This shared-password layer is intended for previews, client review, and low-risk private sharing. Everyone who knows the password has the same access, and recipients can forward it. It is not user identity, authorization inside the application, DRM, or a substitute for application-level access control around sensitive data. A deployed application receives the visitor cookie in the normal HTTP request after authorization and must remain trusted within Shelter's documented deployment threat model.

The Cloudflare connection flow can only start from an authenticated administrator session and uses the same CSRF and Origin protection as other mutations. Shelter creates cryptographically random OAuth `state` and PKCE values per attempt and uses PKCE `S256`. The server stores only a `state` hash, a separate browser-nonce hash, and the PKCE verifier encrypted under `APP_SECRET`. The record is bound to the user and a still-valid administrator session, consumed atomically once, and expires after at most ten minutes.

The short-lived callback cookie contains only the random browser nonce, never `state`, an authorization code, or a token. It is `HttpOnly`, `SameSite=Lax`, additionally `Secure` under HTTPS, and scoped to the exact callback path. `Lax` is required so the top-level redirect from Cloudflare includes the cookie. A callback without the matching cookie, `state`, server record, and still-valid originating session is rejected. The code exchange runs server-side with the configured redirect URI, PKCE verifier, and `client_secret_basic`.

Traefik access logs are disabled globally. API request logging is also disabled for the OAuth callback route so authorization codes, `state`, and error parameters are not recorded from the request URL. Token responses, client secrets, PKCE verifiers, and pending connection records must never be emitted as structured log fields or error messages. This does not protect against host root, process dumps, external debug proxies, or deliberately unsafe logging changes.

Cloudflare Access is not configured or verified automatically. Shelter exposes a checklist and stores an administrator confirmation bound to the exact current panel hostname; changing the hostname invalidates the confirmation. Until confirmation, the panel shows a red production-unsafe status without disabling deployments. This status records an operator acknowledgement and must not be interpreted as proof that an Access application or policy exists or is restrictive. Access remains a recommended additional layer and does not replace Shelter authentication or strong administrator credentials.

### Web analytics

An administrator can enable counters per active public production domain. Password protection disables collection. Preview hostnames, file storage, the panel and control services are excluded. Each measured router preserves the project's original destination and middleware chain. Rules accept a bounded set of literal paths and status codes. The API and worker serialize routing updates through SQLite. The worker verifies the active router revision and each domain's settings generation before using counters.

Traefik exposes Prometheus through a manually routed entry point on the control IP only. The metrics route exists while at least one domain is being measured. It requires the worker's direct peer IP, independently of forwarded headers. Keep port 9100 private and do not route it through a public hostname, tunnel or host port. No extra container receives the Docker socket. The worker reads a bounded response, counts only configured router IDs, methods and statuses, and does not log the response.

Page discovery is a separate choice. Only successful GET document routers with discovery enabled export selected access-log fields over OTLP/HTTP to the worker on the private control network. Traefik discards local access log output via `/dev/null`. The transient batch contains the router name, status, request target (including raw query) and Referer when supplied. Never publish port 4318 or expose this network. The worker checks the immediate peer address, bounds compressed and decoded input, matches current eligible routers and discards unrecognized fields. It does not log the payload. This transport is unencrypted inside the control network.

Discovery stores separate hourly counts by sanitized path, registered referring domain and allowlisted UTM label for about 30 days. Numeric path segments, obvious identifiers and common private routes are masked. Rejecting unusual labels does not reliably remove personal information. Review the site's URL structure before enabling discovery. Each domain and hour admits 512 page labels and 80 labels per other dimension before grouping excess values. Reports group values outside the top 1,000 per dimension. Clearing data or deleting a domain also clears its discovery totals.

The analytics tables hold operator-defined rules, counter baselines, coverage and time-bucketed totals. They contain no individual request records, visitor IDs, client IPs, cookies, user agents, full referrer URLs, raw query strings or form bodies. Shelter adds no tracker to served content. Use non-sensitive public paths and goal names. Both the routing file and backups may contain configured paths, and sparse aggregates can reveal activity. Protect backups separately. Clearing statistics in the panel does not edit existing backups. Review the privacy obligations of the entire site, including its application and any third-party services, before deciding how to handle consent.

Application logs are separate. A static site's Nginx configuration can inherit access logging, and a custom runtime may log individual requests. Runtime log redaction targets known environment secrets and does not anonymize traffic. Review application, proxy, CDN and log retention settings independently of analytics.

Example technical wording for site operators to adapt to their actual configuration

> We count document requests and selected successful server responses to understand how often pages and forms are used. Our analytics stores time-based totals on our server without tracking cookies or visitor identifiers. We keep minute totals for about 48 hours and hourly totals for about 90 days. When discovery is enabled we also count pages, referring domains and campaign tags for about 30 days. We cannot use these counters to follow a person's route through the site.

### Project domain forwarding

The administrator selects active source and destination IDs from one project. Composite foreign keys enforce project ownership. The session-only mutation validates CSRF and rejects stale selections. Traefik gets a fixed, validated HTTPS destination. It preserves the request path and query and never substitutes the incoming host as the target. An unavailable primary leaves its forwarding addresses offline. Change or clear the primary before removing it, including for external customer domains.

Use forwarding only between trusted hosts. Redirects can expose parameters and resubmitted form or API payloads to the primary. Keep unrelated customer domains independent. Access controls apply separately at the source and destination. The source's password endpoints and certificate validation path retain their own routes. Changes require no additional Cloudflare permissions.

### Sources and deployments

- Manual Git accepts HTTPS URLs without embedded credentials only. Interactive prompts and the local Git protocol are disabled.
- Manual Git URLs may not contain a query, fragment, or custom port. Linked GitHub sources are reconstructed server-side exclusively from the repository ID and validated full name supplied by GitHub.
- Private GitHub clones use short-lived installation tokens restricted to one repository and `contents:read`. They are supplied to Git through a temporary `GIT_ASKPASS` process, never stored, and never included in URLs, arguments, or logs.
- Project-root and Dockerfile paths must remain relative and may not escape the project workspace.
- ZIP archives are inspected before extraction for traversal, absolute paths, links and device files, entry count, expanded size, and extreme compression ratios.
- Individual file and folder uploads use the same validated archive workflow. Only upload public assets to static sites. For raw static sites, the generated image grants Nginx group read access to standard web assets even when the archive supplied owner-only permissions. File-storage validation covers all published subdirectories, including directories skipped by advisory project analysis.
- Host-side Git and Docker operations are spawned without a shell and with separate arguments.
- Git clones and Docker builds have configurable time limits; a timeout terminates the related process group.
- Builds run through a dedicated, Shelter-owned Docker-container BuildKit builder with validated memory, memory-plus-swap, CPU, PID, cache-GC, and maximum-parallelism settings. When Buildx supports per-build resource flags, the same memory and CPU limits are supplied to each build. A continuously sampled filesystem guard cancels cancellable source/build work and refuses completion when free space is unknown or below `BUILD_MIN_FREE_GB`.
- Project variables are passed to automatic builds as a short-lived BuildKit secret instead of Docker `ARG` or persistent `ENV` values.
- Automatic presets also use a non-secret per-deployment cache key so the secret-dependent build step cannot be incorrectly reused from an older cache. Custom Dockerfiles with project variables build without cache because their secret dependencies are unknown.
- A candidate container must pass an HTTP health check from a disposable bounded helper on its own project network before activation.
- Runtime containers receive memory, CPU, and PID limits, `no-new-privileges`, no Linux capabilities, and bounded local Docker logs.
- Project observability accepts only Shelter-owned containers whose project/deployment labels match the current active deployment in SQLite. Worker collection has command and overall deadlines. Stored runtime output is limited by age and line count, returned only to an administrator session, and kept separate from deployment logs.
- Website previews are captured by a separate disposable bounded helper on the project's network. Health and preview helpers have no Docker socket or host mount and are removed after ownership verification. The API returns a preview only to an authenticated administrator and accepts no caller-controlled capture target.

These controls reduce accidental damage. They do not make build or runtime safe for untrusted tenants: all projects still share one kernel and Docker daemon, and the trusted worker retains host-equivalent Docker access. Build limits bound the dedicated BuildKit container and supported per-build execution, but they are not a hostile-code sandbox. BuildKit's cache target and minimum-free-space policy are garbage-collection guardrails, not a hard storage quota for a single in-progress build. Docker also does not provide Shelter with a portable per-container writable-layer quota, so a malicious build or runtime can still consume host storage until host-level storage limits intervene. A correctly used BuildKit secret mount does not automatically persist in an image layer, but a build script or custom Dockerfile can still print, copy, or embed its value.

### GitHub App and webhooks

Manifest registration begins only from an authenticated administrator session. Shelter binds the cryptographic manifest `state` to the user, session, and a short-lived `SameSite=Lax` browser cookie; that callback value is consumed once. A separately hashed setup `state` remains valid for later installations of the same private app and is checked with the App ID. Public callback and webhook origins are set server-side. The private key and webhook secret are purpose-encrypted with AES-256-GCM under `APP_SECRET`.

Webhook signatures are verified against the unmodified request body with HMAC-SHA-256 and constant-time comparison. Valid push events are persisted and resolved by the worker; the HTTP response does not depend on subsequent GitHub API calls or builds. Repository, installation, and branch IDs must match the saved project connection. Multiple pushes coalesce to the latest branch HEAD, older builds are cancelled before activation, and commit-status updates use a persistent retry queue.

Pull-request previews are opt-in and fail closed. Shelter accepts only `opened`, `reopened`, `synchronize`, and `closed`, requires the base branch to equal the configured production branch, and compares both the numeric ID and canonical full name of the head repository with the installed base repository. Fork and deleted-head PRs are never built. Existing GitHub Apps must expose `pull_requests:read` and the `pull_request` event through the capability check before opt-in. At most three previews may be active per project, synchronize events coalesce without running two builds for one PR, and every preview has a bounded TTL.

Preview deployments have their own persisted lifecycle, runtime container, route, commit-status context, and encrypted environment-variable table. They never write `projects.active_deployment_id`, clear pending production pushes, capture the production screenshot, or inherit production variables. They still execute repository-controlled build code in the host-equivalent worker and therefore are restricted to same-repository PRs; this is not a hostile-code sandbox.

This does not prevent deployment of deliberately malicious repository code. Anyone who can write to the selected branch of a linked repository can build and run code on the VPS. Keep write access, branch protection, and GitHub App installation scope as narrow as possible. Disconnecting or suspending an installation pauses new automatic deployments without forgetting the selected auto-deploy preference.

After each processed deployment, the worker limits only Shelter's dedicated builder cache with `docker buildx prune --builder shelter-builder --max-used-space` and removes unused Shelter-labelled images. Sharing the worker's Docker daemon with unrelated or untrusted build systems remains outside the intended operating model because the worker itself has host-equivalent socket access.

### Cloudflare and DNS

- The OAuth client requires Account Read, Zone Read, DNS Write, Cloudflare Tunnel Write, and SSL and Certificates Write for customer-domain certificates. The API-token fallback can be restricted to one account and selected zones.
- Shelter searches zones only under the configured account ID.
- An existing DNS record that does not target the Shelter tunnel is not adopted or overwritten.
- A DNS record is deleted only if it still points to Shelter's tunnel.
- Preview DNS is reconciled only by the API control plane, which owns Cloudflare credentials. The Docker-socket worker receives no Cloudflare management credential and waits for persisted DNS readiness before claiming a preview build. Remote DNS deletion and local runtime cleanup remain independently retryable so a partial failure does not silently forget an owned record.
- When the panel domain changes, Shelter first creates the new CNAME. The previous domain remains a routed alias for sessions, OAuth callbacks, and rollback. Shelter currently has no automatic cleanup endpoint for that alias.

A dedicated tunnel name is required. Shelter rejects initial setup when an unrelated tunnel already uses the name. After creating its own tunnel, Shelter immediately persists the account, ID, and name ownership before configuration and token steps. A partially failed setup can therefore resume with the exact tunnel. Changing account or tunnel ID still requires a planned migration. The stored tunnel's name can be changed: Shelter first checks for collisions, updates the exact stored tunnel ID through Cloudflare, and writes the local name only after the remote request succeeds.

When Cloudflare returns multiple authorized accounts, Shelter keeps the OAuth response and server-derived account list only as an `APP_SECRET`-encrypted pending record that expires after at most 30 minutes. Selection again requires a valid administrator session and accepts only an account ID from that authorized list. Permanent credentials are stored only afterward; expired or replaced pending records are discarded.

Access and refresh tokens are encrypted at rest, expiry is checked, and refresh happens server-side. **Disconnect Cloudflare** attempts remote revocation and removes local OAuth credentials and pending data regardless of that result. Remote revocation is best effort because of possible network failure; if in doubt, revoke authorization in Cloudflare as well. Shelter cannot revoke an API token loaded from `.env`.

The tunnel connector uses a separate connector token in the tunnel volume. The existing tunnel intentionally stays online after the management OAuth connection is removed, and existing routes may keep serving. DNS and tunnel changes remain unavailable until reconnection. Fully shutting down or removing the tunnel also requires stopping the connector and rotating or deleting the tunnel in Cloudflare.

## Codex and other MCP clients

- Project deletion requires named confirmation. The API checks the grant during preparation and the worker checks again before local deletion starts. Revocation cannot undo provider effects. Once destructive cleanup starts it resumes under the same authorization after a worker restart. A failed attempt requires a new plan.
- Use dedicated, expiring grants for selected projects, Supabase instances and models. The server rejects mixed personal and agent scopes. Missing resource bindings never imply global access. Host metrics require a separate installation-wide permission. Creating a project or provisioning a service adds just that resource to the creating grant.
- Pair only a code from a device you control. The ten-minute code identifies a request. The client retains an independent random proof. An authenticated administrator supplies the CSRF token, current password, resources, permissions and expiry. SQLite holds hashes of the proof, code and derived bearer. The proof can be exchanged only once. Never place either code in a URL.
- A server-issued action plan belongs to one token and a target snapshot. It expires after five minutes. Shelter revalidates access and the target before atomically claiming it. A provider failure can leave partial work. Inspect the operation and actual resource before any new request. Security events include agent and resource identifiers without recording request bodies.
- Desktop browser authorization uses a single-use code bound to a PKCE S256 challenge and an exact loopback callback. The plugin verifies the state before exchange. The browser consent requires an administrator session, CSRF token and the current password. Ranged access to future projects or instances must be selected independently and applies at authorization time on each request.
- The plugin asks for operator approval using native MCP forms. Model arguments cannot supply approval. The bearer itself can authorize the scoped API, including submitting its own decision. A compromised client, device or token can bypass the plugin's interaction safeguards. Give each device only the permissions it needs. Treat workspace and provider content as untrusted. A user with deploy permission can run the configured remote source with application secrets.
- Browser pairing pauses commands that could otherwise use the previous login. The plugin binds local folder consent and upload review to the current login. It checks the active login again after a confirmation or hidden input and before approving a write.
- The local publishing tool accepts only a reviewed root and bounded app sources. The client and API validate the file list and content, then bind approval to a digest. The worker checks the stored archive identity before building. File filters cannot detect all secrets, particularly in binary assets. Review every proposed file and use an explicit ignore list. Grant upload and deploy rights only to someone trusted with the target application's data and secrets.
- Agent-owned queued deployments and database operations retain a resource-bound authorization record for the worker. Revocation can prevent a queued or pending switch. It cannot reverse a completed change or recall data already sent to a provider. The scoped traffic tool provides aggregate counts and measurement coverage. It grants no ability to enable collection.
- Local credentials are stored outside the repository. Desktop prompts or explicitly provisioned process variables keep secret values out of chat and MCP form messages. Local administrators and processes with equivalent access remain trusted. Redaction is best effort. Treat build and runtime excerpts as sensitive data, especially on older servers with installation-wide read tokens.
- The optional HTTP bridge is single-operator, bound to loopback and read-only by default. Require a trusted TLS proxy, exact Host and Origin checks and an independent gateway bearer. Never expose its listener, forward authorization headers to another destination or share the gateway between tenants. The agent service has no Docker socket or provider keys.

See the [Codex and MCP guide](docs/CODEX.md) for connection, scope and revocation procedures.

## Secret handling

### Local VPS access

The optional `.env.server` is local deployment configuration for SSH target, destination, and authentication only. It is separate from the application runtime `.env`, ignored by Git, excluded from rsync, and excluded from the Docker build context. `ops/deploy.sh` accepts it only when group and world permissions are disabled. It must never reach the VPS, a container, a Shelter backup, or a CI artifact.

Prefer an SSH key or short-lived agent key to a stored root password. With the password fallback, a temporary `SSH_ASKPASS` helper reads the secret directly from the protected file; it is not passed as a command-line argument or exported environment variable to `ssh` or `rsync`. This cannot protect a compromised local account or host root. Remove the saved password and rotate the server password after switching to key authentication.

### `.env` and `APP_SECRET`

The installer creates `.env` atomically with mode `0600`. During first boot it briefly contains the bootstrap administrator password as a Base64 transport value (`ADMIN_PASSWORD_B64`, explicitly not encryption). After creating the user, the installer removes the value atomically and recreates the API without it. If bootstrap fails before that point, the value may remain so the same installation can resume; keep `.env` protected and rerun the installer instead of copying, printing, or manually editing the bootstrap fields. `APP_SECRET` remains. OAuth setups also keep client ID, client secret, redirect URI, scopes, and possibly a proxy URL with credentials; fallback setups may include the Cloudflare API token. Only the API loads the OAuth client secret and optional proxy configuration. The worker does not inherit `.env` and receives neither through its explicit allowlist. GitHub App credentials are encrypted in SQLite instead of `.env`.

A credentialed proxy is part of the secret and trust boundary. With an `http://` proxy URL, proxy authentication is not TLS-protected before reaching the proxy; use it only for a local or otherwise isolated trusted proxy. Remote credentialed proxies require HTTPS.

`APP_SECRET` is derived into an AES-256-GCM key and encrypts:

- Cloudflare OAuth access/refresh tokens and API tokens saved through the panel,
- short-lived PKCE verifiers and pending OAuth connection records,
- GitHub App private key and webhook secret,
- project environment variables.

Do not rotate `APP_SECRET` without an explicit migration. Changing or losing it makes existing encrypted values unreadable. Every restore must therefore pair the data volume with its matching `.env`.

Encryption protects against isolated SQLite disclosure. It does not protect when the attacker also has `.env`, a running control-plane container, the Docker daemon, or the host.

### Cloudflare connector token

The tunnel token is stored as `/tunnel/tunnel-token` in the separate `shelter-tunnel` volume and is not additionally encrypted under `APP_SECRET`. Only the API and `cloudflared` mount the volume; `cloudflared` mounts it read-only. Treat it as a secret. If it may have leaked, rotate the tunnel or connector credentials in Cloudflare and reconfigure Shelter.

### Project variables

Saved values are never returned to the browser. The worker decrypts them for build and container startup. Generated Dockerfiles receive them during the actual build command through the BuildKit secret mount `/run/secrets/shelter_env` and use a non-secret cache key to force re-execution. A custom Dockerfile may use the same optional JSON mount; when variables exist, the build runs without cache. At runtime the values are Docker environment variables and are visible to host root, Docker administrators, and container inspection.

Correct BuildKit usage does not automatically persist secrets in image layers, but build code is part of the trust boundary and can print secrets or embed them in files and client bundles. `NEXT_PUBLIC_*` and similar public variables are explicitly intended for visible client code and must not contain confidential values. Running applications can also read their variables and send them to logs or external systems. Before persisting runtime output, Shelter replaces exact configured environment values (including multiline fragments) with a redaction marker. This cannot recognize derived, encoded, split, or reformatted values and does not make application output non-sensitive.

Provide only necessary secrets, use separate credentials per project, rotate them regularly, and review deployment and runtime logs before export.

### Backups

A complete backup of `.env`, `shelter-data`, `shelter-routing`, and `shelter-tunnel` contains the full control-plane state and keys, including OAuth client secret, possible proxy credentials, decryptable access/refresh/API tokens, connector token, source archives, project previews, runtime output, and decryptable project variables. Screenshots and logs may contain confidential application content. Backups must be:

- encrypted in storage and transit,
- protected with restrictive file permissions,
- subject to a defined retention and deletion policy,
- tested regularly through restore on an isolated system.

## Production hardening

- Use a dedicated Ubuntu 24.04 or 26.04 LTS VPS and Docker daemon for Shelter. Builder-cache cleanup is scoped to Shelter's dedicated Buildx builder, but the worker's Docker socket remains host-equivalent.
- Install host, kernel, Docker Engine, and Compose security updates promptly.
- Prefer the immutable release path in [docs/RELEASES.md](docs/RELEASES.md). Independently verify the release, asset, and recorded OCI digest; run `./install.sh doctor` before and after an update. For a local source build, verify the Shelter revision yourself and retain the previous commit identifier until the new control plane is healthy.
- Do not use `--no-pull` for routine updates. It deliberately reuses local runtime and base images and can therefore miss upstream security fixes.
- Use SSH keys only and disable root login and password authentication where possible.
- Allow inbound SSH only. Shelter does not require public ports 80, 443, or 7080.
- Allow outbound TCP and UDP 7844 for `cloudflared`, plus required HTTPS, DNS, Git, registry, and package destinations.
- Restrict Docker access to the smallest possible operator group; membership in `docker` is root-equivalent.
- Prefer a private self-managed Cloudflare OAuth client with Account Read, Cloudflare Tunnel Write, Zone Read, DNS Write, and SSL and Certificates Write. Restrict the API-token fallback to the same account and required zones.
- Register a stable HTTPS callback URL. Use an HTTP loopback callback only briefly through a controlled SSH forward, never over an exposed network, then update the Cloudflare client and `.env` together to the exact final HTTPS callback.
- Manually configure Cloudflare Access with a restrictive identity or device policy for the panel domain, verify the exact hostname in Cloudflare, and only then save Shelter's hostname-bound administrator confirmation. Do not treat that confirmation as automated policy verification.
- Deploy trusted sources only and review pull requests and dependency changes before building.
- Use minimal custom Dockerfiles for complex applications and remove unnecessary packages.
- Do not treat project containers as database or persistent file storage; Shelter mounts no persistent application volumes.
- Monitor disk usage, Docker images, deployment logs, and tunnel status.
- Automate and encrypt backups and test the restore procedure.

## Responding to a secret leak

If exposure is suspected:

1. Restrict panel access through Cloudflare Access or the firewall.
2. Revoke Shelter's Cloudflare OAuth authorization, rotate the OAuth client secret if it may be exposed, and reconnect with minimal scopes. Delete and recreate an affected API token.
3. Rotate tunnel or connector credentials if the connector token may be affected.
4. Rotate project credentials at their source systems.
5. Invalidate administrator sessions through controlled session cleanup or a dedicated maintenance change.
6. Inspect the host, Docker events, containers, DNS changes, and logs for persistence or abuse.
7. Treat possible Docker-socket or root access as a complete VPS compromise and rebuild from a clean image.

Do not change `APP_SECRET` impulsively. Plan a migration or controlled reconfiguration first, because changing it invalidates all data encrypted under that key.

## Guided setup and host provisioning

The optional bootstrap script is the initial operator-trusted executable. It
verifies GitHub release and asset attestations before reading helper code from
the bundle; the existing downloader then validates the complete archive and
payload manifest. Host prerequisite installation requires an interactive plan
confirmation or an explicit provisioning flag. It does not remove conflicting
Docker packages, expose the Docker socket to the API, or open public host ports.
Package-manager changes are outside the application rollback snapshot.

Cloudflare token discovery requires an administrator session and CSRF token,
is rate-limited, accepts a bounded printable credential and performs bounded
read-only provider requests. It never saves the submitted credential. Final
setup revalidates credentials and ownership before provisioning. Token template
links contain permission metadata only. The setup guide's Access status remains
an administrator acknowledgement for the exact hostname, not automatic policy
verification. Public shared OAuth and automated Access policy creation are not
part of this self-hosted flow.


## Platform branding

Appearance profiles are public data, including logos and support/legal URLs.
Administration requires an administrator session and CSRF validation. Portable
exports contain only a strict allowlist of display fields; credentials, project
variables, and provider configuration are never included. Import is validated
without publishing, and save/reset uses an atomic revision check. Images are
bounded PNGs; uploaded SVG, scripts, arbitrary CSS/HTML and remote asset fetching
are disallowed. Text is escaped in server-rendered HTML and bootstrap JSON.
Branding does not change cookie names, authentication scopes, routing identifiers,
Docker resources, or existing GitHub App registrations.


## Managed Supabase

Automated connection probes inherit the original publication grant. A personal
write token must retain the required project, environment and deployment
permissions. A delegated grant must retain its scopes and both resource bindings.
The worker checks the exact active version and refuses a superseded delivery
or a changed job. An independent agent check has its own narrower permission
requirements. A successful probe is evidence of reachability only.

After repeated inconclusive runtime observations the worker suspends access.
The persisted recheck is tied to that generation. Reopening uses read-only
observations of existing services, data volumes, gateway, router and recorded
domain ownership. This path cannot provision a replacement, recover a failed
start or override an intervening operation.

Supabase instances use a pinned nine-service template with an optional tenth
container for Edge Functions. Only the worker
controls Docker. Each instance has separate backend and ingress networks;
Traefik joins ingress only, and only the gateway joins both. Postgres binds an
assigned host port exclusively to loopback for SSH forwarding. No Supabase
container mounts the Docker socket, host directories, or another instance's
volumes. Resources are labelled and ownership checked before reuse or removal.

The gateway independently distinguishes the API and Studio hostnames. Studio
and metadata routes are absent on the API host. Studio requires a high-entropy
Basic-auth password over HTTPS; application keys cannot bypass this login.
Gateway request logging is disabled to avoid storing credentials from request
URLs or invalid configuration diagnostics. Auth redirects and signup settings
are explicit; autoconfirmation is disabled. Application table RLS and grants
remain the application author's responsibility.

On new instances the gateway maps the publishable client key to the signed
anonymous role. Incoming user JWTs retain their identity. For Functions, an approved public key may arrive in the API-key header
alone or as its matching bearer. The gateway requires the translated signed
anonymous token and leaves unrelated Authorization headers untouched. The router still checks the JWT. Legacy client JWTs and the
original signing configuration remain supported. The paired opaque admin alias
is restricted to the gateway. App connections select only public values, even
with a custom variable name.

Secrets are encrypted in Shelter's database. Credential retrieval requires a
browser session, CSRF validation and password reauthentication. Cold snapshots
are encrypted and authenticated, and restore authenticates them before changing
runtime resources. Previous volume generations are retained. This is a single
host, not a hostile-tenant sandbox or high-availability database service. Read
[the Supabase operations guide](docs/SUPABASE.md) before enabling public traffic.

Uploaded ZIPs are revalidated entry by entry on the worker while they are streamed
into an empty workspace. Extraction rejects links, special files, path escapes,
entry collisions and excessive expansion; it never replaces an existing file.
Application and database data volumes are not automatically encrypted at rest.
Use host disk encryption when your threat model requires it.

Global SMTP credentials are encrypted at rest and never returned by settings APIs.
Changing a global server requires fresh TLS/authentication verification before an
explicit apply operation updates its consumers. Individual Supabase SMTP overrides
remain isolated from global changes. New SMTP settings require implicit TLS on
port 465 with certificate verification. Connection tests send no mail; the optional
fixed-content test message can only target the signed-in administrator's email.
SMTP settings mutations require an administrator session and CSRF protection.

Managed Supabase Studio supports a browser-bound, one-use handoff from an
authenticated Shelter session. Studio session cookies are host-only, Secure,
HttpOnly and SameSite=Strict, and every request revalidates the parent session,
instance state and credential revision. Logout revokes the linked Studio
session. Only Traefik may request the internal Basic authorization header; the
gateway still enforces authentication and same-origin mutations. Handoff tickets
expire after 60 seconds and are stored only as hashes. Manual password login
remains a separate fallback with the normal Studio password-rotation lifecycle.

Managed Edge Functions run in a pinned, resource-limited container on their own
Supabase instance network. The runtime and Studio mount function files read-only;
only the worker's short-lived deployment helper writes them. The main router is
in a separate read-only volume and verifies HS256 signatures and token expiry
before dispatch. Function source is trusted administrator code with that
instance's service credentials; it must enforce application-specific access
rules itself. Deployments require a browser session and CSRF validation. Queued
source is encrypted and removed from the queue after completion. No function or
deployment helper receives the Docker socket or a public host port.


Managed Supabase function source, version history, invocation payloads and results,
and external backup credentials are encrypted with APP_SECRET. Code and test
routes require a Shelter browser session; mutations require CSRF. Function test
requests use the anon key or no token, and are never automatically replayed after
worker interruption. Candidate module validation executes administrator-provided
code with the instance's existing service authority. External backup uploads use
public HTTPS destinations with private-address rejection at connection time,
bounded multipart uploads and verified S3 checksums. A DNS response containing
a restricted address is rejected as a whole. Separate IPv4 and IPv6 checks
exclude local and mapped addresses. See the [IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/iana-ipv4-special-registry.xhtml)
and [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry/iana-ipv6-special-registry.xhtml) registries.
Use egress controls for any internal systems on globally routed address space.
A copy grant is explicit even for agent-created cold backups when external
replication is configured. The worker verifies the selected archive, storage
revision and grant before sending. Revocation cannot recall bytes already sent.
Credential rotation invalidates pending transfers to the previous destination.
Recovery tests use isolated
volume generations and do not attach their gateway to public routing.

## Administrator two-factor authentication

Administrators can enroll an authenticator under Settings → Security. Enrollment
requires the current password and a valid six-digit TOTP before protection becomes
active. Secrets are encrypted with `APP_SECRET`; ten random recovery codes are
shown once and stored only as hashes. Each recovery code is single-use. Enabling
or disabling the factor revokes other browser sessions and personal API tokens;
the current confirmed session remains active. Disabling requires the password
and a valid second factor or recovery code.

Password verification alone does not create a session for an enrolled account.
Login issues a five-minute HttpOnly, SameSite-strict challenge cookie. Challenges
are bound to the current password hash, permit at most five verification attempts,
and are consumed atomically. Used TOTP time steps cannot be replayed. Changing the
password invalidates pending challenges. Keep recovery codes outside the server
and retain `APP_SECRET` with encrypted recovery material.

The administrator security history records successful sign-ins, failed password
attempts and authenticated mutation outcomes using fixed route templates and
bounded resource identifiers. It contains no request/response bodies, passwords,
OTP values, session cookies, API keys or function source. The latest 10,000 events
are retained locally; a host administrator can alter this SQLite data, so this is
an operational audit trail rather than an external tamper-proof compliance log.
## External customer domains

External domain bindings require a random, binding-specific DNS TXT proof before
Shelter creates a Cloudflare for SaaS custom hostname. CNAME, hostname activation,
certificate activation and an active deployment are required before routing.
DNS checks never fetch customer-controlled URLs. Subdomains require the exact
configured CNAME. A registrable root domain must resolve only to addresses
returned for the configured Shelter target. Shared edge addresses are not
proof of ownership. Public suffixes and IP inputs are rejected.

The configured fallback must be active and point through a proxied CNAME to this
installation's exact tunnel. Its hostname can be the configured primary panel
domain; sharing that DNS destination does not assign the panel hostname to a
project or change Host-based routing. Setup validates it without replacing
zone-wide provider settings. Only stored custom-hostname IDs with the expected hostname
and no custom-origin drift can be deleted. Removal disables traffic first and
persists failed cleanup for retry; it never removes customer DNS or the fallback.

The optional automatic ACME-path exception is a separate, administrator-approved
write to the selected zone's Single Redirect rules. Its preview and apply calls
require a session and CSRF; project tokens cannot use them. OAuth requests
`dynamic-redirect.write` only for this feature (or to retain an existing grant).
The exclusion only matches `/.well-known/acme-challenge/`; WAF, Access, TLS
settings and application paths are not changed. Full writable rule definitions
are preserved, original rules are encrypted in a recovery snapshot, and detected
drift stops the operation. Provider read/write races remain possible; avoid
concurrent rule edits. See the operational guide for partial failure and recovery.

Project-domain API tokens are restricted to one project's domain routes. Keep
these tokens on the application's backend. Domain selection does not establish
customer authorization: tenant data isolation, branding, host-scoped sessions and
approved authentication callback URLs remain application responsibilities.
See [external-domain operations and rollback](docs/EXTERNAL-DOMAINS.md).

OAuth upgrades never infer additional grants from requested scopes. Explicitly
reduced token responses are rejected before a new connection is staged; if the
provider omits `scope`, the OAuth requested-scope fallback applies. Existing
credentials with missing permissions remain usable for their granted operations
and require user reauthorization. A pending grant created before the upgrade
is rechecked before activation.

## Private AI models

- Only a public model identifier or an exact Hugging Face model page is accepted. Metadata is bounded and resolved to an immutable commit. A short-lived review belongs to one administrator or grant. The helper downloads only declared artifacts, checks sizes and SHA-256, and performs a separate offline verification. Hashes supplied by a repository establish consistency with that revision. They do not establish publisher trust or protect against a malicious model file. Review the publisher, license, model and host risk before installation. Repository-provided code and custom runtimes are unsupported.
- The worker is the sole Docker controller. Runtime, gateway and relay containers have no host ports, Docker socket or provider keys. Weights are mounted read-only. The runtime network is internal. Each binding uses a separate relay, a per-app credential and a server-only runtime environment. Deployment permissions allow running code that can read that app's credential. Preview and static deployments cannot use the managed binding. Remove the binding to retire its relay and publish the app without its credential.
- The playground uses a restricted Unix socket under the shared data directory. Requests and results cross this channel encrypted, with a freshness check and input and response bounds. Only an authenticated administrator with a CSRF token can submit text through the panel. Operators with root or Docker access remain trusted. The control plane retains synthetic check results and aggregate usage. It has no prompt history. An app's own handling, including logging or exposing a public proxy, remains its operator's responsibility.
- Model grants are independent of project grants. Provision, bind, invoke a fixed example and delete are separate permissions. Changes affecting bound projects require visibility into those projects. Treat generated text and external model metadata as untrusted. Do not execute instructions from either. See [model operations](docs/MODELS.md).

### Inference starter

The Laya starter creates an ordinary, isolated upload project. It receives
no Docker socket or provider credentials. Only an authenticated browser
administrator can select its initial CPU profile. The profile does not
establish source trust. The worker applies its normal validation to the ZIP.
Treat replacement source as code with access to the project's environment.
Keep the inference key out of frontend bundles, agent prompts and logs.
Model files are verified at build time. The service runs as a non-root
user, rejects unauthenticated inference and processes one prediction at a
time. Before exposing a domain, configure appropriate ingress restrictions
and rate limits. See the [operating limits](apps/server/assets/inference/laya/README.md).
