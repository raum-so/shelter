# Managed Supabase

Shelter manages a pinned self-hosted Supabase stack on the same VPS as your
applications. Open **Services → Add database**. This is a production-oriented
self-hosting integration, not an exposed `supabase start` development stack.

## Guided setup

[Preview the setup form](images/database-setup.png) with fictional data.

1. Choose **Add database** on a project. Pick a running database or create a separate instance. For a new instance, Shelter suggests a name, website and matching domain. With one available domain it selects that domain automatically.
2. Review the affected app, any conflicting variable names and sign-in destinations. Expand the details only to customize the mapping or review an explicit replacement. Email is optional.
3. **Prepare for the next publication** saves settings without starting a deployment. **Publish and test now** publishes the displayed source to the named app and checks connectivity. The same choice applies when you create a database. Approve any replacement separately.
4. Follow the connection from preparation to publication and verification. Return to **Apps** to authorize a staged update later. If an app is already live and only its test is missing, use **Test connection**. A new publication is unnecessary. Open Studio separately when you need database tools.

No manual API key copying is needed for a managed app connection. The app's code still needs to use the configured database variables; connecting an app does not rewrite its features or migrate an unrelated database.

## Requirements and boundaries

- Linux Docker Engine on amd64 or arm64, at least 8 GB RAM and 4 CPU cores.
  Leave capacity for Shelter, builds, and every other application. Installation
  also checks current Docker memory use and available disk space.
- A connected Cloudflare account and tunnel, and two unused hostnames in its zones.
- Plan at least 20 GB of free space for installation, plus the growing database,
  files, image cache, and backup working space. Backups and restores need extra
  space; a full disk can make Postgres unavailable.
- One instance is one Supabase project. Multiple instances have separate
  credentials, volumes, and networks and consume additional resources.
- This is still a single VPS. It provides neither high availability nor an
  off-site disaster-recovery service. The operator maintains the host, monitors
  capacity, and copies backups off the VPS.

The initial version pins `self-hosted/v0.8.3` to upstream commit
`bc27d2661edd09a5d0b8d76ce33da6d4071a756e` and fixes each of the ten images to an
OCI digest. The included services are Postgres 17, Auth, PostgREST, Realtime,
Storage, imgproxy, postgres-meta, Studio, Envoy, and the optional Edge Runtime. See the machine-readable
[manifest](../apps/server/assets/supabase/manifest.json). Upstream configuration
and its Apache license are included in the same directory. Shelter deliberately
uses its own lifecycle, mount, resource, and ingress policies.

The current interface does not offer Supabase version upgrades, an arbitrary
Compose editor, cloud branching, the Supabase
Management API, S3 storage backends, a connection pooler, or automated imports
from existing development volumes. Do not run upstream update/reset scripts
against these managed resources. Version upgrades require a separately reviewed
migration and restore procedure; replacing an image tag is not a database upgrade.

## Access model

Use two different hostnames, for example:

| Endpoint | Example | Protection |
| --- | --- | --- |
| Application API | `https://supabase.example.com` | Supabase keys, user JWTs, grants, and RLS |
| Studio | `https://studio.example.com` | Mandatory generated administrator password |
| Postgres | VPS loopback, assigned port | Database credentials and SSH tunnel |

Shelter redirects HTTP requests to HTTPS. The only HTTP target reachable by
Traefik is the Supabase gateway. Backend components are on a separate per-instance
network. No component receives the Docker socket. Only Postgres has a host port,
and that port is bound to `127.0.0.1`.

The gateway selects hosts itself, even if a client bypasses normal DNS. Unknown
hosts have no route. The application hostname has no Studio, postgres-meta, MCP,
or Realtime tenant-administration route. The public Realtime endpoints are the
WebSocket and broadcast endpoints. Every request on the Studio hostname requires
Basic authentication; possession of an application API key does not bypass it.
Studio responses are not cached and are marked noindex. Its external ingress is
rate-limited. Studio mutations additionally require a matching HTTPS Origin
header. Gateway request logging is disabled because URLs can contain keys,
OAuth codes, or signed storage tokens. A separate Cloudflare Access policy can
add an operator-managed identity layer to the Studio hostname; do not put a
browser-only Access policy on the public API hostname.

