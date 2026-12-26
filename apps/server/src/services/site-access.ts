import { createHmac, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Database } from "../lib/database.js";
import { getBranding, contrastText, type Branding } from "./branding.js";
import { verifyPassword } from "../lib/security.js";
import type { DomainRow } from "../types/models.js";

export const SITE_ACCESS_COOKIE = "shelter_site_access";
export const SITE_ACCESS_PATH = "/_shelter/access";

interface SiteAccessClaims {
  domainId: string;
  version: number;
  expiresAt: number;
}

function signature(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret)
    .update("shelter:site-access:v1\0")
    .update(payload)
    .digest();
}

function issueAccessToken(config: AppConfig, domain: DomainRow): string {
  const claims: SiteAccessClaims = {
    domainId: domain.id,
    version: domain.access_session_version ?? 1,
    expiresAt: Date.now() + (domain.access_session_ttl_hours ?? 168) * 60 * 60 * 1000
  };
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  return `v1.${payload}.${signature(config.APP_SECRET, payload).toString("base64url")}`;
}

function validAccessToken(config: AppConfig, domain: DomainRow, token: string | undefined): boolean {
  if (!token) return false;
  const [version, payload, suppliedEncoded, extra] = token.split(".");
  if (version !== "v1" || !payload || !suppliedEncoded || extra) return false;
  let supplied: Buffer;
  try {
    supplied = Buffer.from(suppliedEncoded, "base64url");
  } catch {
    return false;
  }
  const expected = signature(config.APP_SECRET, payload);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return false;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<SiteAccessClaims>;
    return claims.domainId === domain.id
      && claims.version === (domain.access_session_version ?? 1)
      && typeof claims.expiresAt === "number"
      && Number.isSafeInteger(claims.expiresAt)
      && claims.expiresAt > Date.now();
  } catch {
    return false;
  }
}

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function hostname(value: string): string {
  const first = value.split(",")[0]?.trim().toLowerCase() ?? "";
  if (first.startsWith("[")) return first.slice(1, first.indexOf("]"));
  return first.split(":")[0] ?? "";
}

function requestHostname(request: FastifyRequest, forwarded: boolean): string {
  return hostname(forwarded
    ? headerValue(request.headers["x-forwarded-host"])
    : headerValue(request.headers.host));
}

