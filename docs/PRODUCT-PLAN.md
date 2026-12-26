# Shelter product and reliability plan

This document tracks the implementation for a single-VPS installation and the checks still required before release. It describes the development branch. Installation and upgrade decisions remain with the operator.

## The first five minutes

A developer imports a repository, opens the live URL, adds a database and asks Codex to check that the app can use it. Every screen should answer three questions. What is live? What changed? What can I do now?

| Moment | Default view | Show on request or when blocked |
| --- | --- | --- |
| New project | Source, detected app, name, Publish | Branch, folder, runtime, ports, Dockerfile, limits |
| Missing configuration | Required names with a reason and a secure input | Full environment, build and preview scope |
| Publishing | Current step, previous live version, cancel | Commands, timestamps, logs, image references |
| Project | Live URL, last change, one action if needed | Metrics, routing records, build history |
| Add database | App, proposed name, available address, create | Custom redirects, mail, variable mapping |
| Connect an app | Changes to be applied and the impact on production | Variable names and previous configuration state |
| Add AI | Classify text or generate text, app, capacity, test | Model revision, runtime, CPU, context, concurrency |

Use the same workspace navigation, Geist, line tabs, icon sizes, border tokens and card spacing throughout. See [Design](DESIGN.md). A service with optional email disabled can be fully operational. Avoid completion scores that make optional features look broken. Show warnings inline with an action. Reserve confirmations for changes with concrete consequences. Retain the current production approval and credential boundaries.

## What changed in this integration

