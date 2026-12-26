import { cardBrand, cardBridge, cardStyles } from "./card-template.js";

type CardKind = "projects" | "domains" | "previews" | "logs" | "databases" | "models" | "diagnosis" | "traffic";

// Each resource is an independent MCP App. Its initial payload comes from the
// originating tool, and follow-up reads go through the same host connection.
export function resourceCardHtml(kind: CardKind) {
  return String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Shelter</title>
  <style>
${cardStyles}
    .list { margin: 14px 0 0; padding: 0; list-style: none }
    .list.scroll { max-height: 21rem; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; padding-inline-end: 4px }
    .list .row { justify-content: space-between; align-items: flex-start; gap: 5px 12px; padding-block: 10px }
    .row-main { min-width: 0; flex: 1 1 170px; overflow-wrap: anywhere }
    .row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: 3px }
    .row-meta > span { color: var(--muted); font-size: .82rem }
    .summary + p { margin-top: 12px }
    p.subtle + p.subtle { margin-top: 4px }
    .summary.three > :last-child { grid-column: 1 / -1 }
    @media (min-width: 540px) {
      .summary.three { grid-template-columns: repeat(3, minmax(0, 1fr)) }
      .summary.three > :last-child { grid-column: auto }
    }
    .value { font-size: 1.15rem; font-weight: 680; overflow-wrap: anywhere }
    .tile .label { font-weight: 580 }
    .empty { color: var(--muted); padding: 14px 0 0 }
    .heading h1:focus-visible { outline-offset: 4px }
    .heading .tag, .row .tag { flex-shrink: 0 }
    .section-heading { font-size: .94rem; margin: 16px 0 6px }
    .section-heading + .list { margin-top: 0 }
    .filter { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 12px 0 8px }
    select { font: inherit; background: var(--fill); color: var(--text); border: 1px solid var(--line); border-radius: 10px; padding: 7px 10px; max-width: 100% }
    pre { max-height: 19rem; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--fill) }
    details.records { flex-basis: 100%; font-size: .84rem }
    dl { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; margin: 4px 0 }
    dt { color: var(--muted) }
    dd { margin: 0 0 7px; overflow-wrap: anywhere }
    dd code { display: inline-block; max-width: 100% }
    .muted-stat { color: var(--muted) }
    .status-line:empty { display: none }
    .status-line { margin-top: 10px }
  </style>
</head>
<body>
  <main class="card">
    ${cardBrand}
    <header class="heading">
      <div><h1 id="title" tabindex="-1"></h1><p id="scope" class="subtle" hidden></p></div>
      <span id="badge" class="tag" hidden></span>
    </header>
    <div id="body"></div>
    <p id="status" class="subtle status-line" role="status"></p>
  </main>
  <script>
