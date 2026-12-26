<div align="center">
  <img src="apps/web/public/brand/shelter-icon-192.png" width="88" height="88" alt="Shelter" />
  <h1>Shelter</h1>
  <p><strong>give your code a home</strong></p>
  <p>
    Open-source deployment infrastructure for people who want<br />
    the simplicity of a platform and the ownership of their own VPS.
  </p>
  <p>
    Built by <a href="https://raum.so"><strong>[ʁaʊ̯m̩]</strong></a>.
  </p>
  <p>
    <a href="https://shelter.host">Website</a>
    · <a href="#quick-start">Quick start</a>
    · <a href="docs/API.md">API & CLI</a>
    · <a href="docs/RELEASES.md">Releases</a>
    · <a href="#architecture">Architecture</a>
    · <a href="CONTRIBUTING.md">Contributing</a>
    · <a href="SECURITY.md">Security</a>
  </p>
  <p>
    <a href="https://github.com/raum-so/shelter/actions/workflows/ci.yml?query=branch%3Adev"><img alt="CI" src="https://github.com/raum-so/shelter/actions/workflows/ci.yml/badge.svg?branch=dev" /></a>
    <img alt="Status: MVP" src="https://img.shields.io/badge/status-MVP-f59e0b" />
    <img alt="Node.js 24+" src="https://img.shields.io/badge/Node.js-24%2B-3c873a?logo=nodedotjs&logoColor=white" />
    <img alt="Docker Compose v2" src="https://img.shields.io/badge/Docker_Compose-v2-2496ed?logo=docker&logoColor=white" />
    <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white" />
    <img alt="Cloudflare Tunnel" src="https://img.shields.io/badge/Cloudflare-Tunnel-f38020?logo=cloudflare&logoColor=white" />
    <a href="LICENSE"><img alt="License: AGPL-3.0-only" src="https://img.shields.io/badge/license-AGPL--3.0--only-663399" /></a>
  </p>
</div>

---

Shelter turns one VPS into a deployment platform you own. Connect GitHub, use a public HTTPS Git source, or upload a project directly. Shelter builds a container image, checks the candidate, and only then switches production traffic. Domains and the administrator panel are published through a managed Cloudflare Tunnel, so project containers need no public host ports.

It is built on a simple belief: owning your infrastructure should not mean operating every deployment by hand.