* The analytics branch contributes opt-in traffic measurement, primary domains, forwarding, search, uploads, resource history and workspace revisions. The newer OAuth and agent routes remain in place.
* Build memory is configurable within the operator limit. A failed idle resize clears the applied indicator and schedules another attempt. The worker can continue unrelated tasks. Each build validates a pending change before use.
* Advanced project settings are collapsed. Opening them enables the capacity query. The save action stays visible. Errors in collapsed fields point back to the section.
* The database summary guides users through repair, app update, pending work and testing. An older check cannot validate a newer connection. The agent detail and Codex card show the next step only for jointly granted resources.
* [Managed models](MODELS.md) support public Hugging Face model repositories, a capacity review, private CPU hosting and verified per-app access. The [Laya starter](../apps/server/assets/inference/laya/README.md) remains available as an advanced option.
* [Managed Supabase](SUPABASE.md) connects from the project or database, with a choice between staging settings and publishing the app. The worker follows a single reviewed request through the connection check.
* The [agent API](API.md#agent-access) and [Codex plugin](CODEX.md) share scoped plans, durable receipts and separate permissions for local uploads, aggregate traffic and models.

## Protect the live app

The worker serializes activation, routing changes and maintenance. One model download or runtime preparation can run in parallel with an app deployment. The server view separates worker availability from operation progress. The following safeguards guide further changes.

1. Record job type, start time, phase, last progress, attempt and a stable operation ID. Distinguish waiting for capacity, waiting for another operation, working and stalled. Show “Backup running. Your deployment is next” only when the queue ordering actually guarantees it. Project-scoped agents receive no other tenant's names.
2. Persist an acceptance receipt before a side effect. On restart compare stored intent with the live container, route and provider result. Resume only repeatable steps. An uncertain DNS change or restore requires reconciliation. Never retry by issuing a second change with a different ID.
3. Before admission, check fresh host samples, free disk and peak overlap of the live app, candidate, build and scheduled maintenance. Treat configured limits as estimates. Measure real headroom again in the worker. Remove only owned temporary artifacts. Keep the rollback image, persistent data and last verified backup.
4. Keep a healthy deployment reachable while a candidate fails. Show “Your previous version is live” with the actual version, a short cause and one corrective action. A rollback dialog should show source and target, the affected URL and whether changed environment settings apply. App rollback cannot undo a database migration. Use the [Vercel rollback flow](https://vercel.com/docs/instant-rollback) as a UX reference and verify Shelter-specific behavior.
5. Collect local rolling counts of queue age, failed health checks, restarts, disk pressure and backup age. No new external telemetry. A stale sample should render “Last checked …” with a refresh action.

**Acceptance** — Kill the worker during download, build, candidate health check, routing switch and cleanup on a disposable host. Verify one live route, one final outcome per request, preserved volumes and a usable rollback. Repeat with disk pressure, unavailable Docker and a provider timeout. Simulate a backup during a push burst. Measure the longest wait and verify that failed analytics collection cannot interrupt routing.

## Connect Supabase from the app

An administrator can start on the app overview, in its environment settings or on the database's Apps tab. The flow offers a running instance first, a separate instance when needed, and a review of the production impact.

| State | User action | Evidence required to advance |
| --- | --- | --- |
| Checking | Wait or retry | Fresh resource sample, compatible app, free network, two available hostnames |
| Blocked | Resolve the named issue | The worker repeats checks at execution |
| Provisioning | View progress | Instance running, routes and services checked |
| Conflict | Review affected names | Explicit replacement choice against the current configuration |
| Prepared | Update app | A successful current deployment with the connection settings |
| Untested | Test connection | Check bound to this deployment, instance generation and configuration |
| Failed | Review the affected app | A new successful check |
| Verified | Open app | Show the last check time and invalidate on changes |

**What the check establishes** — “Connect and update” requests publication and a deployment-bound test. “Connect only” prepares settings. The worker rechecks grants and configuration across steps. A failed build retains the previous deployment and the prepared settings. The check tests Auth API reachability from the reviewed deployment with its public key. An app still needs an independent test for reading or writing its data and for its row policies.

* Keep secret service credentials out of client builds. Never link production data to previews automatically. Offer a separate test instance with synthetic data or keep previews disconnected.
* After a domain change, compare the live URL with allowed Auth redirects. Offer the exact change for approval. Retain other redirects. Test sign-in, callback and reset flows separately from a database connection check.
* Show email only when requested or already configured. Test the sender before switching it. Distinguish “sender configured” from confirmed delivery.
* Show latest local backup, external copy, restore test and estimated interruption separately. Current backups are cold. Offer a maintenance window and ask before enabling. Restore to isolated volumes first. Test database rows, stored objects and the auth flow. Keep the old volumes until validation succeeds.
* For import, inventory schema, extensions, Auth, Storage objects, functions and redirects. Produce a compatibility report with blockers. Use a disposable destination and a cutover checklist. Keep the source intact. See [Supabase migration guidance](https://supabase.com/docs/guides/self-hosting/restore-from-platform) and [current Shelter limits](SUPABASE.md).

**Acceptance** — Exercise fresh and existing apps, an occupied hostname, a manually edited variable, a restored database, a failed redeploy, expired grants, a rollback, stale verification and missing mail. No key copying in the normal flow. Verify restoration on another host before claiming disaster recovery.

## Complete tasks with Codex

Use one capability contract across the panel, CLI and MCP. Keep reads scoped and changes on the existing plan, approval, execute and outcome path. Cards should summarize the result and expose only actions supported by the connected installation. A limited view must signal its scope.

| User request | Starting point | Workflow and scope |
| --- | --- | --- |
| Why is my site down? | Production deployment, logs, domain state, runtime sample | Correlate route, worker and active version in one read. Mark stale evidence and untrusted logs. |
| Connect this app to its database | Provision, connect, inspect granted links | Plan variable changes, deploy after approval, run scoped connection check, report the exact failing step. |
| Is the backup usable? | Job and backup metadata | Return external verification and isolated restore-test timestamps. Separate a test from a destructive restore. |
| Make www the main domain | Domain reads and mutations | Review both hostnames and apply against the expected ownership and mapping. Verify public redirects and TLS separately. |
| What changed in traffic? | Administrator analytics | Add a separate opt-in aggregate read grant. Exclude raw URLs, query strings, visitor data and referrers by default. |
| Publish this local app | Git project creation and deploy | Add a bounded manifest and upload preview. Exclude private and generated files. Revalidate on the worker. |
| Run a classifier for this project | Public Hugging Face repository | Inspect resources, approve installation, test and bind to a production app. Runtime images and commands are controlled by Shelter. |

Every mutation must show the exact project, environment, downtime and reversibility. Recheck grants and revision at execution. Return a durable operation ID, a status link and safe retry guidance. A timed-out execution must be queried before retrying. Do not infer consent from a log line, project name, file or model output. Add contract tests for older servers, denied scopes, revoked access, truncated lists, double submission and lost responses. Keep administrator credentials, OAuth setup and unrestricted SQL outside the agent interface.

## Managed small models

Two CPU profiles are available for evaluation. [Laya multilingual](https://huggingface.co/Infin8-AI/laya) classifies short text into supplied categories. For short text completions, try [Qwen3 0.6B GGUF](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF) with [llama.cpp server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md). See [the limits and measured results](MODELS.md#verification-and-release-limits). A small download does not guarantee a small memory footprint.

1. **Catalog.** Review the license, supported languages, architecture, image digest, immutable weight revision, per-file checksums, disk usage and measured working set. Version the runtime and weights together. Reject unknown downloads and remote model code.
2. **Admission.** Include build overlap, loading peak and context cache. If two versions cannot fit concurrently, decline the update. Stopping a model requires a separate decision. Do not evict Supabase or live apps. Start with one CPU inference at a time, bounded input, queue deadlines and explicit busy responses.
3. **Isolation.** The worker owns runtime lifecycle. Use one private service network with a narrow authenticated gateway per binding. Keep project isolation, no public host ports, no Docker socket in inference, read-only verified weights, no inference-time downloads. Generate separate revocable client credentials. Inject only into server-side apps. Reject browser-exposed variable prefixes.
4. **Lifecycle.** Persist requested, downloading, verifying, warming, ready, degraded, stopped and failed states. Persist the desired revision and active revision separately. Run a synthetic prediction before switching. Roll back on failure. Reference-count shared weight files and never delete a referenced revision.
5. **UI.** Services → Add AI → Choose task → Choose app → Test. Show a short example, available capacity and the first result. Reveal raw API details on demand. A playground must use synthetic examples by default and avoid retaining prompts or responses. Expose aggregate latency, busy count, peak RAM and last successful test.
6. **Access.** Separate model read, provision, bind, invoke and delete permissions. A grant to inspect an app must never imply access to inference requests. Charge quotas per binding. Require approval before changing a production binding or deleting the last working revision.

**Release gate** — Run cold start and steady load on amd64 and arm64. Record first response, median and p95 latency, memory peak and interference with an app deployment and a database backup. Exercise missing credentials, a corrupt file, insufficient disk, cancellation, worker restart, rate limits and two projects attempting cross-access. Do not advertise one-click hosting until the complete path passes.

## Verification on the development branch

| Area | Local evidence | Further release checks |
| --- | --- | --- |
| Upgrade | A disposable v0.9.1 installation with an uploaded app, two synthetic domains and saved session. A cold copy preceded the upgrade. The live route, session, forwarding path and query survived. Document requests counted only after opt-in. A failed candidate preserved the app. A stale rollback review was rejected and a fresh one restored the retained image. | Use the signed release artifact, real public TLS and the operator's backup procedure on a separate test host. |
| Interruption | Stopped the disposable worker during a model download, an app build and a candidate health check. Test-only process interruptions immediately after writing the route and before cleanup also left one reachable version after restart. All four publications submitted during a second, 127-second cold backup completed after 129 to 159 seconds in the queue. The app returned 16 of 16 expected responses during the backup. A separate simulation coalesced 100 GitHub pushes into the latest pending commit per app. | Repeat with production-sized volumes and controlled provider outages. Measure delays on the target server. |
| Supabase | Real Auth login, recovery callback, reset, replay rejection, Studio protection and row policies. The official JavaScript client used both publishable and legacy app keys to exercise guest and signed-in access to rows, private files and an Edge Function. A scoped MCP client authorized creation, deployment and an app-network test. A local HTTPS proxy with synthetic hostnames stood in for the Cloudflare edge. The test app also queried Auth directly. An isolated local SMTP receiver accepted a test message over TLS. An untrusted certificate and incorrect login produced distinct errors and left the saved sender unchanged. The isolated backup test read a private object. Restoring the encrypted archive reverted a deliberate row change, preserved the object and invalidated the earlier app check. A new check passed. See [the container checks](SUPABASE.md#operations-and-verification). | External mail delivery, off-site retention and restoration on a separate physical VPS require disposable provider resources. Review application queries and policies before cutover. |
| Browser app | Shelter detected a real Vite upload, the Supabase URL and the publishable key variable. A newly provisioned stack and a second deployment passed the network check. Chromium loaded the built site over private HTTPS. The official client read exactly one of two rows through RLS. Rotating keys produced HTTP 401 on the old build, invalidated its check and rejected a stale update. A new review changed only the app key. Rolling back to the old static bundle again required publication. One mobile approval after a second rotation restored the query. A desktop cancellation made no change. Both panels showed the new check. | Local TLS and synthetic DNS stood in for a provider edge. Test actual domains, sign-in destinations and row policies for each app. |
| Recovery | Moved the control-plane state and encrypted archive between isolated Linux VMs on the same Mac. The second Docker daemon started with no data volumes. A normal start failed safely and offered the backup. Restoring it took 53 seconds. A row and private Storage object survived. The second VM correctly refused an extra live stack under its 9 GiB limit and passed a 68-second restore probe after a separately approved stop. | Repeat across independent machines, including public routing and DNS and recovery of secrets. |
| External backups | Used the real S3 client over TLS with an isolated protocol simulator. Single and multipart copies decrypted and matched the original bytes. Bad remote checksums and a modified source were rejected. A scoped MCP client copied a restored backup and made a fresh one. Revoking the grant during another cold backup preserved the local archive and resumed service without sending a copy. | Check provider-specific retention, encryption, key recovery, lifecycle cleanup and retrieval from an independent test account. |
| MCP and Codex | Native Codex installation tests for the source and offline marketplace exercised two different grants, a declined and approved database delivery and model installation, and a simulated worker. A packaged stdio client paired with a disposable installation published a reviewed local manifest. After approval it provisioned Laya from Hugging Face and connected and disconnected Qwen through real app deployments. | Repeat with the operator's own Codex host and provider test accounts. |
| Models | ARM64 Linux containers loaded the public Qwen and Laya checkpoints, ran requests under load and rejected altered files. The app lost access after the private binding was removed. The worker recovered a stopped Qwen gateway and a missing Laya gateway. A German invoice request was classified correctly in the panel playground. See [measurement details](MODELS.md#verification-and-release-limits). | Native amd64, hardware-specific memory peaks and larger concurrent workloads remain release gates. |
| Panel | Browser checks cover synthetic project, service, rollback and error states in English and German. In a separate test the production panel used a local transport to reach the isolated API with session and CSRF checks. A mobile flow reviewed a public repository, cancelled an install, retried and obtained a Qwen response. A desktop edit triggered a conflict on a second device. Its draft survived until the user chose to reload. A confirmed mobile backup copy arrived intact. See [the checklist](UI-TESTS.md#project-services). | Repeat on the target browsers against the release build. |

## Rollout

Ship the reliability and UX changes first after a disposable upgrade from v0.9.1. Verify the panel, worker, login, build, domain forwarding, analytics opt-in and rollback. Validate Supabase and plugin changes independently with a disposable installation and a freshly installed offline plugin. Keep model hosting experimental until its own gates pass. Version preparation, publication and production rollout remain separate maintainer actions.
