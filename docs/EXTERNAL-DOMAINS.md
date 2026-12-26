# External customer domains

Shelter can connect customer subdomains through a CNAME and root domains through
an ALIAS or flattened CNAME without taking over the customer's DNS zone.
Cloudflare for SaaS terminates HTTPS; the existing outbound
Cloudflare Tunnel and Traefik file provider route requests to the project.
No additional public VPS ports or Docker socket mounts are needed.

## Start in the project

Open **Project → Domains → Add domain → External customer domain**. Domains,
verification, HTTPS status, and API permissions belong to that project. The
shared Cloudflare setup is only shown as a prerequisite when needed. Following
that link opens the basic setup and returns you to the same project afterward.

## Operator setup

1. Connect Cloudflare to Shelter and deploy the target project successfully.
2. In **Settings → Web addresses → Cloudflare for SaaS — basic setup**, choose
   **Set up Cloudflare for SaaS**. Shelter suggests its configured primary
   domain and the corresponding Cloudflare zone, for example `hosting.example.com`.
3. Enable **Cloudflare for SaaS** for that zone in Cloudflare. Review
   Cloudflare's current billing before enabling it.
4. Select the suggested primary hostname as the SaaS **fallback origin** and
   wait for its status to become active. Its existing proxied DNS record already
   points to this Shelter installation; no customer needs the tunnel hostname.
5. Shelter requests **SSL and Certificates Write** (`ssl-and-certificates.write`)
   in addition to its existing OAuth permissions. For an older connection, allow
   that scope in the registered OAuth client, then use **Reconnect Cloudflare**
   in Shelter. Keep the existing connection until its replacement is verified.
   API-token setup includes **SSL and Certificates Edit** in its template; scope
   it to this zone.
6. Keep **Allow certificate validation automatically** selected. Choose **Verify
   and save setup** (or **Save and return to project**). Shelter inspects the
   zone's enabled Single Redirects, shows the proposed changes, then applies
   them only after **Apply exception and save**. No change is needed when there
   are no Single Redirects or they already contain Shelter's exception.

You can keep using an existing dedicated fallback such as `connect.example.com`.
For a new dedicated fallback, create a proxied CNAME to this installation's
`<tunnel-id>.cfargotunnel.com`, then select it as the Cloudflare fallback. Those
DNS instructions are available under **DNS for a custom destination**. Existing
saved connection targets are never replaced with the suggested primary domain.

This shared setup is optional and remains collapsed until you open it. Configure
it once per Shelter installation, not once per project.

### Allow certificate validation through redirect rules

Automatic setup requires **Dynamic URL Redirects Write**
(`dynamic-redirect.write`) for OAuth, or the zone-scoped **Dynamic URL Redirects
Edit** API-token permission. This permission is optional for normal Shelter
operation. The setup's **Reconnect for automatic exceptions** action requests
it; first allow this scope in your private Cloudflare OAuth client. Complete
the existing account/tunnel adoption flow without disconnecting, then return to
SaaS basic setup. Later reconnects retain this permission if already granted.
The general API-token template retains its minimum permissions; add this
optional permission to your token for automatic exceptions.

The preview lists the original and proposed expressions. Shelter wraps each
enabled Single Redirect's expression with an exclusion for the ACME path. This
applies to that path across the selected zone's redirect rules, including other
hostnames served by those rules. Redirect targets, status codes, query handling,
other conditions, disabled rules and rule ordering are preserved. Unknown rule
fields, oversized rulesets or expressions stop automatic setup for manual review.
Bulk Redirects, Workers, Page Rules, WAF and application redirects are outside
this check; a successful setup is not an end-to-end certificate test.

Previews expire after five minutes or an API restart and are bound to the
administrator session, account, zone, CNAME target and tunnel. Shelter re-reads
the rules before changes and verifies them afterward. Do not edit the rules
concurrently: Cloudflare's rule update API has no documented atomic version
precondition, so a read/write race cannot be fully excluded. Shelter updates
individual rules, never replaces the complete ruleset, and stops on detected
drift. A partial failure leaves completed exceptions in place; inspect again to
review and apply only the remaining changes. Setup is saved only after the
requested changes succeed. No automatic rollback overwrites operator edits.