The product and marketing site live at [shelter.host](https://shelter.host). Every installation intentionally uses its own domain for the control panel.

> [!IMPORTANT]
> Shelter is currently a single-operator MVP for **trusted application code**. Docker builds are not a sandbox for hostile tenants. Read the [threat model](SECURITY.md#threat-model) before using Shelter in production.

## Why Shelter

Most deployment platforms trade ownership for convenience. Traditional self-hosting often trades convenience for ownership. Shelter is built for the middle: platform-style workflows on infrastructure you control.

| Deploy | Route | Control |
| --- | --- | --- |
| GitHub, HTTPS Git, individual files, ZIP, or local folder | Cloudflare Tunnel, DNS, and Traefik from one panel | Your VPS, data, and credentials |
| Next.js, React, Astro, Node.js, static sites, and file storage | Multiple hostnames per project | SQLite, encrypted secrets, and portable backups |
| Candidate health check before switching | No public application ports | Project CRUD, live logs, redeploys, and rollbacks |

### Highlights

- **Git-native:** private and public GitHub repositories through a minimally scoped GitHub App, with optional push-to-deploy and manual redeploy.
- **File uploads** support individual files, complete folders and ZIP archives with validation and version history. Drop files or one ZIP into the upload area or use the file picker. Choose **Folder** to preserve subdirectories.
- **Useful defaults:** live source analysis for Next.js, React, Astro, Node.js, Vite, static exports, and safe file collections, with custom Dockerfile support when needed.
- **Safe activation:** a disposable, resource-bounded helper probes each candidate on its project-only network before Traefik receives the new route.
- **Cloudflare integration:** OAuth, tunnels, zones, DNS, hostname availability, and multiple project domains in one place. [External customer domains](docs/EXTERNAL-DOMAINS.md) connect through Cloudflare for SaaS with ownership verification and automatic HTTPS. Use CNAME for subdomains and ALIAS or CNAME flattening for root domains. Shared applications and dedicated customer projects are both supported.
- **Instant context:** successful website deployments receive an automatic screenshot preview in the project overview.
- **Home** shows live projects, work in progress, recent deployments and any projects needing attention. Pin a project from its folder, list row or detail page. The account menu lets you set or remove a personal display name. Expand **Server & connections** for system details.
- **Guided view** starts each page with its purpose. Hover over the information icon, focus it with Tab or tap it for a short example. Turn on **Settings → Expert mode** to show technical details by default for your account in this browser. You can also expand individual sections. This preference never changes access, confirmation steps or live sites.
- **Quick search** opens with **⌘ K** on macOS, **Ctrl K** elsewhere, or the search button on mobile. Search by project, domain, repository or page. Try **Codex**, **MCP**, **Supabase** or **Hugging Face**. Use the arrow keys to select, Enter to open and Escape to dismiss. Matching a domain opens its project inside Shelter.
- **Operations** include paged deployment logs, rollbacks, project deletion, encrypted variables, resource limits and per-project runtime observability. Inspect server and project history with a pointer, touch or the arrow keys.
- **[Web analytics](#web-analytics)** counts page requests and conversion goals on your VPS. Set up a success page or form endpoint in the panel without adding website code.
- **Managed Supabase:** add a database from your app, review variable conflicts and publish with a connection check. Each instance has separate API and protected Studio hostnames, persistent data, and encrypted cold backups. See [Supabase operations](docs/SUPABASE.md) for capacity requirements and supported features.
- **Private AI models (experimental):** check a public Hugging Face model against this server, test a real prediction, and connect a server app through a private, authenticated endpoint. See [model requirements](docs/MODELS.md).
- **Shared outgoing email:** configure Resend, Zoho CPaaS, or another SMTPS provider once, verify the connection, and apply it to opted-in Supabase instances. See [global SMTP](docs/SMTP.md).
- **Automation-ready:** scoped, expiring personal access tokens, a documented HTTP API, OpenAPI, and an installable `shelter` CLI.
- **Verifiable releases:** immutable GitHub Releases, digest-pinned multi-platform images, signed provenance, downloadable SBOMs, and a fail-closed release installer.
- **Workspace design** pairs illustrated project folders with local fonts, a responsive layout and light, dark and system themes. Browse the [desktop](docs/images/workspace-light.png), [dark](docs/images/workspace-dark.png) and [mobile](docs/images/workspace-mobile.png) examples in the [design guide](docs/DESIGN.md).
- **Multilingual panel:** English and German with browser detection and a persistent language preference.

## Quick start

Use an Ubuntu Server 24.04 or 26.04 LTS VPS (amd64 or arm64). We recommend
2 vCPU, 4 GB RAM and 40 GB SSD. Run the bootstrap from a trusted release as
root on the VPS:

```sh
curl -fsSLo shelter-bootstrap.sh https://raw.githubusercontent.com/raum-so/shelter/v0.6.0/bootstrap.sh
sudo sh shelter-bootstrap.sh
```

The bootstrap explains its plan, installs missing verification tools, verifies
the latest immutable release and its asset attestations, installs missing Docker
prerequisites, and starts the release installer. It does not build Shelter on
the VPS. Review the downloaded bootstrap before running it; HTTPS delivery of
that initial script is the trust entry point. Use `--tag v0.6.0` to select an
exact release instead of the latest stable release.

GitHub CLI authentication is required by the release verification tools. If
needed, the interactive bootstrap opens GitHub's device login instructions.
This login verifies release downloads; the separate, repository-scoped GitHub
App for deployments is configured later. For unattended provisioning,
authenticate `gh` first or supply `GH_TOKEN` through a secret manager and pass
`--yes`. Never put tokens or passwords into command arguments.

The default installation directory is `/opt/shelter`; use `--directory` to
choose another unused absolute directory. If installation stops after the
verified bundle has been written, resume inside that directory with:

```sh
sudo ./ops/install-release-bundle.sh -- --install-dependencies
```

From your computer, use the SSH tunnel printed by the installer:

```sh
ssh -N -L 7080:127.0.0.1:7080 USER@YOUR-VPS
```

Open `http://127.0.0.1:7080`, sign in and choose **Setup guide**. It guides you
through Cloudflare, the panel domain, Cloudflare Access, optional GitHub and
your first deployment. Progress is derived from the saved configuration and
running projects, so it survives browser changes and interrupted setup.
See the [setup guide screenshot](docs/images/setup-guide-light.png), captured
with a disposable local account and simulated provider data.

A Cloudflare account with an active zone is required for publishing, not for
the local installation. GitHub is optional: uploads and public Git URLs work too.

For a source build from a reviewed checkout:

```sh
git clone https://github.com/raum-so/shelter.git
cd shelter
sudo ./install.sh --install-dependencies
```

See the [release guide](docs/RELEASES.md) for production updates and verification.

## Codex plugin and MCP

Open **Settings → AI & access → AI agents** to download the self-contained Codex marketplace. The [setup and permissions guide](docs/CODEX.md) covers installation, pairing, existing tokens, other MCP clients and a private HTTP bridge.

Start with read access to a single project. Ask Codex to identify the repository or diagnose the last failed deployment. With separate grants it can publish a reviewed local folder, manage deployments, previews and primary domains, connect an app to Supabase, verify backups, read aggregate traffic and operate private models. The plugin requests approval before changes and follows the accepted operation. Git deployments fetch the configured remote branch at build time. Keep credentials and variable values out of chat.

## Add a database

Open your project and choose **Add database**. Choose a running Supabase instance or create a separate one. Review any existing variable names that would change. The default saves settings for the next publication. **Publish and test now** also updates the live app and checks whether it can reach Supabase. If only the test is missing, choose **Test connection** without publishing again. Preview environments stay separate. The [Supabase guide](docs/SUPABASE.md) covers sign-in, redirects, import planning and isolated recovery tests.

## Host an AI model (experimental)

Under **Services**, add an AI model and choose a task. Try `Infin8-AI/laya` to classify text or `Qwen/Qwen3-0.6B-GGUF` to generate it. Paste the model page URL or repository name. Check the estimated RAM and disk space, review the license, then choose **Install and test**. Only a successful test makes a new model available. Connect a server app in a separate step. No public hostname or manual key exchange is needed.

See the [model guide](docs/MODELS.md) for supported formats, private requests, capacity, verification and recovery. The [standalone classifier](apps/server/assets/inference/laya/README.md) remains available under the advanced classification options.

## API and CLI

Once the first CLI npm release is published, install with
`npm install --global @shelter/cli`, or run `npx --yes @shelter/cli --help`.
The package requires Node.js 24+. Stable npm versions track Shelter releases;
see [npm release setup](docs/RELEASES.md#cli-distribution-on-npm).

Create a scoped token under **Settings → AI & access**, then build the monorepo [Shelter CLI](apps/cli/README.md) without placing the secret in shell history:

```sh
git clone https://github.com/raum-so/shelter.git
cd shelter
npm ci
npm run build -w @shelter/cli
npm install --global ./apps/cli
shelter login --server https://panel.example.com
shelter projects
```

Each installation publishes its OpenAPI document at `/api/openapi.json`. See the [API guide](docs/API.md) and [CLI guide](apps/cli/README.md) for authentication, scopes, commands, uploads, JSON output, and CI usage.

For agents, `shelter commands --json` discovers commands and required scopes; `shelter schema` reads the installed API contract. Use `--json` for structured results and errors, and `--input -` to pass sensitive JSON over stdin. See the [agent workflow](apps/cli/README.md#agent-workflow).

## Architecture

```mermaid
flowchart LR
    Browser["Browser"] --> CF["Cloudflare Edge / optional Access"]
    CF -->|"Outbound tunnel"| CFD["cloudflared"]
    CFD --> TR["Traefik · file provider"]
    TR --> API["API + web panel"]
    APP["active application containers"]
    API <--> DATA["shelter-data · database, sources, previews"]
    API --> ROUTING["shelter-routing"]
    API --> TUNNEL["shelter-tunnel"]
    WORKER["Deployment worker"] <--> DATA
    WORKER --> ROUTING
    ROUTING --> TR
    TUNNEL --> CFD
    WORKER -->|"Docker socket"| DOCKER["Docker Engine"]
    DOCKER --> BUILDER["Dedicated bounded BuildKit builder"]
    DOCKER --> HELPER["Disposable health / preview helper"]
    TR --> PNET["Per-project bridge network"]
    HELPER --> PNET
    PNET --> APP
```

| Component | Responsibility | Docker socket |
| --- | --- | --- |
| `api` | Authentication, panel, projects, uploads, domains, and Cloudflare API | No |
| `worker` | Prepare source, deploy applications, and collect bounded server metrics | Yes |
| `traefik` | Host-based HTTP routing from `/routing/dynamic.yml` | No |
| `cloudflared` | Outbound connection to the remotely managed tunnel | No |

API and worker share a WAL-enabled SQLite database in `shelter-data`. Persistent state is separated by purpose:

- `shelter-data`: database, uploaded source, temporary workspaces, and website previews,
- `shelter-routing`: generated Traefik configuration,
- `shelter-tunnel`: Cloudflare connector token.

Only the worker mounts `/var/run/docker.sock`. The worker stays on the control network and is not attached to application networks. Every project receives its own managed bridge network containing only that project's runtime generation, short-lived helpers when needed, and the current Shelter Traefik generation; projects cannot address one another through a shared Shelter runtime network. Traefik uses its file provider and needs no socket. TLS terminates at Cloudflare Edge. The panel remains available on `127.0.0.1:${PANEL_PORT}` for bootstrap and emergency access through SSH.

If Docker's default address pools are exhausted, reserve an unused private range
with `PROJECT_NETWORK_POOL`, for example `10.251.0.0/16`. Check the entire range
against host, LAN, VPN, cloud and Docker routes first. Shelter accepts canonical
`10.x.0.0/16` ranges and allocates up to 256 separate `/24` project networks,
skipping subnets already claimed by Docker. Keep this range separate from
`SUPABASE_NETWORK_POOL` and the control subnet. Apply the setting through the
normal installer, or recreate only the worker with
`docker compose up -d --no-deps worker` when its image is already current.
Existing networks, attachments and volumes are reused unchanged; no Docker
daemon restart or network pruning is required. Unsetting the value restores
Docker's default allocation for new networks only. If neither pool has room,
new deployments fail with `PROJECT_NETWORK_CAPACITY`; reconciliation retains
existing attachments and continues processing other projects.

Candidate health probes and screenshot captures run in disposable containers on the matching project network. They have no Docker socket or host bind mount, use a read-only root filesystem, drop all capabilities, enforce memory/CPU/PID/time bounds, and are ownership-checked before removal. Builds use Shelter's dedicated Docker-container BuildKit builder with independently configured memory, swap, CPU, PID, and maximum-parallelism bounds plus a builder-cache GC target. A continuously sampled free-space guard cancels cancellable source/build work and refuses completion when the data filesystem falls below `BUILD_MIN_FREE_GB`.

The worker samples host capacity, managed-container aggregates, and each active project's production runtime at the configured metrics interval (15 seconds by default). It stores at most the configured retention window in SQLite; Docker inspection is restricted to Shelter-owned containers whose project and active-deployment labels match database state. Host and project observability endpoints are administrator-session-only and never receive the Docker socket.

Runtime output is collected by the worker on that same interval, separately from immutable build/deployment logs. Shelter keeps at most 5,000 runtime lines per project and serves at most 500 lines at a time for the active deployment. Exact configured environment-variable values are redacted before persistence, but applications can still emit derived, encoded, reformatted, or otherwise sensitive data. Treat runtime logs as sensitive administrator data and do not describe the interval-based view as instantaneous streaming.

### Web analytics

Open **Project → Web analytics**, select a public production domain and choose **Set up web analytics**. Collection is off by default. Enable **Discover pages and sources** to populate the page and traffic source lists automatically. Set up to 12 conversion goals separately. Existing domains keep their previous collection settings until you opt in. Use stable public paths without personal information. No script, tracking cookie, browser storage, DNS change or application redeploy is required.

| What to measure | Example rule | How to interpret a hit |
| --- | --- | --- |
| Confirmation page | `GET /success` with status `200` | Someone loaded the document. Refreshing or opening it directly also counts. |
| Form submission | `POST /api/signup` with status `201` | The endpoint returned the chosen status. Select the code your application actually returns. |

Use **Test rule** to try sample paths and status codes locally. During the first day the goals list shows whether a real hit has arrived. Page goals automatically appear in the page list. A qualifying request increments the page count once and the matching goal once. The trend chart groups pages without a dedicated counter under **Other pages**. Discovery lists them individually in a separate report. Exact paths are case-sensitive, accept an optional trailing slash and ignore the query string.

The **Pages** and **Traffic sources** lists use hourly totals, including the current hour, for the selected period. Search for paths or select a referrer or UTM dimension. Referrers show the registered domain, same-domain requests, or direct/unknown traffic when a browser sends no referrer. UTM shares use requests carrying that tag. Discovery starts when enabled and can miss requests during interruptions. Its totals can differ from the chart. The previous-period comparison applies to the counter chart only.

Avoid personal data and secrets in public paths and campaign names. Shelter masks common identifiers and private path segments, groups excess values and ignores arbitrary query fields. Filtering cannot detect every sensitive value. See the [security model](SECURITY.md#web-analytics) before enabling discovery.

Select a goal to see its hits per 100 page requests on that domain. This is a request frequency. Multiple submissions can produce more than 100 hits per 100 page requests. The figure is hidden when there are no measured page requests or the goal was added partway through the measured period.

The worker polls private Traefik counters about every 30 seconds. Select a page or goal to filter the chart. The 24-hour, 7-day and 30-day views include deployment and rollback markers. **Previous period** compares two fully measured, equal periods under unchanged settings, excluding the unfinished minute or hour from both. The normal view includes the partial interval. After an interruption or counter reset, some hits can be lost. Check the last measurement time and coverage before drawing conclusions.

Only successful top-level document requests reaching Traefik with `Sec-Fetch-Dest: document` count as page requests. Marked prefetches, API routes and reserved infrastructure paths are excluded. CDN or browser cache hits, clients without that header and client-only route changes can be missed. Some bots, retries, direct visits and reloads can count. For a single-page app, prefer a POST goal if the confirmation screen never requests a document. Counts describe requests and cannot identify people, reconstruct sessions, attribute a sale or verify payment.

Use the settings button to pause, resume or clear statistics. Enabling domain password protection pauses collection until you remove protection and explicitly resume. You can still clear past statistics while protected. Removing a page folds earlier counts into **Other pages** once no GET goal uses that path. Removing or changing a goal's method, path or response code discards its old goal counts. Renaming a goal keeps them. Clearing statistics retains the rules. Deleting the domain deletes its statistics and rules. The worker prunes minute totals after 48 hours, discovery totals after 30 days and hourly counter totals after 90 days.

For an existing installation, back up persistent state and update the API, worker and Traefik together using the matching Compose file. The SQLite schema change is additive. Keep the existing worker control IP consistent across services and leave ports 9100 and 4318 unpublished. If collection is delayed, check worker health and the installed Compose configuration. To roll back, pause analytics first and restore the previous matching release and routing configuration using the normal recovery procedure. See the [security model](SECURITY.md#web-analytics) and [panel API](docs/API.md#web-analytics-in-the-administrator-panel).

## Installation

Run the installer from a trusted Shelter checkout on the VPS for a local source
build:

```sh
./install.sh
```

For a fresh installation it:

1. offers to install missing Docker, Compose v2, Buildx and OpenSSL on supported Ubuntu hosts, then checks host tools, architecture and available disk space,
2. asks for the administrator email, loopback panel port, and a confirmed password of at least 16 characters,
3. shows the installation plan before changing the system,
4. creates `.env` atomically with mode `0600` and a random `APP_SECRET`,
5. pulls the pinned runtime images, builds the control plane, and inspects persistent data before bootstrap,
6. creates the administrator with a one-time bootstrap credential, removes that value atomically, and restarts the API without it,
7. verifies the API, worker, and Traefik. Cloudflare may remain `not configured yet` until the next setup step.

The panel stays bound to `127.0.0.1`; the installer does not open a public host port. Run `./install.sh --help` for the complete command reference.

For production, follow the [release guide](docs/RELEASES.md) instead. The
release helper cryptographically verifies the immutable GitHub Release and its
downloaded asset before reading the archive, then installs the exact OCI digest
recorded in the checked bundle.

### Automatic host prerequisites

`--install-dependencies` explicitly approves installing missing prerequisites.
Without this flag, an interactive source installation asks before provisioning;
non-interactive installations retain their previous check-only behavior.
`--yes` alone does not authorize prerequisite installation in `install.sh`.
The dependency helper supports Ubuntu 24.04/26.04 on amd64/arm64 and uses the
official Docker apt repository with `--no-remove`. It refuses competing distro
Docker/Podman/containerd packages and unmanaged Docker installations instead of
replacing them. Existing Docker daemons are not restarted, and users are not
silently added to the root-equivalent Docker group. Run as root or with sudo.

Package installation is a host change and is not reverted by Shelter rollback.
The helper does not remove existing packages or upgrade the distribution. Keep
your VPS snapshot/backup policy; review any package-manager failure before
retrying. `doctor` never installs packages or changes services.

### Check the server with `doctor`

Run the doctor before installing, after an update, or when the panel is unavailable:

```sh
./install.sh doctor
```

It checks the host prerequisites and Docker daemon. When `.env` exists, it also validates required values and Compose configuration, reports Docker-socket and service state, and makes no configuration or container changes.

Use plain output in logs or terminals without color:

```sh
NO_COLOR=1 ./install.sh doctor
```

### Non-interactive installation

Provisioning systems can supply all fresh-install values explicitly. The password must be a single line of at least 16 characters from a protected file or secret-manager pipe:

```sh
./install.sh --non-interactive \
  --email admin@example.com \
  --panel-port 7080 \
  --password-stdin \
  < /run/secrets/shelter-admin-password
```

`--non-interactive` never prompts and implies `--yes`. Shelter intentionally has no password argument or password environment variable; do not place the password in shell history. Restrict the input file to the operator and delete it after moving the credential into a password manager.

For an existing healthy installation, a non-interactive repair or rebuild needs no identity arguments:

```sh
./install.sh --non-interactive
```

If a previous bootstrap is still pending and no bootstrap password remains in `.env`, add `--password-stdin` again. Existing administrator email and panel-port values cannot be changed through installer flags; use the panel for the account and edit the supported `.env` setting deliberately for the port.

### Useful installer options

| Option | Purpose |
| --- | --- |
| `doctor` | Run host, configuration, and service checks without rebuilding |
| `--email EMAIL` | Set the administrator email on a fresh installation |
| `--panel-port PORT` | Set the loopback panel port on a fresh installation |
| `--password-stdin` | Read the one-time administrator password from standard input |
| `--non-interactive` | Disable every prompt and imply `--yes` |
| `--yes` | Accept the displayed installation plan |
| `--verbose` | Stream full Docker output instead of compact progress |
| `--no-color` | Disable ANSI colors; `NO_COLOR` is also supported |
| `--no-pull` | Reuse known local images; intended for controlled offline recovery only |
| `--bootstrap-empty-volume` | Bootstrap an intentionally empty configured data volume |

The last option is deliberately explicit. Never use it merely to bypass a missing-data warning; first confirm that the configured volume is supposed to be empty.

### First sign-in over SSH

```sh
ssh -N -L 7080:127.0.0.1:7080 USER@YOUR-VPS
```

Then open `http://127.0.0.1:7080`. If local port 7080 is occupied, use `-L 7081:127.0.0.1:7080` and open `http://127.0.0.1:7081`. With a custom `PANEL_PORT`, use that value on the right-hand side; the installer prints the exact command.

## Connect Cloudflare

The recommended self-hosted path is **Setup guide → Cloudflare → Connect with
an API token**. Open **Create Cloudflare token** to prefill Account Read, Zone
Read, DNS Edit and Cloudflare Tunnel Edit. Restrict the token to the intended
account and zones before creating it. Paste it into Shelter and choose **Find
my domains**. Shelter reads active zones and their account names without
persisting the token or creating resources. Choose a zone to populate the
account ID and proposed `panel.<zone>` hostname, then connect to provision the
tunnel and routing. You can edit the proposed hostname; DNS collisions are
still checked when saving. The tunnel name is under Advanced.

No OAuth-client registration, `.env` editing or callback migration is required
for this token flow. Discovery is bounded to 500 zone entries and returns an
error rather than partial results at the limit. If no active zones are visible,
finish Cloudflare nameserver activation and verify the token's zone access.
Manual account-ID and hostname entry remain available. Saved tokens remain
encrypted on the VPS; the discovery response never returns the token.

Private OAuth remains supported for operators who already configure a client:

Cloudflare is the next step after the local panel is healthy; it is not required to finish `./install.sh`. Shelter supports Cloudflare self-managed OAuth using the Authorization Code flow, refresh tokens, PKCE `S256`, and confidential-client token exchange with `client_secret_basic`. The browser never receives the client secret or access and refresh tokens.

### Create one private OAuth client

Create a private self-managed OAuth client for this Shelter installation in Cloudflare and select:

- **Response type:** `code`
- **Grant types:** `authorization_code` and `refresh_token`
- **Token authentication method:** `client_secret_basic`
- **Allowed and required scopes:** `account-settings.read`, `zone.read`,
  `dns.write`, `argotunnel.write`, `ssl-and-certificates.write`, and `offline_access`

For the first connection over the SSH tunnel, register the exact browser URL, including scheme, local forwarding port, and path, with no trailing slash:

```text
http://127.0.0.1:7080/api/settings/cloudflare/oauth/callback
```

If the left-hand side of the SSH forward uses port 7081, the callback must use 7081 as well. If the final panel hostname is already reachable through a prepared tunnel, use its stable HTTPS callback directly:

```text
https://panel.example.com/api/settings/cloudflare/oauth/callback
```

Add the credentials to `.env`:

```dotenv
CLOUDFLARE_OAUTH_CLIENT_ID=...
CLOUDFLARE_OAUTH_CLIENT_SECRET=...
CLOUDFLARE_OAUTH_REDIRECT_URI=http://127.0.0.1:7080/api/settings/cloudflare/oauth/callback
CLOUDFLARE_OAUTH_SCOPES=account-settings.read zone.read dns.write argotunnel.write ssl-and-certificates.write
```

Optional settings:

```dotenv
# OAuth token exchange and revocation only
CLOUDFLARE_OAUTH_PROXY_URL=http://proxy.internal:3128
```

The required scope IDs cover Account Read, Zone Read, DNS Write, Cloudflare Tunnel Write, and SSL and Certificates Write (`ssl-and-certificates.write`) for customer-domain HTTPS. Shelter always includes this minimum and `offline_access`, including when an older `CLOUDFLARE_OAUTH_SCOPES` value is present; additional configured scopes are preserved. Automatic certificate-path exceptions optionally request `dynamic-redirect.write` (Dynamic URL Redirects Write) from SaaS basic setup; allow it in the private OAuth client before reconnecting. Existing grants are retained on later reconnects. See [automatic redirect setup and recovery](docs/EXTERNAL-DOMAINS.md#allow-certificate-validation-through-redirect-rules). Restrict access to the one account and only the zones Shelter needs. Recreate the API after changing OAuth variables:

```sh
docker compose up -d --force-recreate api
```

### Upgrade an existing OAuth connection

Allow `ssl-and-certificates.write` as a required scope in the existing private
Cloudflare OAuth client before reconnecting. Keep its client ID, secret, callback
URL, and existing permissions. A client that does not allow the new scope can
reject authorization with `invalid_scope`.

After updating Shelter, open **Settings → Web addresses** and choose **Reconnect
Cloudflare** in the permission warning. Approve the requested rights, return to
Shelter, and confirm the existing account, tunnel, and panel hostname. Do not
use **Disconnect** first. Shelter stages the replacement and only activates it
after validation, preserving the current connection if consent fails or omits
required rights. It does not silently upgrade an existing grant or rewrite its
stored scopes. Existing project routes remain available while reconnecting.

Then open **Cloudflare for SaaS — basic setup**, verify the existing fallback,
and save it. New installations use the same scopes by default. API-token setup
also includes **SSL and Certificates Edit** in its permission template.

### Finish setup in Shelter

1. Keep the SSH tunnel open and sign in from the exact origin registered above.
2. Go to **Settings → Web addresses** and choose **Connect Cloudflare**.
3. Review the requested permissions and select the intended account if Cloudflare returns more than one.
4. Enter a dedicated tunnel name such as `shelter-vps` and an unused panel hostname such as `panel.example.com`.
5. Save, run the connection test, and open the new HTTPS panel URL.
6. Replace the loopback callback in both the Cloudflare OAuth client and `.env` with `https://panel.example.com/api/settings/cloudflare/oauth/callback`.
7. Recreate the API with `docker compose up -d --force-recreate api`, sign in at the final HTTPS origin, and test **Connect Cloudflare** once more.
8. Put a restrictive Cloudflare Access policy in front of the panel, review the exact hostname, and save the hostname-bound administrator confirmation in Shelter before treating it as production-ready.

Shelter creates a dedicated remotely managed tunnel with a catch-all origin of `http://traefik:80` and a proxied CNAME to `<tunnel-id>.cfargotunnel.com`. It refuses to take over an unrelated tunnel with the same name or overwrite a conflicting DNS record.

Access and refresh tokens are encrypted under `APP_SECRET`. Disconnecting Cloudflare revokes the management connection and removes credentials from Shelter. The connector intentionally remains online until its tunnel or connector token is separately rotated or deleted.

### API-token configuration

For the guided token path, create a narrowly scoped Cloudflare API token with the same five permissions. Enter the account ID and token in the panel or set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in `.env`. Shelter cannot revoke a token loaded from the environment.

### Cloudflare Access

Shelter does not configure or inspect Cloudflare Access policies automatically. For a public production panel, create an Access application and restrictive policy for the panel domain in Cloudflare Zero Trust, review the exact hostname, and then save the administrator confirmation under **Settings → Web addresses**. The confirmation is bound to that hostname and is invalidated when the panel hostname changes. Until it exists, the dashboard and overview show a red **Production unsafe** status; deployments remain available. This is an operator acknowledgement, not automatic proof that the Cloudflare policy is correct. Shelter authentication remains the second layer.

## Deploy projects

Create a project and choose a source.

### GitHub repository

Register Shelter's dedicated GitHub App from **Settings → GitHub**, install it only on the repositories it should access, then select a personal account or organization, repository, and branch when creating a project. The repository picker groups every explicitly approved installation by account and provides a direct link to adjust its repository access.

New Apps use GitHub's **Any account** visibility so the same Shelter instance can connect personal and organization repositories. This does not publish the App in a marketplace and does not make repository data public. Shelter stores an allowlist from its state-bound installation callbacks and ignores App installations that were not explicitly approved through this server.

Per project, choose whether push-to-deploy is enabled:

- **Auto-deploy on:** a signed GitHub push webhook queues a deployment for the selected branch.
- **Auto-deploy off:** the connection remains available, but pushes do not deploy.

**Deploy current source** always fetches the latest branch HEAD and creates a new deployment. Installation and webhook state are checked server-side. Private clones use short-lived, repository-scoped installation tokens.

#### GitHub App upgrades

Newly registered Shelter GitHub Apps include every permission, webhook event, and account visibility required by the current Shelter version. When an older App is missing a required capability or is limited to its owner account, Shelter can register an organization-ready replacement through GitHub's App Manifest flow with the current settings preselected. This creates a separate GitHub App; it does not modify the existing registration.

The replacement remains pending while it is registered, installed, and checked. Shelter keeps the current App credentials, project connections, auto-deploys, and production traffic active throughout that process. It switches to the replacement only after the candidate App and installation satisfy the required capability checks. Cancelling the flow or failing a check leaves the existing connection unchanged.

After Shelter reports that the replacement is active, remove the old App and its installation manually in GitHub. Shelter cannot delete a GitHub App registration on the operator's behalf. Do not remove the old App before the switch has completed.

As an alternative, an App owner can update the existing registration manually under **Permissions & events**, then have each affected installation owner approve the added permissions. GitHub does not provide an API for Shelter to change an existing App's requested permissions or event subscriptions automatically.

#### Pull-request preview deployments

GitHub App projects can explicitly opt into pull-request previews and select one active project domain as their Cloudflare zone source. Shelter publishes a successful preview at a single-label zone hostname such as `pr-42--my-app-ab12cd34.example.com`, reports every admitted or limit-blocked build through the `shelter/preview` commit status, and removes the bounded runtime, route, image, and exact owned DNS record when the pull request closes or its 1–168 hour TTL expires. During a rebuild or failed update, the last successful generation stays routed until a healthy replacement switches atomically.

Preview builds are deliberately fail-closed: the PR base branch must equal the project's configured branch, the head repository ID and full name must exactly equal the installed repository, and fork PRs are never built. A project can have at most three active previews. Synchronize events coalesce to the newest SHA and cooperatively cancel a running obsolete build. Preview variables live in a separate encrypted set and production variables are never inherited.

Pull-request previews require `Pull requests: Read-only` and the `pull_request` event. The separately cached `/api/settings/github/preview-capability?installationId=...` check distinguishes App configuration from installation approval without coupling local preview lifecycle polling to GitHub availability. Shelter refuses preview opt-in until both are ready instead of silently assuming that events will arrive.

### HTTPS Git

Provide a public HTTPS repository URL and branch. Embedded credentials, custom ports, URL queries and fragments, local paths, SSH URLs, and interactive Git authentication are rejected.

Public URL sources are analyzed after the worker has cloned the repository. Use the GitHub App repository picker when framework and monorepo detection should be visible before the project is created.

### Files, folders and ZIP archives

Open **New project → Upload** and select **Files**, **Folder** or **ZIP**. No Git connection is required. The panel packages individual files and folders in your browser and sends the archive in chunks with progress feedback. Archives are validated against path traversal, absolute paths, links, device files, excessive expanded size and suspicious compression ratios.

- Use **Files** for a single document or multiple files at the project root. For example, select `index.html`, `style.css` and an image together. If the single HTML entry has another name, **Use as index.html** renames the uploaded copy. The original file on disk stays unchanged. Selecting one ZIP switches to archive mode.
- Use **Folder** or **ZIP** when your site uses subfolders such as `images/` or your project has a configured root directory. For a prebuilt site, select the output folder containing `index.html`.
- Upload only files intended for the project. Exclude credentials and private environment files. The individual file picker rejects private `.env` files. Keep secrets in **Environment variables**.

Shelter analyzes the selected files, ZIP or folder before the upload starts. Only safe relative paths, project manifests, explicit `.env.example`/`.env.sample` files, and a bounded set of supported text source files are inspected; generated trees such as `node_modules`, `.next`, `dist`, and `build` are ignored. Real `.env` contents are never read and repository code is never executed by the analyzer. When a later upload appears to target a different app, root, runtime, or port, Shelter warns without silently changing the saved project settings.

If an upload contains only safe public assets such as images, media, or documents and no application entry point, Shelter publishes it as file storage. Original paths are preserved, directory browsing and dotfiles stay private, and unknown paths return `404` instead of an SPA fallback.

An upload project keeps its most recently accepted source archive. Use **Upload new version** to replace the entire source and trigger a new deployment. Include all files the new version needs. A failed transfer can be retried from the same selection.

### Build detection

With **Detect automatically**, Shelter recognizes common projects from their files:

| Project | Typical signal | Runtime |
| --- | --- | --- |
| Next.js | `next` dependency | Node server or supported static output |
| React | Vite or Create React App dependencies | Static SPA with history fallback |
| Astro | Astro dependency and output configuration | Static multi-page output or supported Node server |
| Node.js | `package.json` with start/build scripts | Node server |
| Vite | Vite dependency or config | Static output |
| Static site/export | HTML files or known output directory | Static web server |
| File storage | Supported public documents, images or media without an app entry point | Direct static files with directory listings disabled |
| Custom | `Dockerfile` | User-defined image |

GitHub repositories are analyzed as soon as a repository and branch are selected. In a monorepo, Shelter lists the detected applications and applies the chosen root and preset only to fields that have not already been edited manually. Analysis is advisory and is validated again from the checked-out source before each build.

For npm, pnpm, Yarn, and Bun workspaces, generated builds keep the repository root as their build context, install from the workspace lockfile, and run the selected application from its own directory. Literal, safe Vite `build.outDir` and Astro `outDir` values are respected. Astro server output is started automatically only when the configuration uses `@astrojs/node` in standalone mode; other adapters require a project Dockerfile.

The project root, build type, Dockerfile path, application port, and health-check path can be overridden in project settings. For static exports mounted below `/`, select the application base path explicitly so assets and SPA fallback routing remain correct.

### Environment variables

Production environment changes are rejected while any production deployment is queued or running, regardless of its position in the deployment history. Retry after that deployment finishes or is cancelled.

Variables are encrypted under `APP_SECRET` at rest. Saved values are not returned to the browser. The worker supplies them to automatic builds using a BuildKit secret and to running containers as environment variables.

During GitHub and upload setup, Shelter detects bounded static references such as `process.env.KEY`, `import.meta.env.KEY`, Deno/Bun environment access, explicit example files, and common Zod/`createEnv` declarations. The setup separates required values from suggestions, server-only secrets from public client variables, and build-time from runtime use. High-confidence required values are requested before the first deployment, every finding links back to its source path and line, and a suspected false positive can be explicitly skipped. Dynamic lookups remain advisory and may need to be added manually.

The project setup, production environment, and pull-request preview environment can also import pasted `.env` content. Parsing happens locally in the browser, supports comments, `export`, quoted values, and multiline quoted values, and never evaluates variable expansion or repository code. The import preview exposes key names only; matching form entries are replaced while unrelated variables remain unchanged. Nothing is persisted until the operator explicitly saves the surrounding form.

Builds run through Shelter's dedicated `docker-container` BuildKit builder rather than the unbounded default builder. The builder enforces configured memory, swap, CPU, PID, and maximum-parallelism limits and applies a cache-GC target; supported Buildx versions also receive the same per-build resource limits. Shelter checks free space throughout source preparation and the build, cancels cancellable work, and refuses completion below `BUILD_MIN_FREE_GB`.

File-storage runtimes never receive project environment variables because they do not execute application code.

`NEXT_PUBLIC_*` and similar variables are public by design and must not contain secrets. Trusted build code can still print or persist any value it receives; see [SECURITY.md](SECURITY.md#project-variables).

### Application resources

Project RAM and CPU controls display server capacity, current available memory,
and the limits configured for other projects. Their sliders follow the calculated
project budget instead of a fixed 6 GB endpoint; exact values remain editable.
These are planning budgets rather than reservations. Keep enough capacity for the
OS, Shelter, and builds, and deploy again to apply saved application limits.

### Domains

Project domains are selected from active zones in the connected Cloudflare account. Both apex domains such as `example.com` and subdomains such as `app.example.com` are supported.

Before creating a record, Shelter checks:

- hostname validity,
- the authoritative active zone,
- whether the panel reserves the hostname,
- whether another Shelter project already owns it,
- whether Cloudflare already contains a conflicting DNS record.

Each domain is routed through the same Cloudflare Tunnel to Traefik. A domain needs an active deployment before it can serve an application.

Under **Project → Domains → Choose primary domain**, choose the main website address, check the source domains and save. For example, a request to `www.example.com/success?ref=mail` can redirect to `https://example.com/success?ref=mail`. The project and dashboard links prefer the primary address. A primary domain with no sources changes the preferred link only.

Forwarding is optional and applies only to selected active hostnames in the same project. Other managed addresses are preselected for a new managed primary. Select customer domains explicitly. New domains stay independent. The change updates Traefik locally and requires no DNS change or project deployment. Use **Edit redirects** to switch destinations, remove individual redirects or select **No primary domain** to turn forwarding off. Change or clear the primary before deleting it. Unavailable destinations leave their forwarding addresses offline until the destination recovers or you change the configuration.

Redirects are temporary so browsers can follow later changes. Traefik uses 302 for GET and 307 for other methods. Review the destination carefully because query parameters and submitted data can travel to it. Source password checks remain active. The primary enforces its own access policy. Certificate challenges keep their existing route. Web analytics pauses on forwarding addresses and retains previous counts. Enable analytics on the primary to measure requests arriving there. Resuming on a former forwarding address is manual.

Existing MX and TXT records do not block a project domain, including an apex domain used for email. Shelter leaves these records untouched and creates only the proxied CNAME for the tunnel. Existing A, AAAA, CNAME, NS, and other DNS record types at the same hostname still block the availability check and are not overwritten.

The **Access & visibility** section configures each hostname independently:

- Optional site-password protection runs in Traefik before the application, so it works for static sites, Next.js, Astro, and custom containers without a redeploy.
- Visitors receive a branded, mobile-friendly password page and a host-only access cookie. The shared site password is separate from the Shelter administrator account.
- Changing the password, protection state, or session duration invalidates existing visitor access. The operator can also sign out all visitors explicitly.
- Search indexing can be disabled for public sites. Shelter then adds a strict `X-Robots-Tag` response header. Password-protected domains are always `noindex`.

## Project lifecycle

- **Edit settings:** source routing, build type, paths, port, health check, and auto-deploy.
- **Replace source** with files, a ZIP archive or a folder for upload-backed projects.
- **Redeploy:** fetch the latest configured Git branch or rebuild the current uploaded source.
- **Rollback:** reactivate a previously successful deployment.
- **Observe:** inspect active-container CPU and memory against project limits, network and block I/O, uptime, restarts, OOM and health state, bounded history, and near-live runtime output.
- **Delete project:** remove routes, project containers and images, stored source, previews, deployments, and owned DNS associations after confirmation.

Each deployment runs in a version-bound container on its project's own bridge network. The current runtime stays online while its candidate is built and probed by a disposable bounded helper on that same project network; the worker itself never joins the network. Shelter then changes the persisted active deployment and Traefik routing atomically, and removes the previous runtime only after the switch commits. Screenshot capture uses a separate bounded helper with the same isolation. A failed candidate or routing update keeps or restores the previous deployment. Deployment logs are streamed in the panel.

## Platform branding

Open **Settings → Branding** to configure one identity for the whole installation:

- platform name, tagline, browser/search description, sign-in message, and footer;
- separate light/dark logos, symbol or wordmark layout, and an app icon/favicon;
- light/dark accent, background, text, and card colors with minimum text contrast;
- optional HTTPS support, documentation, privacy, and legal links.

The profile applies to the panel, login, browser metadata, web app manifest, public
site-password pages, and newly generated GitHub App names. Existing GitHub App
registrations are not renamed. Without a custom image, a custom platform name
uses its initial. New installations use the same default symbol as shelter.host.
Already installed browser apps may retain cached icons or names.

Preview changes before saving. **Export saved profile** downloads a portable,
versioned JSON file with embedded images and no credentials or project settings.
**Import** validates that file and loads a draft; saving is a separate action.
Images are normalized locally from PNG/JPEG/WebP to PNG (up to 1024 px and 512 KiB
per image). The server accepts only bounded PNG assets and HTTPS links without
credentials. Custom HTML, CSS, scripts, remote fonts, and remote image loading are
not supported. Imports cannot alter authentication, routing, or provider settings.

Concurrent edits fail with a conflict instead of overwriting another saved
profile. **Restore defaults** restores the original identity after confirmation.
An untouched saved default follows the current theme without rewriting stored settings. Custom identities and palettes keep their configured appearance.

Branding lives in the existing SQLite data volume and is included in normal
backups. Technical identifiers, API paths, CLI/package names, Docker resources,
source licensing, and deployed application content remain unchanged.

## Configuration

Start from `.env.example`. The most commonly changed settings are:

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_EMAIL` | required | Initial administrator identity |
| `APP_SECRET` | required | Encryption key; never rotate without migration |
| `PANEL_PORT` | `7080` | Loopback host port for bootstrap access |
| `MAX_UPLOAD_MB` | `500` | Maximum compressed upload size |
| `DEPLOYMENT_MEMORY` | `1g` | Default application-container memory limit |
| `DEPLOYMENT_CPUS` | `1.0` | Default application-container CPU limit |
| `HEALTHCHECK_TIMEOUT_SECONDS` | `60` | Candidate health-check window |
| `BUILD_TIMEOUT_MINUTES` | `30` | Docker build timeout |
| `GIT_TIMEOUT_MINUTES` | `10` | Git clone timeout |
| `BUILD_CACHE_MAX_GB` | `8` | Dedicated BuildKit builder-cache target |
| `BUILD_MEMORY` | `2g` | Dedicated BuildKit memory default and operator ceiling for panel choices |
| `BUILD_MEMORY_SWAP` | `2g` | Dedicated BuildKit builder memory-plus-swap limit |
| `BUILD_CPUS` | `1.0` | Dedicated BuildKit builder CPU limit |
| `BUILD_PIDS_LIMIT` | `1024` | Dedicated BuildKit builder PID limit |
| `BUILD_MAX_PARALLELISM` | `2` | Maximum concurrent BuildKit solver work per builder |
| `BUILD_MIN_FREE_GB` | `5` | Minimum free data-filesystem space required before a build |
| `METRICS_INTERVAL_SECONDS` | `15` | Host/project metrics and runtime-log collection interval |
| `METRICS_RETENTION_HOURS` | `48` | Raw host/project metrics and runtime-log retention window |
| `SESSION_TTL_HOURS` | `24` | Administrator session lifetime |
| `LOG_LEVEL` | `info` | API and worker log level |
| `CLOUDFLARE_ACCOUNT_ID` | empty | Optional API-token fallback account |
| `CLOUDFLARE_API_TOKEN` | empty | Optional API-token fallback credential |
| `CLOUDFLARE_OAUTH_*` | empty | Private OAuth-client configuration |
| `DOCKER_SOCKET` | `/var/run/docker.sock` | Optional host socket path |
| `PROJECT_NETWORK_POOL` | empty | Optional reserved private `/16` for new project networks |

The control subnet and fixed service IPs are also configurable. If the default `10.253.253.0/24` overlaps a VPS, VPN, or cloud network, change `CONTROL_SUBNET` and all four `*_CONTROL_IP` values together.

**Settings → Builds** lets the administrator choose shared build RAM from 1 GB
through 6 GB, up to the operator's `BUILD_MEMORY` ceiling. The server default
preserves the configured value, including budgets outside those panel choices.
The current administrator password is required, and deployments and project
deletions must finish first. The worker applies the change before the next
build, preserves the BuildKit cache, and confirms the applied limit in the
panel. If resizing fails, the worker continues unrelated tasks and retries.
A pending budget must be validated before a build proceeds. App memory and
CPU limits are under **Project → Settings → Advanced settings**.

To allow 6 GB, set `BUILD_MEMORY=6g` and `BUILD_MEMORY_SWAP=6g` in the VPS `.env`
and recreate API and worker. Check available host RAM first. The swap variable
remains the operator's total RAM-plus-swap budget; the panel only changes RAM.
If the operator later reduces the ceiling below a saved choice, the worker
uses the new server default. Panel changes persist across restarts and upgrades.

Apply supported `.env` changes with:

```sh
docker compose up -d --force-recreate
```

Do not change `APP_SECRET` without a data migration. Existing Cloudflare tokens, GitHub App credentials, webhook secrets, and project variables otherwise become unreadable. Setting bootstrap password variables after the administrator exists does not change the password; use the panel.

## Backup and restore

Keep these control-plane items together for each backup

- `.env`, especially the unchanged `APP_SECRET`,
- the volume mounted at `/data`,
- the volume mounted at `/routing`,
- the volume mounted at `/tunnel`.

Together they contain control-plane credentials, source archives, project variables, previews, routes, and the connector token. Encrypt backups, restrict access, define retention, and test restores on an isolated host.

Managed services also use separate Docker volumes. Before the control-plane
backup, [create and verify a recovery point for each Supabase instance](docs/SUPABASE.md#backup-restore-and-archival).
Its encrypted archive is included in the data volume. A consistent copy of the
database files, Auth, functions and Storage objects requires this separate step.
Stop writes until the final backup and cutover if you cannot tolerate data loss.
Keep an independent copy of the recovery material. For [AI models](docs/MODELS.md#updates-and-recovery),
keep the pinned files available or plan for a new download and test.

### Consistent backup

Wait for deployments, service changes and maintenance to finish first.

```sh
docker pull alpine:3.22
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="$PWD/backups/$STAMP"
install -d -m 700 "$BACKUP_DIR"
install -m 600 .env "$BACKUP_DIR/.env"

API_CONTAINER="$(docker compose ps -q api)"
test -n "$API_CONTAINER"
DATA_VOLUME="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}' "$API_CONTAINER")"
ROUTING_VOLUME="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/routing"}}{{.Name}}{{end}}{{end}}' "$API_CONTAINER")"
TUNNEL_VOLUME="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/tunnel"}}{{.Name}}{{end}}{{end}}' "$API_CONTAINER")"

docker compose stop -t 60 worker api
trap 'docker compose start api worker >/dev/null 2>&1 || true' EXIT INT TERM
docker run --rm \
  -v "$DATA_VOLUME":/source/data:ro \
  -v "$ROUTING_VOLUME":/source/routing:ro \
  -v "$TUNNEL_VOLUME":/source/tunnel:ro \
  -v "$BACKUP_DIR":/backup \
  alpine:3.22 sh -ec '
    tar -czf /backup/shelter-data.tar.gz -C /source/data .
    tar -czf /backup/shelter-routing.tar.gz -C /source/routing .
    tar -czf /backup/shelter-tunnel.tar.gz -C /source/tunnel .
    chmod 600 /backup/shelter-*.tar.gz
  '
docker compose start api worker
trap - EXIT INT TERM
```

Verify every archive with `tar -tzf`. The API and worker pause briefly; project containers, Traefik, and the tunnel can keep running. Application images are not part of the volume backup and should be rebuilt through redeploy after a host restore.

### Restore

Use the same Shelter version or a compatible newer version. Save the current state first, restore the matching `.env` and all three archives into their mounted volumes, then start the stack:

```sh
docker compose pull traefik cloudflared
docker compose build api worker
docker compose up -d
curl --fail http://127.0.0.1:7080/api/healthz
```

On a new VPS, first verify the worker, routes and saved settings. Restore
each missing database from its matching recovery point. Check a known row and
a private file. Review model storage, start the required models and verify a
prediction. Redeploy projects to recreate application images and containers,
then test app connections before switching traffic.

## Update

The panel includes **Settings → Updates** with the installed version, a manual
check for the latest immutable stable release, and release notes. Direct panel
updates require a one-time opt-in on an installation using verified releases:

```sh
# As root on the VPS, after installing a release containing the updater:
gh auth login
cd /opt/shelter
./ops/enable-panel-updates.sh
```

This enables a root systemd timer that processes only fixed-repository release
requests. Starting an update requires your current password and confirmation
of a complete backup. Existing deployments and deletions must finish first.
The host verifies the signed bundle, waits for the worker to pause, and uses
the same immutable staging, snapshot, digest installation and final `doctor`
as the SSH deployer. The page reconnects and reloads after success. If it fails,
inspect `journalctl -u shelter-updater.service` and run `./install.sh doctor`
over SSH; use rollback only when doctor reports it ready. Disable future panel
updates with `systemctl disable --now shelter-updater.timer`. This does not
cancel an update already running. See [the release guide](docs/RELEASES.md#updates-from-the-panel).

For production, use the verified-release deployer from a trusted local Shelter
checkout. It authenticates the immutable GitHub Release and asset attestation
locally, transports only that bundle, verifies it again in a root-owned remote
staging directory, publishes the release directory atomically, installs the OCI
image by digest, and finishes with `doctor`:

```sh
cp .env.server.example .env.server
chmod 600 .env.server
# Fill in .env.server; use the root SSH account and prefer an SSH key.
./ops/deploy-release.sh --tag v0.2.1 --dry-run
./ops/deploy-release.sh --tag v0.2.1
```

The dry run still transfers the authenticated bundle into a unique protected
temporary directory so the VPS can repeat bundle verification and the release
installer's own dry run. Cleanup removes that stage; no release is published or
installed. The real run keeps immutable bundles under
`/opt/shelter/releases/vMAJOR.MINOR.PATCH`. Repeating the same tag is safe only
when its authenticated manifest is byte-for-byte identical; different content
under an existing tag fails closed. Use `--repo OWNER/REPOSITORY` for a reviewed
fork release and `--server-env FILE` for another protected target file.

The release path verifies GitHub's signed release and asset attestations,
bundle checksums, and the OCI digest. It never rebuilds the control plane on the
VPS. See [Shelter releases](docs/RELEASES.md) for prerequisites, the manual
download/install alternative, and independent verification commands.

For an intentionally reviewed source build, fetch the desired revision and let
the normal installer build it locally:

```sh
./install.sh doctor
git pull --ff-only
./install.sh
./install.sh doctor
```

If this installation currently follows a verified release, the source
installer fails closed instead of overwriting its digest-derived image tag.
Set `CONTROL_PLANE_IMAGE=shelter/control-plane:local` in `.env` only when you
deliberately want to leave the verified release channel.

An existing `.env` is validated and reused; the administrator, `APP_SECRET`, projects, and named volumes remain unchanged. Before building over the configured mutable control-plane tag, the installer retains the running API/worker image under a content-derived rollback tag and verifies its image ID. Before the new revision can write to SQLite, it then pauses API and worker, creates and `quick_check`s `shelter-before-update.sqlite`, and atomically records restricted rollback metadata in the configured data volume. The metadata binds the previous and new revision/image IDs, SQLite schema, snapshot, and saved prior Compose file. Project containers, Traefik, and the tunnel remain running during that pause.

`./install.sh doctor` reports the rollback bundle as **ready** only when the snapshot, retained image ID, metadata, and prior Compose digest all validate; the check is read-only. To restore the last ready control-plane generation:

```sh
./install.sh rollback
./install.sh doctor
```

Rollback validates every artifact before stopping a writer, validates them again after API and worker are stopped, saves the current database as `shelter-before-rollback.sqlite`, restores the pre-update snapshot through an atomic rename, selects the retained prior image, and requires the prior API, worker, and Traefik to become healthy. Any uncertainty after writers are stopped leaves both writers stopped. Never start an older binary manually against a database that may have been migrated by a newer revision.

The first update performed after introducing this mechanism can report **rollback incomplete**: older installations have no trustworthy saved Compose baseline, and the current source checkout may already contain the new Compose file. The installer still retains the old image and validated snapshot, but deliberately refuses to claim that combination is automatically restorable. A successful run records the current baseline in the data volume, so the following update can become rollback-ready. Verified releases use digest-specific image references for every new generation; local source builds retain the mutable development-image path.

The rollback snapshot is replaced by the next update and covers only SQLite and the control plane. It is not a substitute for the complete backup above. Do not delete the content-derived `shelter/control-plane:rollback-*` image needed by a bundle that `doctor` reports as ready.

For unattended updates:

```sh
git pull --ff-only
./install.sh --non-interactive
```

The installer updates the checked-out revision; it never runs `git pull` itself. Record the previous commit before updating. Use `--no-pull` only when the necessary pinned images already exist locally, because it also skips refreshing base images during the control-plane build.

### Portsmith migration

The first Shelter deployment detects an existing Portsmith installation, preserves its runtime `.env`, explicitly reuses its volumes and legacy runtime network during the additive migration, and pauses the legacy API and worker while the installer snapshots and migrates SQLite. The worker then verifies a dedicated network for each project and the current Shelter Traefik attachment before removing that runtime's legacy shared-network attachment. The retired control-plane containers are removed only after Shelter is healthy. Keep the existing `APP_SECRET` unchanged.

Legacy internal resource names such as `portsmith-data`, `portsmith-routing`, `portsmith-tunnel`, `portsmith-runtime`, and `portsmith-app-*` may remain until each resource is safely replaced. They are not a visible product name and must not be renamed blindly, because attaching a new empty volume can appear as complete data loss.

### Deploy from a development machine

Server access belongs in the separate, ignored `.env.server`, never in the runtime `.env`:

```sh
cp .env.server.example .env.server
chmod 600 .env.server
# Fill in .env.server; prefer SHELTER_SERVER_IDENTITY_FILE.
./ops/deploy.sh --dry-run
./ops/deploy.sh
```

The helper refuses group- or world-readable configuration, verifies the SSH host key with `accept-new`, serializes remote deploys, protects installer locks, immutable release directories, and in-repository backups from rsync deletion, and invokes the same `./install.sh --non-interactive` path on the VPS. Runtime `.env` and persistent data are preserved. Password fallback uses a temporary `SSH_ASKPASS` helper, but an SSH key remains the recommended permanent setup. Clone and worktree `.git` metadata is excluded entirely so a local worktree pointer can never be copied to the host.

`ops/deploy.sh` intentionally deploys reviewed source and builds on the VPS. For
production releases, use `ops/deploy-release.sh` instead. Both helpers share the
same strict `.env.server`, SSH key/password handling, and protected
`SSH_ASKPASS` connection setup; neither prints or transfers server credentials.

## Security

- Build only repositories and archives you fully trust.
- Treat administrator access as root access to the VPS.
- Put Cloudflare Access in front of the panel, verify the exact hostname, and save Shelter's hostname-bound administrator confirmation; Shelter does not verify the policy automatically.
- Allow inbound SSH only. Shelter needs no public ports 80, 443, or 7080.
- Prefer SSH keys, restrict root login, and update the host, Docker Engine, and images regularly.
- Never share `.env`, volume backups, Cloudflare credentials, or unredacted deployment logs.
- Runtime logs are administrator-only and bounded, but they remain application-controlled output. Exact environment values are redacted; derived or reformatted secrets may remain and must not be shared without review.

The worker's Docker socket is effectively host-root access. API, Traefik, `cloudflared`, and project containers do not receive it. This reduces attack surface but does not create safe hostile multi-tenancy. Read [SECURITY.md](SECURITY.md) for the full threat model and secret handling rules.

## Troubleshooting

### Installer stopped or failed

The installer is designed to be rerun. It serializes concurrent runs, creates `.env` atomically, removes bootstrap values through an atomic rewrite, and keeps `.shelter-install.log` after a failed compact interactive run. Non-interactive and `--verbose` output is streamed directly. Start with:

```sh
./install.sh doctor
tail -n 200 .shelter-install.log
./install.sh --verbose
```

Also inspect the affected services:

```sh
docker compose ps
docker compose logs --tail=200 api worker traefik cloudflared
```

- **Interrupted first bootstrap:** rerun `./install.sh`. When still required, the one-time Base64 transport value remains protected in `.env` until the API becomes healthy; the installer then removes it and restarts the API. Do not edit bootstrap markers by hand while recovering.
- **`.env` is missing but `shelter-data` exists:** restore the matching `.env`. Never generate a new `APP_SECRET` for existing encrypted data.
- **`.env` exists but its configured data volume is empty:** restore the expected volume. Use `--bootstrap-empty-volume` only after verifying that the empty volume is intentional; provide a new password through the prompt or `--password-stdin`.
- **An update left the control plane stopped:** project containers can continue through Traefik. Run `./install.sh doctor`. If it reports a ready bundle, use `./install.sh rollback`; otherwise preserve the data volume, retained image, failed revision, and installer output for recovery. Do not run `docker compose start api worker` after a possible migration, because that can pair an older binary with a newer schema.
- **A Portsmith migration failed after a Shelter API container was created:** the deploy helper deliberately leaves both generations of API and worker stopped. Rerun the Shelter installer to finish the forward migration, or restore the verified pre-update snapshot before starting legacy binaries. Never run both generations against the same volume.
- **Image pull is temporarily unavailable:** retry normally first. `--no-pull` is only appropriate when every required runtime and base image is already present and trusted locally.
- **A stale operation lock remains after a hard crash:** verify that no `install.sh` or `ops/deploy.sh` process is running. Remove only the `pid`, `owner`, and `kind` files that exist inside `.shelter-install.lock`, remove the empty directory, and retry.
- **A verified-release deploy was interrupted between SSH steps:** verify that no `ops/deploy-release.sh`, `ops/deploy.sh`, `install.sh`, or rollback process still targets the VPS. Inspect the shared `/opt/shelter/.shelter-install.lock` and its token-owned directory below `releases/.incoming`; remove only that matching stale stage plus the lock's `pid`, `owner`, and `kind` files. Never replace or delete an existing version directory to retry a tag.

Treat `.shelter-install.log` as operationally sensitive and redact it before sharing. On success the installer removes it automatically.

### Overall status and logs

```sh
docker compose ps
docker compose logs --tail=200 api worker traefik cloudflared
curl -sS http://127.0.0.1:7080/api/healthz
docker system df
```

### Panel is not reachable locally

- Confirm that `api` is healthy.
- Confirm that the SSH tunnel is running and forwards to the correct local port.
- Check `PANEL_PORT` in `.env`.
- Remember that the host port intentionally binds to `127.0.0.1` only.

### Worker is offline

```sh
docker compose logs --tail=200 worker
docker compose exec worker docker version
ls -l /var/run/docker.sock
```

If the host uses another socket path, set `DOCKER_SOCKET` and recreate the worker.

### Build or health check fails

- Inspect deployment logs in the project.
- Check Git URL, branch, and reachability from the VPS.
- For a custom Dockerfile, listen on `0.0.0.0:<project-port>`.
- Return 2xx or 3xx from the health-check path within the timeout.
- Check `docker system df` and `df -h`.
- Redact secrets before sharing any application logs.

### Tunnel or domain fails

```sh
docker compose logs --tail=200 cloudflared traefik
docker compose exec api cat /routing/dynamic.yml
```

Check the OAuth connection and scopes, exact callback URL, active zone under the connected account, DNS collision status, panel connection test, active project deployment, and outbound TCP/UDP 7844. An `active` DNS record alone does not mean an application container exists.

### ZIP is rejected

- Check compressed size against `MAX_UPLOAD_MB`.
- Remove absolute paths, `..`, symlinks, and device files.
- Avoid deeply nested or extremely compressed archives.
- For folder uploads, check browser memory and local free space.

## Development

Node.js 24 and npm 11 are required:

```sh
npm ci
npm run dev
npm run check
```

`npm run check` runs strict type checking, installer and release-bundle tests, all server and web tests, and both production builds. Pull requests also validate Compose and the production container image; CodeQL, Dependency Review, and Dependabot cover code and dependency changes. The standalone CLI has its own `npm run check` workflow. Local automated tests use temporary data and do not modify real Cloudflare, GitHub, or Docker resources.

A real end-to-end smoke test requires a disposable VPS, an active Cloudflare zone and free test hostnames, a private Cloudflare OAuth client or scoped API token, a test repository or ZIP, and explicit permission to modify those resources.

## Current MVP limitations

- one VPS only; no cluster, replication, or high availability,
- local SQLite database and no distributed queue,
- no hostile multi-tenancy or sandbox for untrusted Docker builds,
- one dedicated local BuildKit builder and cache per Shelter installation,
- GitHub App support for private repositories, but no other private Git providers, SSH keys, or deploy tokens,
- pull-request previews are GitHub-App only; there is no general branch-per-environment model,
- no general persistent volumes for application containers. Managed Supabase data and private model weights use separate service volumes,
- HTTP applications only; no TCP or UDP proxying,
- domains must be active zones in the connected Cloudflare account,
- no Cloudflare for SaaS custom hostnames for customer-owned accounts,
- deployment switches avoid planned downtime, but a VPS, Docker daemon, Traefik, or storage failure can still interrupt service because there is no multi-node high availability,
- one administrator and no user management,
- the panel manages Supabase backups. The control plane still needs its own backup procedure.

## Community

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request and [AGENTS.md](AGENTS.md) for automated changes. Use [SUPPORT.md](SUPPORT.md) for support guidance and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations. Report vulnerabilities privately according to [SECURITY.md](SECURITY.md).

Never include secrets, complete environment files, or unredacted production logs in issues or pull requests.

## License

Shelter is free and open-source software licensed under the [GNU Affero General Public License Version 3](LICENSE), version 3 only (`AGPL-3.0-only`). You may use, study, modify, and distribute Shelter. If you make a modified version available to others over a network, section 13 requires offering those users the complete corresponding source code.

Copyright © 2026 Shelter contributors.