${cardBridge}
    const kind = ${JSON.stringify(kind)};
    const copy = {
      en: {
        models:"AI models", diagnosis:"Production check",traffic:"Traffic",coverage:"Coverage",pages:"Page requests",prior:"Previous",compared:"Comparable",
        insufficient:"Comparison unavailable.",onlyTotals:"Successful page requests. One person may make multiple requests.",
        noModels:"No models in this grant.",tested:"Last test",serverBusy:"There is enough space, but the server is busy. Check again before installing.",fits:"Capacity appears sufficient. Confirm by running a test after installation.",
        capacityAdvice:{MODEL_ARCH_UNSUPPORTED:"This server needs an ARM64 or x86-64 CPU.",MODEL_CPU_LOW:"At least two CPU cores are needed.",MODEL_MEMORY_LOW:"Choose a smaller model or free up memory.",MODEL_DISK_LOW:"Free up storage or choose a smaller file.",MODEL_METRICS_UNAVAILABLE:"Check the build service and retry when measurements are current."},
        sampled:"Last measured",history:"Previous version still serving requests",backedUp:"Database, sign-in and files tested",
        blocked:"Check the server before installing.",download:"Download",required:"Storage" ,classify:"Classify text",generate:"Generate text",stale:"Last check out of date",
        advice:{CHECK_SERVER_CAPACITY:"Check server capacity before retrying",CAPACITY_WAIT:"Waiting for server capacity",DEPLOYMENT_STALLED:"Check deployment progress",WORKER_OFFLINE:"Check the build service",NO_READY_DEPLOYMENT:"Review the deployment",NO_DOMAIN:"Connect a domain",DOMAIN_INACTIVE:"Check the domain",DNS_PENDING:"Check DNS and ownership",TLS_PENDING:"Check the certificate",RUNTIME_STALE:"Refresh server measurements",MEMORY_LIMIT:"Review the memory limit",RUNTIME_UNHEALTHY:"Check runtime logs",LATEST_BUILD_FAILED:"Check the latest build",VERIFY_PUBLIC_URL:"Verify the live address",REQUEST_RUNTIME_ACCESS:"Runtime data is outside this grant"},
        projects: "Project overview", domains: "Domains", previews: "Pull request previews", logs: "Logs",
        databases: "Databases", buildLogs: "Build logs", runtimeLogs: "Runtime logs", database: "Database",
        loading: "Loading…", error: "Could not load Shelter data.", login: "Connect Shelter to view this card.",
        forbidden: "This Shelter grant does not cover the requested resource.",
        noProjects: "No projects on this page.", noDomains: "No domains connected.", noPreviews: "No previews yet.",
        noLogs: "No log lines available.", noDatabases: "No accessible databases.",
        total: "Accessible projects", live: "Live", liveOnPage: "Live on this page", activeProduction: "Live in production",
        latestFailed: "Latest build failed", version: "Version", previous: "Previous", next: "Next",
        projectRange: (a, b, total) => a + "–" + b + " of " + total,
        routing: "Routing", tls: "TLS certificate", dns: "DNS ready", ownership: "Ownership verified",
        records: "DNS records", yes: "Yes", no: "Pending", configured: "Preview builds", enabled: "Enabled",
        disabled: "Disabled", lifetime: "Preview lifetime", hours: "h", expires: "Expires", unknown: "Unknown",
        stream: "Stream", allStreams: "All streams", logLines: n => n + (n === 1 ? " line" : " lines"),
        cpu: "CPU usage", memory: "Memory usage", restarts: "Restarts", health: "Health", worker: "Build service",
        apps: "Granted apps", moreApps: "Showing the first 50 granted apps.",
        missedBackup: "Backup window missed", nextBackup: "Next window",
        steps: { test: "App live · test connection", verified: "Supabase reachable",
          deploying: "Updating app", checking: "Testing connection", rechecking: "Rechecking database", review_address: "Supabase reachable · review sign-in address", review_test: "Review failed test", redeploy: "Update app", wait: "Setting up", review_service: "Check database", repair: "Update connection" },
        details: "Details", back: "All databases", jobs: "Recent jobs", backups: "Backups",
        limited:"Granted resources only", restoreTest:"Restore test",externalCopy:"External copy", otherStorage:"Check destination", untested:"No evidence yet", primary:"Primary", redirect:"Redirect", checkFailed:"Check failed",
        noJobs: "No jobs yet.", noBackups: "No backups yet.",
        capacitySuggestion: "A smaller file fits this server. Confirm the file before installing.",
        storageMissing: "The original database storage is missing.", storageUnknown: "Storage ownership could not be verified.",
        reviewBackups: "Check the original storage or test a compatible backup before restoring.", checkStorage: "Check the original storage on the server.",
        wrongVersion: "Different version"
      },
      de: {
        models:"KI-Modelle", diagnosis:"Produktionsprüfung",traffic:"Zugriffe",coverage:"Abdeckung",pages:"Seitenaufrufe",prior:"Vorher",compared:"Vergleichbar",
        insufficient:"Kein Vergleich verfügbar.",onlyTotals:"Erfolgreiche Seitenaufrufe. Eine Person kann mehrfach zählen.",
        noModels:"Keine Modelle in dieser Freigabe.",tested:"Letzter Test",serverBusy:"Genug Speicher, aber der Server ist stark ausgelastet. Prüfe ihn vor der Installation erneut.",fits:"Kapazität voraussichtlich ausreichend. Nach der Installation mit einem Test bestätigen.",
        capacityAdvice:{MODEL_ARCH_UNSUPPORTED:"Der Server braucht eine ARM64- oder x86-64-CPU.",MODEL_CPU_LOW:"Mindestens zwei CPU-Kerne erforderlich.",MODEL_MEMORY_LOW:"Wähle ein kleineres Modell oder gib Arbeitsspeicher frei.",MODEL_DISK_LOW:"Gib Speicherplatz frei oder wähle eine kleinere Datei.",MODEL_METRICS_UNAVAILABLE:"Prüfe den Build-Dienst und warte auf aktuelle Messwerte."},
        sampled:"Letzte Messung",history:"Vorige Version ist weiter aktiv",backedUp:"Datenbank, Anmeldung und Dateien getestet",
        blocked:"Prüfe den Server vor der Installation.",download:"Download",required:"Speicherplatz" ,classify:"Text einordnen",generate:"Text generieren",stale:"Prüfung veraltet",
        advice:{CHECK_SERVER_CAPACITY:"Vor dem nächsten Versuch Serverkapazität prüfen",CAPACITY_WAIT:"Wartet auf Serverkapazität",DEPLOYMENT_STALLED:"Fortschritt prüfen",WORKER_OFFLINE:"Build-Dienst prüfen",NO_READY_DEPLOYMENT:"Deployment prüfen",NO_DOMAIN:"Domain verbinden",DOMAIN_INACTIVE:"Domain prüfen",DNS_PENDING:"DNS und Eigentum prüfen",TLS_PENDING:"Zertifikat prüfen",RUNTIME_STALE:"Servermesswerte aktualisieren",MEMORY_LIMIT:"Speicherlimit prüfen",RUNTIME_UNHEALTHY:"Laufzeit-Logs prüfen",LATEST_BUILD_FAILED:"Letzten Build prüfen",VERIFY_PUBLIC_URL:"Live-Adresse prüfen",REQUEST_RUNTIME_ACCESS:"Laufzeitdaten sind nicht freigegeben"},
        projects: "Projektübersicht", domains: "Domains", previews: "Pull-Request-Previews", logs: "Logs",
        databases: "Datenbanken", buildLogs: "Build-Logs", runtimeLogs: "Laufzeit-Logs", database: "Datenbank",
        loading: "Wird geladen…", error: "Shelter-Daten konnten nicht geladen werden.", login: "Verbinde Shelter, um diese Karte zu sehen.",
        forbidden: "Die Shelter-Freigabe umfasst diese Ressource nicht.",
        noProjects: "Keine Projekte auf dieser Seite.", noDomains: "Keine Domains verbunden.", noPreviews: "Noch keine Previews.",
        noLogs: "Keine Logzeilen verfügbar.", noDatabases: "Keine zugänglichen Datenbanken.",
        total: "Zugängliche Projekte", live: "Live", liveOnPage: "Live auf dieser Seite", activeProduction: "Live in Produktion",
        latestFailed: "Letzter Build fehlgeschlagen", version: "Version", previous: "Zurück", next: "Weiter",
        projectRange: (a, b, total) => a + "–" + b + " von " + total,
        routing: "Routing", tls: "TLS-Zertifikat", dns: "DNS bereit", ownership: "Eigentum bestätigt",
        records: "DNS-Einträge", yes: "Ja", no: "Ausstehend", configured: "Preview-Builds", enabled: "Aktiv",
        disabled: "Deaktiviert", lifetime: "Preview-Laufzeit", hours: "Std.", expires: "Läuft ab", unknown: "Unbekannt",
        stream: "Logquelle", allStreams: "Alle Quellen", logLines: n => n + (n === 1 ? " Zeile" : " Zeilen"),
        cpu: "CPU-Auslastung", memory: "Speicherauslastung", restarts: "Neustarts", health: "Gesundheitsstatus", worker: "Build-Dienst",
        apps: "Freigegebene Apps", moreApps: "Die ersten 50 freigegebenen Apps werden angezeigt.",
        missedBackup: "Backup-Zeitfenster verpasst", nextBackup: "Nächstes Zeitfenster",
        steps: { test: "App online · Verbindung testen", verified: "Supabase erreichbar",
          deploying: "App wird aktualisiert", checking: "Verbindung wird geprüft", rechecking: "Datenbank wird erneut geprüft", review_address: "Supabase erreichbar · Anmeldeadresse prüfen", review_test: "Fehlgeschlagenen Test prüfen", redeploy: "App aktualisieren", wait: "Wird eingerichtet", review_service: "Datenbank prüfen", repair: "Verbindung aktualisieren" },
        limited:"Nur freigegebene Ressourcen", restoreTest:"Wiederherstellungstest",externalCopy:"Externe Kopie", otherStorage:"Speicherziel prüfen", untested:"Noch kein Nachweis", primary:"Hauptdomain", redirect:"Weiterleitung", checkFailed:"Prüfung fehlgeschlagen",
        details: "Details", back: "Alle Datenbanken", jobs: "Letzte Vorgänge", backups: "Backups",
        noJobs: "Noch keine Vorgänge.", noBackups: "Noch keine Backups.",
        capacitySuggestion: "Eine kleinere Datei passt auf diesen Server. Prüfe die Auswahl vor der Installation.",
        storageMissing: "Der ursprüngliche Datenspeicher fehlt.", storageUnknown: "Der Speicher konnte der Datenbank nicht eindeutig zugeordnet werden.",
        reviewBackups: "Prüfe den ursprünglichen Speicher oder teste ein passendes Backup vor der Wiederherstellung.", checkStorage: "Prüfe den ursprünglichen Speicher auf dem Server.",
        wrongVersion: "Andere Version"
      }
    };
    const statusLabels = {
      requested:["Waiting","Wartet"],downloading:["Downloading","Wird geladen"],verifying:["Verifying","Prüfung"],warming:["Starting","Startet"],degraded:["Unavailable","Nicht verfügbar"],
      "waiting-metrics":["Waiting for current server data","Wartet auf aktuelle Serverdaten"],
      "waiting-activation":["Checking capacity","Freie Kapazität wird geprüft"],
      "preparing-runtime":["Preparing software","Software wird vorbereitet"],downloaded:["Waiting for verification","Wartet auf Prüfung"],
      testing:["Testing","Wird getestet"],cleanup:["Finishing","Wird abgeschlossen"],retiring:["Stopping","Wird gestoppt"],
      preparing:["Preparing","Vorbereitung"],switching:["Switching","Wechsel läuft"],checking:["Checking","Prüfung läuft"],
      backup:["Backup","Sicherung"],restore:["Restore","Wiederherstellung"],"backup-verify":["Restore test","Wiederherstellungstest"],
      "connection-check":["Connection test","Verbindungstest"],start:["Start","Start"],stop:["Stop","Stopp"],
      active: ["Active", "Aktiv"], ready: ["Ready", "Bereit"], live: ["Live", "Live"], running: ["Running", "Läuft"],
      healthy: ["Healthy", "Gesund"], online: ["Online", "Online"], ok: ["OK", "OK"], issued: ["Issued", "Ausgestellt"],
      succeeded: ["Succeeded", "Erfolgreich"], failed: ["Failed", "Fehlgeschlagen"], error: ["Error", "Fehler"],
      cancelled: ["Cancelled", "Abgebrochen"], closed: ["Closed", "Geschlossen"], stopped: ["Stopped", "Gestoppt"],
      expired: ["Expired", "Abgelaufen"], pending: ["Pending", "Ausstehend"], queued: ["Queued", "Wartet"],
      building: ["Building", "Wird gebaut"], deploying: ["Deploying", "Wird ausgerollt"], draft: ["Draft", "Entwurf"],
      provisioning: ["Provisioning", "Wird bereitgestellt"], paused: ["Paused", "Pausiert"],
      unhealthy: ["Unhealthy", "Fehlerhaft"], offline: ["Offline", "Offline"],
      deletion_failed: ["Deletion failed", "Löschen fehlgeschlagen"]
    };
    const positive = ["active", "ready", "live", "running", "healthy", "online", "ok", "issued", "succeeded"];
    const negative = ["failed", "error", "unhealthy", "offline", "deletion_failed"];
    const title = document.getElementById("title");
    const badge = document.getElementById("badge");
    const body = document.getElementById("body");
    const notice = document.getElementById("status");
    let payload;
    let databaseList;
    let loading = false;
    const german = () => locale.toLowerCase().startsWith("de");
    const t = key => copy[german() ? "de" : "en"][key];

    function el(tag, text, className) {
      const node = document.createElement(tag);
      if (text != null) node.textContent = text;
      if (className) node.className = className;
      return node;
    }

    function stateLabel(value) {
      return Object.hasOwn(statusLabels, value) ? statusLabels[value][german() ? 1 : 0] : value || t("unknown");
    }

    function stateClass(value) {
      if (positive.includes(value)) return "positive";
      if (negative.includes(value)) return "negative";
      return "";
    }

    function pill(value) {
      return el("span", stateLabel(value), "tag " + stateClass(value));
    }

    function time(value) {
      const date = new Date(value ?? NaN);
      return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
    }

    function metric(label, value, state) {
      const tile = el("div", null, "tile " + stateClass(state));
      tile.append(el("span", label, "label"), el("strong", value, "value"));
      return tile;
    }

    function metrics(...tiles) {
      const grid = el("div", null, tiles.length === 3 ? "summary three" : "summary");
      grid.append(...tiles);
      body.append(grid);
    }

    function row(name, state, ...parts) {
      const item = el("li", null, "row");
      const main = el("div", null, "row-main");
      main.append(el("strong", name));
      const meta = el("div", null, "row-meta");
      meta.append(...parts.filter(part => part && part.textContent));
      if (meta.childNodes.length) main.append(meta);
      item.append(main);
      if (state) item.append(pill(state));
      return item;
    }

    function list(items, empty) {
      if (!items.length) {
        body.append(el("p", empty, "empty"));
        return;
      }
      const container = el("ul", null, "list");
      if (items.length > 6) {
        container.classList.add("scroll");
        container.tabIndex = 0;
        container.setAttribute("aria-label", title.textContent);
      }
      container.append(...items);
      body.append(container);
    }

    function button(label, click, primary = false) {
      const node = el("button", label, primary ? "primary" : "");
      node.type = "button";
      node.addEventListener("click", click);
      return node;
    }

    function errorLabel(code) {
      if (code === "LOGIN_REQUIRED") return t("login");
      if (code === "INSUFFICIENT_SCOPE") return t("forbidden");
      return t("error");
    }

    async function read(tool, args, remember) {
      if (loading) return;
      loading = true;
      notice.textContent = t("loading");
      body.setAttribute("aria-busy", "true");
      try {
        const response = await request("tools/call", { name: tool, arguments: args });
        if (response?.isError || !response?.structuredContent) {
          notice.textContent = errorLabel(response?.structuredContent?.code);
          return;
        }
        if (remember) databaseList = payload;
        payload = response.structuredContent;
        notice.textContent = "";
        render();
        title.focus();
      } catch {
        notice.textContent = t("error");
      } finally {
        loading = false;
        body.removeAttribute("aria-busy");
      }
    }

    function showProjects(value) {
      if (!Array.isArray(value.projects)) {
        metrics(metric(t("total"), value.total), metric(t("activeProduction"), value.active, "live"),
          metric(t("worker"), stateLabel(value.health?.worker), value.health?.worker),
          metric(t("health"), stateLabel(value.health?.status), value.health?.status));
        if (value.lastBuildFailed?.length) {
          body.append(el("h2", t("latestFailed"), "section-heading"));
          list(value.lastBuildFailed.map(project => row(project.name, "failed")), t("noProjects"));
        }
        return;
      }
      const { projects, offset = 0, total } = value;
      metrics(metric(t("total"), total), metric(t("liveOnPage"), projects.filter(project => project.activeDeploymentId).length, "live"));
      list(projects.map(project => row(project.name,
        project.activeDeploymentId ? "live" : project.status,
        el("span", project.githubRepositoryFullName, "subtle"),
        project.repositoryBranch && el("code", project.repositoryBranch),
        project.currentDeployment?.status === "failed" && el("span", t("latestFailed"), "subtle negative")
      )), t("noProjects"));
      if (offset > 0 || offset + projects.length < total) {
        const actions = el("div", null, "actions");
        if (offset > 0) actions.append(button(t("previous"), () => read("shelter_list_projects", { offset: Math.max(0, offset - 20), limit: Math.min(offset, 20) })));
        actions.append(el("span", projects.length ? t("projectRange")(offset + 1, offset + projects.length, total) : t("noProjects"), "subtle"));
        if (projects.length && offset + projects.length < total) actions.append(button(t("next"),
          () => read("shelter_list_projects", { offset: offset + projects.length, limit: 20 }), true));
        body.append(actions);
      }
    }

    function showDomains(value) {
      if (!Array.isArray(value.domains)) return;
      badge.textContent = value.domains.length;
      list(value.domains.map(domain => {
        const flags = [[t("routing"), stateLabel(domain.phase ?? domain.status)], [t("tls"), stateLabel(domain.tlsStatus)]];
        if (typeof domain.dnsReady === "boolean") flags.push([t("dns"), t(domain.dnsReady ? "yes" : "no")]);
        if (typeof domain.ownershipVerified === "boolean") flags.push([t("ownership"), t(domain.ownershipVerified ? "yes" : "no")]);
        if (domain.isPrimary) flags.push([t("primary"),t("yes")]);
        if (domain.redirectToDomainId) flags.push([t("redirect"),value.domains.find(d=>d.id===domain.redirectToDomainId)?.hostname || "…"]);
        const item = row(domain.hostname, domain.status, ...flags.map(([key, val]) => el("span", key + " · " + val, "subtle")));
        if (domain.records?.length) {
          const details = el("details", null, "records");
          const records = el("dl");
          for (const record of domain.records) {
            const field = el("dd");
            field.append(el("code", record.value));
            records.append(el("dt", record.type + " · " + record.name), field);
          }
          details.append(el("summary", t("records")), records);
          item.append(details);
        }
        return item;
      }), t("noDomains"));
    }

    function showPreviews(value) {
      metrics(metric(t("configured"), t(value.settings.enabled ? "enabled" : "disabled"), value.settings.enabled ? "active" : ""),
        metric(t("lifetime"), value.settings.ttlHours + " " + t("hours")));
      badge.textContent = value.previews.length;
      list(value.previews.map(preview => row("PR #" + preview.pullRequestNumber, preview.status,
        el("span", preview.hostname, "subtle"), preview.headSha && el("code", preview.headSha.slice(0, 7)),
        preview.expiresAt && el("time", t("expires") + " " + time(preview.expiresAt))
      )), t("noPreviews"));
    }

    function showLogs(value) {
      const runtime = Object.hasOwn(value, "sample");
      title.textContent = t(runtime ? "runtimeLogs" : "buildLogs");
      if (value.sample) {
        const sample = value.sample;
        metrics(metric(t("health"), stateLabel(sample.health_status ?? sample.runtime_status), sample.health_status ?? sample.runtime_status),
          metric(t("restarts"), sample.restart_count), metric(t("cpu"), sample.cpu_usage_percent.toFixed(1) + "%"),
          metric(t("memory"), sample.memory_usage_percent.toFixed(1) + "%"));
      } else if (value.status) {
        body.append(pill(value.status));
      }
      if (!value.logs.length) {
        body.append(el("p", t("noLogs"), "empty"));
        return;
      }
      const streams = [...new Set(value.logs.map(line => line.stream))];
      const filter = el("select");
      const all = el("option", t("allStreams"));
      all.value = "";
      filter.append(all);
      streams.forEach(stream => filter.append(el("option", stream)));
      const label = el("label", t("stream"), "filter");
      label.append(filter);
      if (streams.length > 1) body.append(label);
      const output = el("pre");
      output.tabIndex = 0;
      output.setAttribute("aria-label", title.textContent);
      const empty = el("p", t("noLogs"), "empty");
      body.append(output, empty);
      const update = () => {
        const lines = value.logs.filter(line => !filter.value || line.stream === filter.value);
        badge.textContent = t("logLines")(lines.length);
        badge.hidden = false;
        output.textContent = lines.map(line => [time(line.createdAt), line.stream, line.message].filter(Boolean).join("  ")).join("\n");
        output.hidden = !lines.length;
        empty.hidden = lines.length > 0;
      };
      filter.addEventListener("change", update);
      update();
    }

    function showDatabases(value) {
      if (value.limited || value.truncated || value.backupsTruncated) body.append(el("p",t("limited"),"subtle"));
      if (Array.isArray(value.instances)) {
        badge.textContent = value.instances.length;
        list(value.instances.map(instance => {
          const item = row(instance.name, instance.recheckAt ? t("steps").rechecking : instance.status, el("span", instance.apiHostname, "subtle"), el("code", instance.version));
          const detail = button(t("details"), () => read("shelter_get_supabase", { instanceId: instance.id }, true));
          detail.setAttribute("aria-label", t("details") + " · " + instance.name);
          item.append(detail);
          return item;
        }), t("noDatabases"));
        return;
      }
      if (databaseList) {
        const back = button(t("back"), () => {
          payload = databaseList;
          databaseList = undefined;
          render();
          title.focus();
        });
        const actions = el("div", null, "actions");
        actions.append(back);
        body.append(actions);
      }
      title.textContent = value.name || t("database");
      badge.textContent = value.recheckAt ? t("steps").rechecking : stateLabel(value.status);
      body.append(el("p", [value.apiHostname, value.version && t("version") + " " + value.version].filter(Boolean).join(" · "), "subtle"));
      if (value.storage) {
        body.append(el("p", t(value.storage.issue === "missing" ? "storageMissing" : "storageUnknown"), "negative"),
          el("p", t(value.storage.nextStep === "review_backups" ? "reviewBackups" : "checkStorage"), "subtle"));
      }
      if (value.connections?.length) {
        body.append(el("h2", t("apps"), "section-heading"));
        list(value.connections.map(link => row(link.projectName, t("steps")[link.nextStep],
          el("time", time(link.checkedAt)))), "");
        if (value.connectionsTruncated) body.append(el("p", t("moreApps"), "subtle"));
      }
      body.append(el("h2", t("jobs"), "section-heading"));
      list(value.jobs.map(job => row(stateLabel(job.operation?.kind || job.action), job.status, el("time", time(job.createdAt)))), t("noJobs"));
      body.append(el("h2", t("backups"), "section-heading"));
      if (value.schedule?.missedAt) {
        body.append(el("p", t("missedBackup") + " · " + time(value.schedule.missedAt), "negative"));
        if (value.schedule.nextAt)
          body.append(el("p", t("nextBackup") + " · " + time(value.schedule.nextAt), "subtle"));
      }
      list(value.backups.map(backup => {
        const check = backup.verification;
        const restoreFailed = check?.restoreError || check?.error === "BACKUP_VERIFY_FAILED";
        const uploadFailed = check?.uploadError || check?.error === "BACKUP_UPLOAD_FAILED";
        const restore = restoreFailed ? t("checkFailed") :
          check?.coverage && time(check.restoredAt) || t("untested");
        const external = uploadFailed ? t("checkFailed") : check?.offsiteAt && check.currentDestination !== true
          ? t("otherStorage") : time(check?.offsiteAt) || t("untested");
        const state = backup.status === "ready" && backup.compatible === false ? t("wrongVersion") : backup.status;
        return row(time(backup.createdAt) || t("database"), state, el("code",backup.version),
          el("span",t("restoreTest")+" · "+restore,"subtle"),el("span",t("externalCopy")+" · "+external,"subtle"),
          check?.coverage&&!restoreFailed&&el("span",t("backedUp"),"subtle"));
      }),t("noBackups"));
    }

    function showModels(value) {
      if (value.capacity && value.model) {
        const {model,capacity} = value;
        const size = n => (n/1024**3).toLocaleString(locale,{maximumFractionDigits:2})+" GiB";
        title.textContent = model.repository;
        badge.textContent = t(model.task);
        metrics(metric(t("download"),size(model.bytes)),metric("RAM",size(capacity.requiredMemory)),metric(t("required"),size(capacity.requiredDisk)));
        const advice=t("capacityAdvice");
        body.append(el("p",capacity.fits?t(capacity.serverBusy?"serverBusy":"fits"):Object.hasOwn(advice,capacity.reason)?advice[capacity.reason]:t("blocked"),"subtle"));
        if (value.suggestedForCapacity) body.append(el("p",t("capacitySuggestion"),"subtle"));
        list([row(model.file,null,el("code",model.revision.slice(0,10)),el("span",model.license))],t("noModels"));
        return;
      }
      badge.textContent = t("limited");
      list((value.models||[]).map(model=>{
        const info=model.active||model.desired;
        const stale=model.state==="ready" && (!model.checkedAt || Date.now()-Date.parse(model.checkedAt)>90000);
        const phase=model.job?.phase;
        const working=phase&&!["completed","failed","cancelled"].includes(phase);
        return row(info.repository, working?phase:stale?t("stale"):model.state,el("span",t(info.task)),
          el("span",t("apps")+" · "+model.bindings.length),el("code",info.revision.slice(0,10)),
          model.testedAt&&el("span",t("tested")+" · "+time(model.testedAt)),
          model.metrics?.p50!=null&&el("span","p50 · "+model.metrics.p50+" ms"),
          phase==="failed"&&el("span",t("checkFailed")),
          !stale&&model.state==="ready"&&phase==="failed"&&model.job.kind==="model-update"&&el("span",t("history")));
      }),t("noModels"));
    }

    function showDiagnosis(value) {
      if(value.primary)title.textContent=value.primary;
      const worker=value.workerOnline?"online":"offline";
      if(!value.runtimeAllowed)badge.textContent=t("limited");
      metrics(metric(t("worker"),stateLabel(worker),worker),metric(t("routing"),stateLabel(value.routeStatus),value.routeStatus),
        metric(t("health"),value.runtimeAllowed&&!value.stale?stateLabel(value.health):"—",value.stale?"":value.health));
      const advice=t("advice");
      body.append(el("p",Object.hasOwn(advice,value.nextStep)?advice[value.nextStep]:t("unknown"),"subtle"));
      if(value.runtimeAt&&value.runtimeAllowed)body.append(el("p",t("sampled")+" · "+time(value.runtimeAt),"subtle"));
      list([row(t("activeProduction"),value.currentDeploymentId?"ready":"pending",el("code",value.currentDeploymentId?.slice(-8))),
        row(t("version"),value.latestStatus,el("code",value.latestDeploymentId?.slice(-8)))],t("unknown"));
    }

    function showTraffic(value) {
      badge.textContent=value.range;
      if(!value.enabled){body.append(el("p",t("disabled"),"subtle"));return;}
      metrics(metric(t("pages"),String(value.successfulPageRequests??0)),
        metric(t("coverage"),(value.coverage??0).toLocaleString(locale,{style:"percent",maximumFractionDigits:1})),
        metric(t("prior"),value.previous??"—"));
      body.append(el("p",t("onlyTotals"),"subtle"));
      if(value.lastSampleAt)body.append(el("p",t("sampled")+" · "+time(value.lastSampleAt),"subtle"));
      if(value.previous==null || value.comparable==null)body.append(el("p",t("insufficient"),"subtle"));
      else body.append(el("p",t("compared")+" · "+value.comparable+" / "+value.previous,"subtle"));
    }

    const views = { models:showModels,diagnosis:showDiagnosis,traffic:showTraffic,projects: showProjects, domains: showDomains, previews: showPreviews, logs: showLogs, databases: showDatabases };

    function render() {
      title.textContent = t(kind);
      badge.textContent = "";
      body.replaceChildren();
      if (payload) views[kind](payload);
      else notice.textContent = t("loading");
      badge.hidden = !badge.textContent;
    }

    render();
    connectCard({
      name: "Shelter " + kind,
      onInput(args) {
        if ((kind === "domains" || kind === "previews") && typeof args?.hostname === "string") {
          const scope = document.getElementById("scope");
          scope.textContent = args.hostname;
          scope.hidden = !scope.textContent;
        }
      },
      onResult(result) {
        if (result?.isError || !result?.structuredContent) {
          payload = undefined;
          render();
          notice.textContent = errorLabel(result?.structuredContent?.code);
          return;
        }
        payload = result.structuredContent;
        databaseList = undefined;
        notice.textContent = "";
        render();
      },
      onContext: render,
      onError: () => { if (!payload) notice.textContent = t("error"); }
    });
  </script>
</body>
</html>`;
}