Before writing, Shelter saves the latest attempt's original ruleset encrypted
under `cloudflare.acme_redirect_backup.<zone-id>` in its settings database.
Keep the database and `APP_SECRET` backed up. For recovery, compare the current
rule with the preview and the earlier Cloudflare rule version before restoring
only the intended expression. Do not restore a whole old ruleset over newer
operator changes. Disabling automatic setup does not remove existing exceptions.

If you do not grant the optional permission, clear the checkbox and configure
the following exception manually before onboarding customer domains.

Custom **Redirect Rules** must not redirect the HTTP certificate-validation
path to HTTPS before a certificate exists. Exclude
`/.well-known/acme-challenge/` from a blanket HTTP-to-HTTPS rule, for example:

```text
(http.request.full_uri wildcard r"http://*")
and not starts_with(http.request.uri.path, "/.well-known/acme-challenge/")
```

Keep the existing redirect action and other conditions. This exception allows
the CA to retrieve its public validation token; it does not require disabling
HTTPS redirects for application traffic. Cloudflare's **Always Use HTTPS**
setting is a separate feature and does not need to be disabled for validation.
See [Cloudflare's DCV redirect guidance](https://developers.cloudflare.com/ssl/edge-certificates/changing-dcv-method/troubleshooting/#redirection).

When TXT ownership and CNAME are ready but HTTPS remains pending, inspect the
current custom hostname's `ssl.validation_errors` and HTTP validation URL. A
redirect to an HTTPS endpoint with no certificate can prevent validation. Fix
the rule, then request a configuration-neutral recheck if needed; preserve the
current `ssl.method`, `ssl.type`, and `ssl.settings`. Never delete and recreate
an active customer's binding just to force validation.

Shelter validates the active zone, fallback origin, proxy status, and exact
owned tunnel target. The primary domain can be the shared CNAME destination,
but it remains reserved for the panel and cannot be assigned to a project.
Shelter does not create or replace the provider's zone-wide
fallback, and it never changes customer DNS. You cannot change the saved target
while external domain bindings exist. Account and tunnel changes are also blocked
until those bindings are removed. To move installations or zones, plan a
migration; do not repoint a live fallback independently of Shelter.

See [Cloudflare setup](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/getting-started/),
[Cloudflare's tunnel architecture](https://developers.cloudflare.com/reference-architecture/design-guides/extending-cloudflares-benefits-to-saas-providers-end-customers/),
and [current plans](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/).

## Connect a customer

Open **Project → Domains → Add domain → External customer domain** and enter
`portal.customer.com` for a subdomain or `customer.com` for a root domain.
Shelter shows the routing record and a random TXT proof at
`_shelter-verification.<hostname>`. Set these at the customer's authoritative
DNS provider.

- For a **subdomain**, create a DNS-only CNAME to the displayed Shelter destination.
  Public DNS must return the CNAME itself. Turn off proxying and flattening for
  that record.
- For a **root domain**, create an ALIAS, ANAME, or flattened CNAME at `@` pointing to
  the same destination hostname. Select DNS only when offered. The DNS provider
  must support one of these record types at the zone root. Keep the hostname as
  the destination so the provider can follow IP changes. [How Cloudflare
  flattens CNAMEs](https://developers.cloudflare.com/dns/cname-flattening/)

Some DNS panels append the zone name automatically. Use the relative name for
the TXT record in those panels. Keep the TXT proof until ownership is confirmed,
and keep the routing record in place. For a root domain, Shelter requires every
advertised A and AAAA answer to match an address currently returned for the
configured Shelter destination. Shared Cloudflare edge IPs are only a routing
signal. The TXT proof establishes ownership, and the exact Cloudflare hostname
and certificate must both become active before Shelter enables the route.
Resolver caches or region-specific DNS answers can delay a match.

After TXT and routing checks pass, Shelter registers the exact custom hostname
and requests a domain-validated certificate using HTTP validation. If Cloudflare
supplies additional TXT records for ownership or HTTPS, follow the instructions
in the domain row. CAA restrictions and certificate issuance can delay activation.

The domain list combines managed and customer domains. Expand a row for its DNS
instructions, connection progress and access settings. Ownership, CNAME,
certificate and deployment states are displayed separately.
The verifier uses public recursive DNS (`1.1.1.1` and `8.8.8.8`) rather than
the host's resolver, whose private overrides or negative cache can hide newly
created records. Operators can set `EXTERNAL_DOMAIN_DNS_SERVERS` to one to four
recursive DNS IP addresses, separated by spaces or commas. Outbound DNS to those
servers must be allowed. Public resolvers can still cache older answers until
their DNS TTL expires. **Check now** reports the remaining step after each check.
Traffic is enabled only when the exact Cloudflare hostname and its certificate
are active and the project has an active deployment with an internal port.
External routes redirect HTTP to HTTPS. The original Host header is preserved.

Shelter detects registrable root domains using the public suffix list, which
also covers names such as `customer.co.uk`. Delegated subzones below a
registrable root follow the subdomain flow. IP addresses, wildcard domains,
IDN input, customer-side proxying, static-IP Apex Proxying and preview subdomain
generation beneath an external domain are outside this flow. Existing managed
Cloudflare domains retain their managed apex support. There is a limit of
1,000 external bindings per installation, independent of Cloudflare plan limits.

## Shared application or dedicated installation

Both modes use the same domain API:

- **Shared application:** attach several customer hostnames to one project.
  The application maps each approved request hostname to a customer and loads
  that customer's branding and data.
- **Dedicated installation:** create one project per customer and attach that
  customer's hostnames. Each project has independent deployments and runtime
  configuration.

Shelter stores the project/domain relationship. Your application stores customer
identity, branding and authorization. A hostname selects a customer context; it
is not authentication. Enforce customer membership on every data operation,
reject unknown hostnames, use host-scoped cookies and generate login, reset and
invitation links from stored approved domains. Trust forwarded headers only
through the configured proxy chain. Do not expose Shelter API credentials to
browser code. Adding a domain does not rewrite an application's own canonical
URL settings or create a customer deployment automatically.

## API integration

Create an API token with **Project domains only** and select the target project.
This token can read, create, verify and delete domains for that project and read
the connection target. It cannot deploy projects, change environment variables,
list other projects, or modify Cloudflare setup. Existing read/write token
presets remain compatible.

```http
POST /api/projects/{projectId}/domains
Authorization: Bearer <server-side-token>
Content-Type: application/json

{"hostname":"portal.customer.com","connection":"external"}
```

Use the same request with `"hostname":"customer.com"` for a root domain.
The response is HTTP 202 with `domain.id`, `domain.status`,
`domain.external.dnsMode` (`cname` or `apex`) and
`domain.external.records` (`type`, `name`, `value`). `ALIAS` represents
the provider's ALIAS, ANAME or flattened CNAME instruction. Repeating this request for
the same external hostname and project returns the existing binding and proof.
A hostname cannot belong to another project simultaneously.

- `GET /api/projects/{projectId}/domains`: list domains and verification details.
- `GET /api/projects/{projectId}/domains/{domainId}`: read one domain.
- `POST /api/projects/{projectId}/domains/{domainId}/verify`: check now; at most
  15 calls per minute per client. HTTP 200 reports the observed state, including
  pending validation or a provider error; it does not itself mean activation.
- `DELETE /api/projects/{projectId}/domains/{domainId}`: disable routing and
  delete the owned custom hostname/certificate, then return HTTP 200.

Without `connection`, creation uses the existing managed Cloudflare flow.
`zoneId` is not accepted for external connections; the operator selects it once.
The settings response also includes `suggestedZoneId` and `suggestedCnameTarget`,
derived from the current Shelter primary domain. These are suggestions, not an
activated connection. The OpenAPI document at `/api/openapi.json` describes the
request and response.

The administrator-only setup API can preview these changes with
`POST /api/settings/external-domains/redirects/plan` and `{zoneId, cnameTarget}`.
It returns `{plan: {token, expiresAt, changes}}`; each change includes `id`,
`description`, `before` and `after`. Pass `redirectPlanToken: plan.token` alongside
the same setup fields to `PUT /api/settings/external-domains` to apply them.
Both calls require a browser session and CSRF token. Omitting the preview token
preserves the existing read-only provider setup behavior. Project API tokens
cannot inspect or change these zone-wide rules. Expired previews and detected
drift return HTTP 409; missing permissions and unsupported rules return HTTP 400.

`domain.external.phase` is one of `ownership`, `dns`, `certificate`, `deployment`,
`active`, `removing`, or `error`. Only `domain.status === "active"` means routed.
The response also contains `ownershipVerified`, `dnsReady`, `hostnameStatus`,
`tlsStatus`, `lastCheckedAt` and `error`. Keep your application-side customer
mapping keyed by the returned domain ID; polling is sufficient, without webhooks.

## Recovery, removal and upgrades

A missing OAuth certificate grant produces a reconnect instruction before any
SaaS API call. A provider permission denial produces an actionable permission
error instead of a generic 502. A failed or reduced-consent login never replaces
the active connection. See [OAuth upgrade instructions](../README.md#upgrade-an-existing-oauth-connection).

Verification runs in the API process, which already holds Cloudflare credentials.
Persistent state and operation leases survive API restarts. Pending connections
are revisited about once per minute; active bindings about every five minutes.
Checks are serialized and bounded, so large queues can take longer.

A confirmed CNAME or apex address mismatch disables routing. A temporary DNS or provider outage
is recorded without deleting an established route. Removing a domain immediately
quarantines its route; failed provider cleanup stays visible and retries in the
background. Project deletion also removes its external custom hostnames. Customer
DNS records and the shared fallback are never deleted. A new binding receives a
new TXT proof, so a stale CNAME alone cannot establish ownership.

Only provider IDs received and saved by Shelter are managed. A custom hostname
already present in Cloudflare is not silently adopted. If the process loses the
response to a successful hostname creation, an orphan may need manual review in
Cloudflare. Verify the exact hostname, zone and origin before removing that
resource, then retry. Drifted custom origins are left untouched and reported.

Storage changes are additive. Existing external-domain bindings receive
`dns_mode = 'cname'` and keep their DNS instructions. Back up the database
before upgrading. Before rolling back to a build with subdomain-only external
support, remove apex bindings on the newer build so their provider resources
can be cleaned up. Before
rolling back to a version without external-domain support, remove these bindings
and revoke project-domain tokens on the newer version; older versions do not
understand their verification, cleanup or token restrictions. Existing projects,
domains, data and Docker volumes are preserved.

Before production rollout, test an explicitly disposable customer domain end to
end: DNS propagation, certificate issuance, original Host at the app, both
project layouts, removal and certificate cleanup. Local provider mocks do not
replace that live acceptance test.

## Upgrade checklist for an existing installation

1. Install a published Shelter release containing this feature. A source pilot
   on another VPS does not update this installation automatically.
2. Add `ssl-and-certificates.write` to the existing private Cloudflare OAuth
   client's allowed and required scopes. Preserve its client ID, secret,
   callbacks, and existing permissions. API-token users need the equivalent
   zone-scoped **SSL and Certificates Edit** permission instead.
3. Use **Reconnect Cloudflare**, select the existing account, approve the
   requested scopes, then adopt the login with the existing tunnel and panel
   hostname. Do not disconnect first. `invalid_scope` means the registered
   client does not allow one of the requested scopes.
4. Run **Test connection**, then verify and save the shared SaaS setup with an
   active fallback. Confirm that the UI reports ready for customer domains.
5. Add an external domain in a project and complete a disposable end-to-end
   acceptance test before onboarding production customers.

As of 2026-11-10, the source pilot passed reauthorization, the connection test,
fallback verification, persistence across an update, and a live customer's
TXT/CNAME verification, certificate issuance, and browser access at the customer
hostname with valid HTTPS and HTTP 200. The operator's existing blanket redirect
needed the ACME-path exception described above. Application-specific tenancy,
both deployment layouts, and destructive cleanup acceptance remain outstanding; see
[the agent handoff](AGENT-HANDOFF.md). Other installations must perform their own
setup and verification.