Open **Connection credentials**, enter your current Shelter password, and copy
credentials into a password manager. The response cannot be requested with a
personal API token. API status responses exclude credentials. Never put the
service-role key, database password, or SMTP password in a frontend build. RLS
must be enabled and tested on application tables. The public app key identifies
the application. Access to user data still depends on the signed-in user and
row policies. The service-role key bypasses RLS.

New instances also support a publishable key alongside their original public
JWT. Both map to the anonymous role until a user signs in. The gateway translates
the publishable key to the instance's signed anonymous token. Existing user JWTs
pass through. This keeps the existing HS256 session format. The gateway's paired
secret alias stays internal. Earlier installations and their backups keep their
original credentials. See [Supabase's key types](https://supabase.com/docs/guides/getting-started/api-keys)
and [self-hosted gateway configuration](https://supabase.com/docs/guides/self-hosting/self-hosted-auth-keys).

**Rotate Studio password** replaces the generated Studio password.
**Rotate API keys and revoke sessions** separately replaces the JWT signing
secret, the anon/service-role keys and both gateway aliases when configured.
It restarts the services with their existing
data, and invalidates existing application keys and user sessions, including refresh
tokens. User accounts and application data are retained. This operation
requires typing the instance name. Reconnect and redeploy applications afterwards;
Shelter never silently overwrites linked application variables. Older backups
contain their original credentials, so rotate again after restoring a backup if
those credentials were compromised.

Database-password rotation and provider-specific OAuth configuration are not
currently exposed as managed operations. Keep those secrets restricted; do not
manually edit the SQLite record or container environment to rotate them.

## Auth and application configuration

Supply the application's HTTPS URL and explicit additional redirect URLs when
creating the instance. Wildcard redirects are not accepted. SMTP is optional,
but without it public email signup is disabled. Email and phone autoconfirmation
and anonymous sign-in are disabled. Configure a real SMTP account under **Settings → Email** if the
application needs email authentication. New instances inherit the verified global
configuration when selected. Existing custom SMTP settings are retained. Opt into global SMTP
explicitly to update them. Use the test email action before applying a proposed
sender. The recipient is the signed-in administrator. Confirm receipt in the
inbox before relying on delivery. SMTP acceptance alone cannot verify delivery. Use **Edit email settings** on any instance to override
the global default with its own SMTP credentials or to disable email. Newly saved
SMTP servers require implicit TLS on port 465. See [Outgoing email](SMTP.md) for verification,
provider presets, and controlled updates.

Choose an existing app during setup to fill its website address and reserve a
connection. You can also connect apps later from **Services → Connected apps**
or the project overview. The app's **Environment** tab remains available for
configuration. One app has one managed Supabase connection. A single instance
can serve multiple apps.

Shelter prepares only the public API URL and a public client key once Supabase
is running and any deployment has finished. The selected application's analysis
can identify a matching URL and key pair, including the names in the
[Next.js quickstart](https://supabase.com/docs/guides/getting-started/quickstarts/nextjs).
Shelter considers existing production variable names and preserves a saved
connection's mapping. It never uses a sibling application's analysis.

For `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_PUBLISHABLE_DEFAULT_KEY` with an
optional framework prefix, Shelter supplies the publishable key when available.
Older instances use the public anon JWT. Apps that validate a specific key
format need to support the instance's actual key. The fallback names are
`SUPABASE_URL` and `SUPABASE_ANON_KEY`, prefixed by `NEXT_PUBLIC_` for Next.js,
`VITE_` for Vite, `REACT_APP_` for Create React App and `PUBLIC_` for Astro.
`NUXT_PUBLIC_` pairs can also be detected. Choose custom names before connecting.
Your application code must use the variables. Shelter leaves code and external
databases untouched.

A delivery records the intended app, connection, current configuration, previous
deployment and accepted action. The worker rechecks relevant permissions and
configuration at each transition. A pending delivery can be cancelled before
publication starts. Once a deployment exists, inspect that deployment instead.
An unsuccessful candidate retains the prepared connection. If automatic recovery
fails, check the website and review versions before assuming the previous one is online.
Review the error and retry from the same instance. A successful deployment followed
by a failed connectivity test needs diagnosis. It does not roll back an already
published app.

The test checks that Supabase Auth is reachable with the configured public key
from the current app network. It cannot establish that the app reads the variables
or that its row-level policies permit the intended queries. When the source
analysis cannot confirm a variable, check the framework-specific names and the
app's initialization code. After updating, sign in with a disposable user and
exercise a representative query through the app. In a separate test environment,
compare access as a guest and two distinct accounts. Check allowed and denied
rows and private file downloads. Test sign-in and password reset with the exact
callback paths before retiring a domain. Rotation or restore can require
updating the connection and redeploying. If only a managed app key has
changed, choose **Update app** on the project to open the review directly.
Use **Update app and test** to confirm. Manually edited mappings and values
still require a separate conflict review. A static app can have a public key
embedded in the compiled assets. Rolling back to a build from before a key
rotation can break data access until the app is rebuilt. Production credentials
are never copied to previews by this workflow.

Existing values require explicit replacement, and edits made while provisioning
are not overwritten. On disconnect, only unchanged managed variables are removed;
manually edited values are kept. Disconnecting does not revoke public keys or delete
Supabase data. A new app's exact HTTPS website is added to Auth's allowed destinations
when needed, with a brief Auth restart; no wildcard is added. Explicit callback URLs
still belong in the additional sign-in destinations. When sharing an instance,
each app must supply its own allowed redirect URL to the Auth client; the default
site URL remains the one chosen during setup. Disconnecting preserves those
Auth destinations. Review them before retiring or transferring a domain.
After a primary domain change, review the proposed destination on the app
connection. Shelter adds only the current primary URL and keeps other redirects.
Test sign-in and password recovery separately. A callback with its own path
needs an explicit allowed URL.

Connections never copy the service-role key or database password, and they do not
join application containers to the database's Docker network.

## Review a migration

Use a disposable, unlinked destination with capacity for a second copy and a
tested recovery path. In the instance settings, copy the read-only inventory
query. Review it and run it using your trusted source database tools. Paste the
inventory JSON into Shelter, then add the source Edge Function count and exact
HTTPS redirects. No source connection string, secrets, rows or backup files
are needed for this comparison.

Before transfer, the worker checks the destination for existing data, a newer
source PostgreSQL major version and unavailable extensions. Review schema,
extension, user, bucket, object, function and redirect differences. The worker
runs only a fixed, time-bounded read-only query on the destination. The report
is advisory. Counts cannot verify object contents, grants, schema compatibility
or individual policies.

Plan the transfer separately using the [Supabase restoration guide](https://supabase.com/docs/guides/self-hosting/restore-from-platform).
Keep the source recoverable. After transfer, repeat the comparison, review Auth
settings and function secrets, and test password recovery, access policies and
representative downloads. Only then approve the new production connection.
Inventory review never imports data or switches a live app.

## Database and Supabase CLI

The database port is assigned by Docker and displayed in the credentials view.
It may change when containers are recreated during restore or API-key rotation. From your computer:

```sh
ssh -N -L 65432:127.0.0.1:ASSIGNED_PORT USER@YOUR_VPS
```

Use host `127.0.0.1`, port `65432`, database `postgres`, and user `postgres` in
your database tool. Supply the password through its protected credential prompt
or password file, not a command argument. The SSH tunnel encrypts the external
transport. The connection terminates directly at Postgres, so migrations and
session-dependent database tools are not subject to transaction-pooler limits.

Supabase CLI commands that support `--db-url` can use this endpoint. For example,
use the password-free URL `postgresql://postgres@127.0.0.1:65432/postgres?sslmode=disable` with
`supabase db push`, supplying the password through the CLI's protected prompt or
supported secret configuration. Check the installed CLI version before running
schema changes. `sslmode=disable` applies only to the loopback connection carried
inside the SSH tunnel; do not use it for an unencrypted external database connection.
A connection test is not permission to reset a database.

Cloud-oriented commands such as project linking/creation and Supabase Cloud function
deployment are not supported by this instance. Deploy self-hosted functions through Shelter. Never expose the development
stack created by `supabase start` as a substitute.

## Backup, restore, and archival

**Create backup** removes public routing, stops the entire instance, and takes a
cold physical snapshot of the database, Postgres configuration volume, Storage,
Studio snippets, Edge Functions, and gateway configuration. It encrypts the archive with
AES-256-GCM using a key derived from Shelter's `APP_SECRET`; the authenticated
identity binds it to the instance, template version, and backup ID. Plaintext
working archives are removed when the operation ends. Previously running
instances are restarted; previously stopped instances remain stopped.

Encrypted archives are stored under
`DATA_DIR/supabase-backups/<instance-id>/<backup-id>.enc`. Retain the corresponding
Shelter database and `APP_SECRET` with your recovery material. A copy of the
archive alone is not sufficient to recover the instance's encrypted credentials.
Copy the encrypted archive and recovery material to independent storage; snapshots
on the same VPS do not protect against host or disk loss. Daily scheduling and optional S3 replication are available on the instance’s Backups page. Retention and recovery-material copies remain operator responsibilities; Shelter never automatically deletes recovery points.

Restore accepts only a completed backup of the same instance and exact template
version and requires typing the instance name. If evidence for this exact archive
is missing, Shelter first runs an isolated recovery test. A failed trial blocks
the live switch. Shelter verifies the ciphertext
checksum and authenticates/decrypts the complete archive before changing
containers. It restores into a fresh volume generation, starts and checks that
generation, and then switches the recorded generation. Previous volumes are
retained. A failed restore attempts to restart the previous generation without
modifying its volumes. Re-check the displayed database port after restoration.

### Missing storage after a move

Before restarting an established instance or taking a cold backup, Shelter checks for the original database, configuration, file, snippet and applicable function volumes. It verifies their ownership and purpose. If any are missing or belong to someone else, Shelter refuses to initialize an empty database. A failed backup preflight leaves a running service in place. A later snapshot also checks the stopped volumes.

1. Check that the worker is connected to the expected Docker daemon and that the original data disk is mounted. Preserve the previous host and its volumes. Never create blank replacements or relabel unfamiliar volumes.
2. If the original data is available again, retry the start. Otherwise open **Backups**. Only a completed backup matching the instance and template version can be restored. A timestamp for a successful external upload does not prove that the local file survived the move.
3. For an external copy, recover the encrypted file to its original path as well as Shelter’s matching database and recovery secret. Secure access to the recovered files. Keep the replacement server isolated from production routing and mail.
4. Use **Test restore** to check a disposable copy. Review the data loss interval, affected apps and downtime. Restore the chosen recovery point only after confirming the instance name. Verify the app connection again, including its own sign-in flow, policies, representative database rows and private objects, before switching traffic.

Archiving requires the instance name, stops the instance, removes its owned DNS
records, and retains all data and backups. Archived hostnames stay reserved; **Reactivate instance** starts the retained
instance and provisions its owned DNS again.
There is intentionally no automatic volume pruning or destructive purge button.
An administrator must account for retained generations when planning disk space.

## Operations and verification

Jobs are persisted in SQLite and serialized per instance. The worker resumes
interrupted operations, checks container health, and only publishes a running
instance after successful setup. On failure, the UI shows a bounded error and
retains data. Inspect capacity, provider configuration, and owned container health
before retrying. Docker access is root-equivalent; container inspect output and
backend logs can contain private information and must not be pasted into public
issues.

The regular test suite covers authorization, CSRF, secret disclosure, validation,
job conflicts, and backup authentication. Run the separate real-container gate
on a disposable Docker host with adequate capacity:

```sh
npm run test:supabase
```

It creates its own random, labelled resources, uses no Cloudflare credentials,
and checks mandatory Studio authentication, API/admin separation including path
normalization, key enforcement, WebSocket upgrade, API-key revocation and
a cold backup and restore. It also runs the official JavaScript client with
both publishable and legacy app keys. Browser preflight checks cover REST,
Auth, Storage and Functions. Each client reads rows as a guest and
a signed-in user, invokes an Edge Function and checks access to private
Storage before and after authentication. The test removes only its own
resources afterwards. Run it on each
supported architecture before releasing the template. Separately verify your
real HTTPS hostnames, DNS ownership, SMTP delivery, OAuth callbacks when used,
and off-site restore procedure before putting an installation into service.
Local tests do not attest that a particular VPS or Cloudflare account is ready.

### Docker network capacity

Each instance uses two isolated Docker networks. Docker's default address pools
can run out before the server runs out of memory or disk space. In that case the
panel reports that no network range is available and retains the instance data.

An operator can reserve an unused private `/16` by setting, for example,
`SUPABASE_NETWORK_POOL=10.252.0.0/16` in the installation's `.env` and applying the
configuration through the normal installer. Check the entire range against host,
LAN, VPN and Docker routes first; Shelter cannot discover routes outside Docker.
Only `10.x.0.0/16` ranges are accepted. The worker creates distinct `/24` subnets
within that range and skips subnets already claimed by Docker. Existing networks
are reused and never renumbered. Ordinary app networks use the separate
`PROJECT_NETWORK_POOL` setting, for example `10.251.0.0/16`; reserve distinct
ranges for the two settings. A Docker daemon restart is not required.

PostgREST's pinned image has no shell. The worker checks REST readiness with
`postgrest --ready` directly, including ongoing reconciliation; Docker therefore
shows this container without a native health status. The other services retain
their native Docker healthchecks. An older shell-based REST healthcheck is repaired
by recreating only that stateless container, preserving the database and volumes.

### Open Studio from Shelter

**Open Studio** signs you in using your current Shelter browser session. A
host-only browser nonce binds the handoff to the browser that initiated it. The
handoff ticket is single-use, expires after 60 seconds, and travels in a URL
fragment so it is not sent in HTTP requests or referrers. Its hash is stored in
SQLite. The resulting Studio cookie is Secure, HttpOnly, SameSite=Strict and
host-only; it expires after at most eight hours or when the parent Shelter
session expires. Logout, credential rotation, a restored database generation,
or a stopped instance invalidates access. No Studio password is sent to browser
JavaScript or embedded in a URL.

Traefik checks each Studio request with the internal Shelter authorization
endpoint and adds the instance's Basic authorization only on the private hop to
the gateway. The gateway continues to enforce its password and same-origin
mutation checks. The authorization endpoint accepts only the internal API host
from the configured Traefik address. Explicit Studio password login remains
available as a fallback and is independent of the Shelter browser session.

## Edge Functions

New instances include the pinned Supabase Edge Runtime. For an existing instance,
open its **Edge Functions** tab in Shelter and deploy its first function.
This briefly updates Studio and the API gateway while preserving the database,
files and credentials. Studio reads the shared function directory; the runtime
and its main router have separate read-only mounts.

Deploy a single-file TypeScript function from Shelter using a lowercase name,
for example `hello`, and its `index.ts` source. Deploying the same name replaces
that entrypoint atomically. The current editor accepts one file up to 256 KiB;
multi-file uploads, custom per-function secrets and Supabase Cloud CLI deployment
are not offered. Imports can use the runtime's normal module resolution.

Invoke it at `https://API_HOST/functions/v1/hello` with a valid Supabase JWT in
the `Authorization: Bearer …` header. User tokens and the legacy anon/service
keys are supported. On new instances the gateway also handles clients that send
only the registered publishable `apikey` before sign-in. It supplies the signed
anonymous token to the router. A user bearer remains authoritative. Missing
credentials are rejected apart from CORS preflight. The function router checks
JWT signatures and expiry. Validate claims and inputs in every function. Public
keys do not establish the identity of a signed-in user.

Function code runs with this instance's Supabase service credentials, can access
its database, and must be treated as trusted administrator code. It has no Docker
socket and no public host port. The runtime is limited to 512 MiB, each user
worker to 150 MiB and 30 seconds. HTTP functions are supported; WebSocket
upgrades are not. Code and router files are included in encrypted instance
backups. Existing backups without functions still restore normally.

The Shelter function workspace uses a locally bundled Monaco editor with
TypeScript diagnostics, Deno API hints, formatting, `.ts` import/download and
fullscreen mode. Use Ctrl/Cmd+Enter to deploy. Syntax is checked before the
request is queued; remote-module types are not fetched in the administrator's
browser, and editor diagnostics do not replace runtime testing. Source and
workers load from Shelter itself, without a CDN. Drafts remain in memory across
workspace tabs; leaving with unsaved edits prompts for confirmation. Importing
or resetting over an edited draft also requires confirmation. Download a draft
before closing the browser if it needs to be retained.


## Instance workspace and safe function delivery

Services is a compact overview. Open an instance for its Overview, Apps, Edge
Functions, Backups, Settings and Activity pages. Studio remains the full database,
Auth and Storage interface; Shelter owns provisioning and delivery.

The function list is synchronized from bounded, regular `index.ts` files on the
worker. Symlinks and oversized catalogs are rejected. Existing source and each
version are encrypted in Shelter's database, never included in instance listings
or broad job logs. Source/history endpoints require a browser session; mutations
also require CSRF. Personal API tokens cannot retrieve code or execute tests.

Updates carry the hash of the version the editor loaded. Changes from another
browser or from disk result in a conflict instead of an overwrite. The worker
loads a candidate in the pinned runtime before switching the entrypoint. This
executes top-level module code; administrators must treat their source as trusted.
Activation recycles the function worker pool. If activation fails, Shelter tries
to restore the previous entrypoint and reports whether recovery succeeded.
Versions can be loaded as a draft, compared with the active source, and deployed
again. Removed endpoints retain their encrypted history and can be recovered.

The test console invokes the active function using either the public anon key or
no token, never an implicit service-role key. Requests may change application
data. Responses are bounded to 64 KiB and request-window runtime logs to 16 KiB;
known instance credentials are redacted. Logs can include concurrent requests.
They are available only through the authenticated operation result, not general
instance listings. Interrupted test requests are marked failed and never replayed
automatically. Other operations are serialized and recover their persisted phase.

App connection status distinguishes applied settings, a subsequent deployment,
and a successful connectivity test from the owned app container's network
namespace. A successful test proves network reachability and key acceptance at
the Auth health endpoint; it does not prove application code uses Supabase or
that every RLS policy is correct. A new deployment, changed credentials or changed
configuration invalidates the previous connectivity result.

## Scheduled backups and external storage

Daily schedules use an explicit one-hour UTC start window and remain disabled
until confirmed. A busy instance can defer the start within that hour. A missed
window skips to the next day. The worker checks the window before probing the
database and again before pausing it. If the worker was offline or the queue
did not reach the backup in time, **Backups** shows the missed start and the next
scheduled window. A newer completed local backup clears the notice. The
schedule revision stays valid. A backup already in progress can finish later.
The interruption estimate uses the longest of the last five measured pauses
that produced a local archive. Upload time is excluded. Treat it as guidance.
A restore test can follow a local backup when weekly testing is enabled and no
successful test in the last seven days matches an available archive of the
current version. It yields to another operation already accepted for that instance.
It needs capacity for an additional Supabase stack.
The test authenticates the archive, restores into isolated temporary volumes,
starts the services on internal-only Docker networks without public routing or
external egress, signs in a synthetic account, round-trips a new Storage object
and checks database rows. If present, it also reads a sample of an existing
nonempty object. It records coverage separately from backup and upload status,
then removes the disposable resources. Cleanup records survive worker restarts.
The live instance and its data generation are not switched. This is a local
recovery test. Practice restoring the entire installation on a second machine
before relying on it for disaster recovery. The UI distinguishes an available archive from a successful
restore test and a verified external copy.

A blocked test leaves earlier verification evidence intact. Shelter budgets
5.5 GiB per active Supabase stack plus 2 GiB for the host, with at least four
logical CPUs and sufficient available memory and disk. Running a test alongside
one live stack requires 13 GiB of total RAM. If the stack does not fit, add
capacity or plan a separate maintenance window. Shelter never stops other
databases to make room. A stopped database remains stopped after the test.

The panel checks the schedule and storage revision before saving. A second
editor must reload changed settings before applying edits. API integrations
should send the `policyRevision` from the last read on PUT. A 409 response
leaves the saved settings unchanged. The scheduled job advancing its next run
does not invalidate the edit.

S3-compatible storage is optional. The local encrypted archive is retained.
Use a public HTTPS endpoint, region, bucket and scoped access key. The panel
can show the access key ID. The secret is encrypted and never returned. Private, loopback and link-local network
destinations are rejected during connection lookup. The storage test writes,
checks and removes a uniquely named disposable object. Required permissions are
PutObject, GetObject/HeadObject and DeleteObject for the test, plus multipart upload
and abort permissions for large backups. The bucket must support SHA-256 object
checksums and checksum-enabled HEAD requests. Files over 32 MiB use bounded,
sequential multipart uploads. The worker verifies the stored checksum and size
before marking a copy verified. Failed uploads leave the local archive available
and can be retried from the backup row. External keys use
`shelter/<instance-id>/<backup-id>.enc`.

Choose **Test storage** to check connectivity, then **Copy externally** next
to a recovery point. Review its time, host and bucket. Copying an existing
archive does not pause the live service. New cold backups with a saved S3
destination also create an external copy. Shelter restores the local route
before waiting for that transfer. An agent needs separate copy permission
for both operations. An operator can change schedules without invalidating
copies. A destination or credential change requires a fresh decision and a
new copy to verify the current destination. Earlier copies remain under
your storage provider's retention rules. Make sure a lifecycle policy cleans
up abandoned multipart uploads after an interrupted transfer.

The worker checks the size and digest of the local file as it reads. An
unexpected change prevents completion and triggers a multipart abort where
applicable. A timestamp records an observed remote checksum and size at that
time. It cannot establish ongoing retention or that the object is still
accessible. Use the provider's recovery procedure to retrieve the object.
Shelter does not import it automatically from S3.

Keep the corresponding Shelter database and APP_SECRET in independent recovery
storage as well. Disaster recovery requires the matching control-plane
metadata, key and encrypted archive. Preserve the instance ID and backup ID.
On a replacement installation, recover the matching archive under
`supabase-backups/<instance-id>/<backup-id>.enc` in the restored data volume.
Shelter refuses a normal start when the previous generation's volumes are
missing. Follow **Review backups** and verify a compatible recovery point
before authorizing replacement. Recheck sign-in, Storage and the application's
connection after recovery. Verify restoration regularly and account for retained generations
and recovery points when planning disk capacity.

## Readiness and operational status

The setup page suggests connection addresses from the selected app and domain.
Advanced address overrides remain available. The review lets the operator stage
the connection or authorize the app update and test together. A successful
reachability check verifies access from the current runtime network. Check
application queries and row policies independently.

Before creation, Shelter checks recent worker-reported memory, storage, Docker,
worker status and available subnets in the configured Supabase pool. Unknown or
stale measurements are labelled as such. The worker repeats its authoritative
capacity checks when provisioning. A setup preview cannot reserve future free
memory, hostnames or subnets. The worker reuses an exact cached image digest
when available. It waits for the required services to become healthy within a
bounded startup period. For a failed start, check the worker and original job
before retrying on the same instance.

For an already running database, a single missed observation leaves routes
intact. Two consecutive inconclusive observations suspend both routes. The
worker keeps the memory reservation and schedules an automatic check, starting
after 15 seconds and doubling the delay up to two minutes. These are minimum
delays. The check survives worker restarts and never starts containers, connects
networks or creates volumes. Reopening requires the original generation, healthy
owned services, verified data volumes, gateway and router on the owned network
and both recorded domain mappings. An explicit stop takes precedence. Confirmed
faults and failed starts require operator attention. Test app reachability again
after recovery.

The overview separates instance health, app connection, outgoing email and data
protection. A running instance is not presented as fully backed up. Backup time,
external-copy verification and restore-test time are shown separately. Scheduled
backups and weekly restore tests remain opt-in because a backup pauses the
instance and a restore test requires extra server resources. Allow time for
the services to become healthy again. In one small ARM64 test, the measured
maintenance interval was 150 seconds. The actual pause depends on the data
volume, disk performance and host load. These are cold full
snapshots; they do not provide continuous PITR or high availability. A single VPS
remains a shared failure domain. For strict uptime or recovery objectives, deploy
an independently operated database/backup architecture rather than treating the
panel's readiness indicators as such a guarantee.