function uniqueAccessCookie(request: FastifyRequest): string | undefined {
  const occurrences = (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${SITE_ACCESS_COOKIE}=`));
  return occurrences.length === 1 ? request.cookies[SITE_ACCESS_COOKIE] : undefined;
}

function safeReturnPath(value: unknown): string {
  if (
    typeof value !== "string"
    || value.length > 2_048
    || !/^\/[^\\\u0000-\u001f\u007f]*$/.test(value)
    || value.startsWith("//")
  ) return "/";
  if (value.startsWith(SITE_ACCESS_PATH)) return "/";
  return value;
}

function html(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function prefersGerman(request: FastifyRequest): boolean {
  return headerValue(request.headers["accept-language"]).toLowerCase().split(",")
    .some((language) => language.trim().startsWith("de"));
}

function renderAccessPage(
  request: FastifyRequest,
  domain: DomainRow,
  projectName: string,
  returnPath: string,
  invalidPassword = false,
  branding: Branding
): string {
  const de = prefersGerman(request);
  const title = de ? "Diese Seite ist geschützt" : "This site is protected";
  const description = de
    ? "Gib das Passwort ein, das du zusammen mit diesem Link erhalten hast."
    : "Enter the password that was shared with this link.";
  const label = de ? "Passwort" : "Password";
  const placeholder = de ? "Website-Passwort" : "Site password";
  const submit = de ? "Seite öffnen" : "Open site";
  const error = de ? "Das Passwort ist nicht korrekt." : "That password is not correct.";
  const privacy = de
    ? "Der Zugriff gilt nur für diese Domain und läuft automatisch ab."
    : "Access applies only to this domain and expires automatically.";

  const links = [[branding.supportUrl, de ? "Hilfe" : "Support"], [branding.documentationUrl, de ? "Dokumentation" : "Documentation"], [branding.privacyUrl, de ? "Datenschutz" : "Privacy"], [branding.legalUrl, de ? "Impressum" : "Legal"]]
    .filter(([url]) => url).map(([url, label]) => `<a href="${html(url!)}" rel="noreferrer">${html(label!)}</a>`).join(" · ");
  const logoLight = branding.logoLight ?? branding.icon ?? branding.logoDark;
  const logoDark = branding.logoDark ?? logoLight;
  const light = branding.light, dark = branding.dark;
  return `<!doctype html>
<html lang="${de ? "de" : "en"}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow,noarchive,nosnippet">
  <title>${html(projectName)} · ${html(branding.name)}</title>
  <style>
    @font-face{font-family:"DM Sans";font-weight:100 900;font-display:swap;src:url("${SITE_ACCESS_PATH}/assets/body.woff2") format("woff2")}
    @font-face{font-family:Newsreader;font-weight:200 800;font-display:swap;src:url("${SITE_ACCESS_PATH}/assets/title.woff2") format("woff2")}
    :root{color-scheme:light dark;--bg:${light.background};--card:${light.surface};--ink:${light.foreground};--accent:${light.primary};--accent-ink:${contrastText(light.primary)};--danger:#b1313d;--shadow:0 3px 12px -7px rgba(32,50,37,.12)}
    @media(prefers-color-scheme:dark){:root{--bg:${dark.background};--card:${dark.surface};--ink:${dark.foreground};--accent:${dark.primary};--accent-ink:${contrastText(dark.primary)};--danger:#ff9a9e;--shadow:0 3px 12px -6px rgba(0,0,0,.33)}}
    *{box-sizing:border-box}
    body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 "DM Sans",system-ui,sans-serif;--muted:color-mix(in srgb,var(--ink) 76%,var(--card));--line:color-mix(in srgb,var(--ink) 17%,transparent);-webkit-font-smoothing:antialiased}
    main{min-height:100svh;display:grid;grid-template-columns:minmax(0,1fr);place-items:center;padding:clamp(16px,5vw,36px);overflow:clip}
    .shell{width:min(100%,430px);overflow-wrap:anywhere}
    .brand{display:flex;align-items:center;justify-content:center;gap:10px;margin-bottom:20px;font-size:23px;font-weight:700;letter-spacing:-.05em}
    .brand img{display:block;width:34px;height:34px;object-fit:contain;${branding.logoLayout === "wordmark" && logoLight ? "width:140px;height:40px" : !logoLight ? "border-radius:23%" : ""}}
    .landscape{width:min(100vw,540px);margin:0 0 12px 50%;transform:translateX(-50%);aspect-ratio:3;background:url("${SITE_ACCESS_PATH}/assets/day.webp") center / contain no-repeat}
    @media(prefers-color-scheme:dark){.landscape{background-image:url("${SITE_ACCESS_PATH}/assets/night.webp")}}
    @media(max-height:700px){.landscape{display:none}}
    .card{border:1px solid var(--line);border-radius:17px;background:var(--card);padding:clamp(20px,5vw,32px);box-shadow:var(--shadow)}
    .eyebrow{display:flex;align-items:center;gap:7px;margin:0 0 16px;color:var(--muted);font-size:13px;font-weight:540}
    .dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--accent)}
    h1{margin:0;font:485 clamp(32px,6vw,40px)/1.08 Newsreader,Georgia,serif;letter-spacing:-.042em;text-wrap:balance}
    p{margin:10px 0 0;color:var(--muted);font-size:14px;line-height:1.55}.host{overflow-wrap:anywhere}
    form{margin-top:24px}label{display:block;margin-bottom:8px;font-size:14px;font-weight:600}
    input{width:100%;height:46px;border:1px solid ${invalidPassword ? "var(--danger)" : "var(--line)"};border-radius:11px;background:var(--card);color:var(--ink);padding:0 14px;font:inherit;box-shadow:inset 0 1px 3px rgb(34 48 30 / .045)}
    input:focus,button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
    input::placeholder{color:var(--muted)}
    .error{margin:8px 0 0;color:var(--danger);font-size:13px}
    button{width:100%;min-height:46px;margin-top:16px;border:1px solid color-mix(in srgb,var(--accent) 84%,black);border-radius:11px;background:linear-gradient(180deg,#ffffff26,transparent),var(--accent);color:var(--accent-ink);font:inherit;font-weight:590;cursor:pointer;box-shadow:inset 0 1px #ffffff20,0 2px 4px var(--line)}
    button:hover{filter:brightness(1.05)}
    .privacy{display:flex;gap:8px;margin-top:22px;padding-top:18px;border-top:1px solid var(--line);font-size:12px}.lock{flex:0 0 auto;margin-top:2px}
    footer{text-align:center;margin-top:18px;color:var(--muted);font-size:12px}footer strong{color:var(--ink)}
    footer a{color:inherit}
  </style>
</head>
<body>
  <main>
    <div class="shell">
      <div class="brand"><picture>${logoDark ? `<source media="(prefers-color-scheme:dark)" srcset="${html(logoDark)}">` : ""}${!logoLight && branding.name !== "Shelter" ? `<span aria-hidden="true" style="display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:var(--accent);color:var(--accent-ink);font-size:24px">${html(Array.from(branding.name)[0] ?? "")}</span>` : `<img src="${logoLight ? html(logoLight) : `${SITE_ACCESS_PATH}/brand.png`}" width="64" height="64" alt="">`}</picture>${branding.logoLayout === "wordmark" && logoLight ? "" : `<span>${html(branding.name)}</span>`}</div>
      ${!logoLight && branding.name === "Shelter" ? '<div class="landscape" aria-hidden="true"></div>' : ""}
      <section class="card">
        <p class="eyebrow"><span class="dot"></span><span class="host">${html(domain.hostname)}</span></p>
        <h1>${title}</h1>
        <p>${description}</p>
        <form method="post" action="${SITE_ACCESS_PATH}/${encodeURIComponent(domain.id)}">
          <input type="hidden" name="returnPath" value="${html(returnPath)}">
          <label for="password">${label}</label>
          <input id="password" name="password" type="password" autocomplete="current-password" placeholder="${placeholder}" required autofocus aria-invalid="${invalidPassword}">
          ${invalidPassword ? `<p class="error" role="alert">${error}</p>` : ""}
          <button type="submit">${submit} →</button>
        </form>
        <p class="privacy"><svg class="lock" aria-hidden="true" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M10 2 3 5v5q0 5 7 8 7-3 7-8V5Z"/><path d="m7 10 2 2 4-4"/></svg><span>${privacy}</span></p>
      </section>
      <footer><strong>${html(projectName)}</strong>${branding.claim ? ` · ${html(branding.claim)}` : ""}${branding.footer ? `<p>${html(branding.footer)}</p>` : ""}${links ? `<p>${links}</p>` : ""}</footer>
    </div>
  </main>
</body>
</html>`;
}

function requireMatchingDomainHost(request: FastifyRequest, reply: FastifyReply, domain: DomainRow): boolean {
  if (requestHostname(request, false) === domain.hostname) return true;
  void reply.code(404).type("text/plain").send("Not found");
  return false;
}

export function registerSiteAccessRoutes(
  app: FastifyInstance,
  config: AppConfig,
  database: Database
): void {
  // Protected project hosts expose only these fixed public assets, never the panel bundle.
  const assets = path.join(config.WEB_DIST, "assets");
  const files = fs.existsSync(assets) ? fs.readdirSync(assets) : [];
  function registerAsset(route: string, type: string, relative?: string) {
    app.get(`${SITE_ACCESS_PATH}/${route}`, { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
      async (_request, reply) => {
        if (!relative) return reply.code(404).send();
        try {
          const content = await fs.promises.readFile(path.join(config.WEB_DIST, relative));
          return reply.header("cache-control", "public, max-age=3600").type(type).send(content);
        } catch {
          return reply.code(404).type("text/plain").send("Not found");
        }
      });
  }
  registerAsset("brand.png", "image/png", "brand/shelter-icon-64.png");
  registerAsset("assets/day.webp", "image/webp", "illustrations/shelter-day.webp");
  registerAsset("assets/night.webp", "image/webp", "illustrations/shelter-night.webp");
  const font = (name: RegExp) => {
    const file = files.find(item => name.test(item));
    return file && path.join("assets", file);
  };
  registerAsset("assets/body.woff2", "font/woff2", font(/^dm-sans-latin-wght-normal-[\w-]+\.woff2$/));
  registerAsset("assets/title.woff2", "font/woff2", font(/^newsreader-latin-wght-normal-[\w-]+\.woff2$/));

  app.get<{ Querystring: { domainId?: string } }>("/api/site-access/authorize", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const domain = request.query.domainId ? database.getDomain(request.query.domainId) : undefined;
    if (
      !domain
      || domain.status !== "active"
      || domain.password_protection_enabled !== 1
      || requestHostname(request, true) !== domain.hostname
    ) {
      return reply.code(403).send();
    }
    if (validAccessToken(config, domain, uniqueAccessCookie(request))) {
      return reply.code(204).send();
    }
    const returnPath = safeReturnPath(headerValue(request.headers["x-forwarded-uri"]));
    const accessUrl = new URL(`${SITE_ACCESS_PATH}/${encodeURIComponent(domain.id)}`, `https://${domain.hostname}`);
    accessUrl.searchParams.set("returnPath", returnPath);
    return reply
      .code(302)
      // ForwardAuth responses are produced by the internal API service. A
      // relative Location would therefore be resolved by Traefik against
      // http://api:7080 instead of the visitor-facing hostname.
      .header("location", accessUrl.toString())
      .send();
  });

  app.get<{ Params: { domainId: string }; Querystring: { returnPath?: string } }>(
    `${SITE_ACCESS_PATH}/:domainId`,
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.header("x-robots-tag", "noindex, nofollow, noarchive, nosnippet");
      const domain = database.getDomain(request.params.domainId);
      if (!domain || domain.status !== "active" || domain.password_protection_enabled !== 1) {
        return reply.code(404).type("text/plain").send("Not found");
      }
      if (!requireMatchingDomainHost(request, reply, domain)) return;
      const returnPath = safeReturnPath(request.query.returnPath);
      if (validAccessToken(config, domain, uniqueAccessCookie(request))) {
        return reply.code(303).header("location", returnPath).send();
      }
      const project = database.getProject(domain.project_id);
      return reply.type("text/html; charset=utf-8").send(
        renderAccessPage(request, domain, project?.name ?? domain.hostname, returnPath, false, getBranding(database))
      );
    }
  );

  app.post<{ Params: { domainId: string }; Body: unknown }>(
    `${SITE_ACCESS_PATH}/:domainId`,
    { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } },
    async (request, reply) => {
      reply.header("cache-control", "no-store");
      reply.header("x-robots-tag", "noindex, nofollow, noarchive, nosnippet");
      const domain = database.getDomain(request.params.domainId);
      if (!domain || domain.status !== "active" || domain.password_protection_enabled !== 1 || !domain.password_hash) {
        return reply.code(404).type("text/plain").send("Not found");
      }
      if (!requireMatchingDomainHost(request, reply, domain)) return;
      const origin = headerValue(request.headers.origin);
      if (origin) {
        try {
          if (new URL(origin).hostname.toLowerCase() !== domain.hostname) {
            return reply.code(403).type("text/plain").send("Forbidden");
          }
        } catch {
          return reply.code(403).type("text/plain").send("Forbidden");
        }
      }
      const input = z.object({
        password: z.string().min(1).max(256),
        returnPath: z.string().optional()
      }).strict().safeParse(request.body);
      const returnPath = safeReturnPath(input.success ? input.data.returnPath : undefined);
      const project = database.getProject(domain.project_id);
      if (!input.success || !await verifyPassword(input.data.password, domain.password_hash)) {
        return reply.code(401).type("text/html; charset=utf-8").send(
          renderAccessPage(request, domain, project?.name ?? domain.hostname, returnPath, true, getBranding(database))
        );
      }
      const maxAge = (domain.access_session_ttl_hours ?? 168) * 60 * 60;
      reply.setCookie(SITE_ACCESS_COOKIE, issueAccessToken(config, domain), {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge
      });
      return reply.code(303).header("location", returnPath).send();
    }
  );
}
