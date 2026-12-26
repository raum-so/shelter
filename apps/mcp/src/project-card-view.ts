import { cardBridge, cardStyles } from "./card-template.js";

// Bundled with the stdio server and shared with the hosted MCP gateway.
export const projectCardHtml = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Shelter</title>
  <style>
${cardStyles}
    .steps { display: flex; gap: 8px; margin: 12px 0 0; padding: 0; list-style: none; font-size: .8rem; color: var(--muted) }
    .steps li { flex: 1; border-top: 1px solid var(--line); padding-top: 6px }
    .history { margin-top: 16px; border-top: 1px solid var(--line) }
    .history ol { list-style: none; padding: 0; margin: 4px 0 0 }
    .row time { margin-inline-start: auto }
  </style>
</head>
<body>
  <main class="card">
    <p class="brand"><span class="mark" aria-hidden="true">S</span> Shelter</p>
    <p id="message" role="status"></p>
    <article id="project" aria-labelledby="name" hidden>
      <header class="heading">
        <div><h1 id="name"></h1><p class="subtle" id="hostname"></p></div>
        <span class="tag" id="production"></span>
      </header>
      <div class="summary">
        <section class="tile" id="active" aria-labelledby="active-label">
          <p class="label" id="active-label"></p>
          <p class="status"></p>
          <p class="meta"><code hidden></code><time hidden></time></p>
        </section>
        <section class="tile" id="latest" aria-labelledby="latest-label">
          <p class="label" id="latest-label"></p>
          <p class="status"></p>
          <p class="meta"><code hidden></code><time hidden></time></p>
        </section>
      </div>
      <ol class="steps" id="steps" hidden></ol>
      <p class="note" id="note" hidden></p>
      <div class="actions" id="actions" hidden>
        <button class="primary" type="button" id="logs-button" aria-expanded="false" aria-controls="logs" hidden></button>
        <button type="button" id="compare-button" aria-expanded="false" aria-controls="compare" hidden></button>
      </div>
      <section class="panel" id="logs" aria-label="Build logs" hidden>
        <p id="log-status" role="status"></p>
        <pre id="log-text" tabindex="0" hidden></pre>
      </section>
      <section class="panel" id="compare" hidden>
        <p class="meta" id="commits"></p>
        <button type="button" id="github" hidden></button>
        <p class="subtle" id="compare-status" role="status"></p>
      </section>
      <details class="history" open>
        <summary id="history-label"></summary>
        <ol id="history"></ol>
      </details>
    </article>
  </main>
  <script>
${cardBridge}
    const translations = {
      en: {
        loading: "Loading project…", error: "Could not load the project.", login: "Connect Shelter to view this project.",
        production: "Production", activeLabel: "Active in production", latestLabel: "Latest attempt",
        live: "Live", inactive: "No active version", empty: "No deployments yet",
        ready: "Succeeded", failed: "Failed", cancelled: "Cancelled", building: "Building", preparing: "Preparing",
        queued: "Queued", checking: "Checking", switching: "Rolling out", unknown: "Unknown status",
        buildFailed: "Build failed", healthFailed: "Health check failed", activationFailed: "Rollout failed",
        timeout: "Timed out", source: "✓ Source loaded", build: "× Build failed", rollout: "– Rollout skipped",
        staysLive: "The active version is still serving production.", history: "Recent deployments",
        logs: "Build logs", logsLoading: "Loading build logs…", logsEmpty: "No build logs available.",
        logsError: "Could not load build logs. Reopen to retry.", compare: "Compare commits",
        github: "View comparison on GitHub", linkError: "Could not open GitHub.", since: "Since"
      },
      de: {
        loading: "Projekt wird geladen…", error: "Projekt konnte nicht geladen werden.", login: "Verbinde Shelter, um das Projekt zu sehen.",
        production: "Produktion", activeLabel: "Aktiv in Produktion", latestLabel: "Letzter Versuch",
        live: "Live", inactive: "Keine aktive Version", empty: "Noch keine Deployments",
        ready: "Erfolgreich", failed: "Fehlgeschlagen", cancelled: "Abgebrochen", building: "Wird gebaut",
        preparing: "Wird vorbereitet", queued: "Wartet", checking: "Wird geprüft", switching: "Wird ausgerollt",
        unknown: "Unbekannter Status", buildFailed: "Build fehlgeschlagen", healthFailed: "Healthcheck fehlgeschlagen",
        activationFailed: "Rollout fehlgeschlagen", timeout: "Zeitlimit erreicht", source: "✓ Quelle geladen",
        build: "× Build fehlgeschlagen", rollout: "– Rollout übersprungen",
        staysLive: "Die aktive Version läuft weiter.", history: "Letzte Deployments", logs: "Build-Logs",
        logsLoading: "Build-Logs werden geladen…", logsEmpty: "Keine Build-Logs verfügbar.",
        logsError: "Build-Logs konnten nicht geladen werden. Erneut öffnen zum Wiederholen.",
        compare: "Commits vergleichen", github: "Vergleich auf GitHub ansehen", linkError: "GitHub konnte nicht geöffnet werden.", since: "Seit"
      }
    };
    const byId = id => document.getElementById(id);
    let card;
    let logsLoaded = false;
    const t = key => {
      const language = translations[locale?.toLowerCase().startsWith("de") ? "de" : "en"];
      return Object.hasOwn(language, key) ? language[key] : undefined;
    };

    function timeLabel(value, since = false) {
      const date = new Date(value ?? NaN);
      if (Number.isNaN(date.getTime())) return "";
      const formatted = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date);
      return since ? t("since") + " " + formatted : formatted;
    }

    function statusLabel(row) {
      const failure = { build: "buildFailed", healthcheck: "healthFailed", activation: "activationFailed", timeout: "timeout" };
      if (row.status === "failed") return t(failure[row.failureKind] ?? "failed");
      return t(row.status) ?? t("unknown");
    }

    function setTile(id, label, status, row, tone, since = false) {
      const tile = byId(id);
      tile.className = "tile " + tone;
      byId(id + "-label").textContent = t(label);
      tile.querySelector(".status").textContent = status;
      const code = tile.querySelector("code");
      code.textContent = row?.commitSha?.slice(0, 7) ?? "";
      code.hidden = !code.textContent;
      const time = tile.querySelector("time");
      time.textContent = timeLabel((since ? row?.finishedAt : row?.createdAt) ?? row?.createdAt, since);
      time.hidden = !time.textContent;
    }

    function element(tag, text, className) {
      const node = document.createElement(tag);
      node.textContent = text;
      if (className) node.className = className;
      return node;
    }

    function render() {
      if (!card) return;
      const { active, activeDeploymentId, latest, deployments } = card;
      byId("message").hidden = true;
      byId("project").hidden = false;
      byId("name").textContent = card.name;
      byId("hostname").textContent = card.hostname === card.name ? "" : card.hostname ?? "";
      byId("production").textContent = t("production");
      setTile("active", "activeLabel", activeDeploymentId ? "● " + t("live") : t("inactive"), active,
        activeDeploymentId ? "positive" : "", true);
      setTile("latest", "latestLabel", latest ? statusLabel(latest) : t("empty"), latest,
        latest?.status === "failed" ? "negative" : latest?.status === "ready" ? "positive" : "");
      const buildFailed = latest?.status === "failed" && latest.failureKind === "build";
      byId("steps").hidden = !buildFailed;
      byId("steps").replaceChildren(element("li", t("source")), element("li", t("build"), "negative"), element("li", t("rollout")));
      byId("note").hidden = !(latest?.status === "failed" && activeDeploymentId && activeDeploymentId !== latest.id);
      byId("note").textContent = t("staysLive");
      byId("logs-button").textContent = t("logs");
      byId("logs-button").hidden = !latest;
      byId("logs").setAttribute("aria-label", t("logs"));
      byId("compare-button").textContent = t("compare");
      byId("compare-button").hidden = !active?.commitSha || !latest?.commitSha || active.commitSha === latest.commitSha;
      byId("actions").hidden = !latest;
      byId("history-label").textContent = t("history");
      const history = byId("history");
      history.replaceChildren();
      for (const row of deployments) {
        const serving = row.id === activeDeploymentId;
        const status = serving ? "● " + t("live") : statusLabel(row);
        const tone = serving ? "positive" : row.status === "failed" ? "negative" : "";
        const item = element("li", "", "row");
        item.append(element("strong", status, tone));
        if (row.commitSha) item.append(element("code", row.commitSha.slice(0, 7)));
        const duration = row.durationSeconds;
        if (typeof duration === "number" && duration >= 0) {
          item.append(element("span", duration >= 60 ? Math.floor(duration / 60) + " min " + Math.floor(duration) % 60 + " s" : duration + " s", "subtle"));
        }
        item.append(element("time", timeLabel(row.createdAt)));
        history.append(item);
      }
      if (!deployments.length) history.append(element("li", t("empty"), "subtle"));
    }

    function toolResult(result) {
      const data = result?.structuredContent;
      if (!data?.projectCard) {
        card = undefined;
        byId("message").hidden = false;
        byId("message").textContent = t(data?.code === "LOGIN_REQUIRED" ? "login" : "error");
        byId("project").hidden = true;
        return;
      }
      card = data.projectCard;
      logsLoaded = false;
      byId("log-status").textContent = "";
      byId("log-text").hidden = true;
      setExpanded("logs", false);
      setExpanded("compare", false);
      render();
    }

    function setExpanded(id, expanded) {
      byId(id + "-button").setAttribute("aria-expanded", String(expanded));
      byId(id).hidden = !expanded;
    }

    byId("logs-button").addEventListener("click", async () => {
      const expanded = byId("logs").hidden;
      setExpanded("logs", expanded);
      setExpanded("compare", false);
      if (!expanded || logsLoaded || !card?.latest) return;
      const current = card;
      byId("log-status").textContent = t("logsLoading");
      try {
        const reply = await request("tools/call", { name: "shelter_get_build_logs", arguments: { deploymentId: current.latest.id, limit: 20 } });
        if (current !== card) return;
        const logs = reply?.structuredContent?.logs;
        if (reply?.isError || !Array.isArray(logs)) throw new Error();
        byId("log-status").textContent = logs.length ? "" : t("logsEmpty");
        byId("log-text").textContent = logs.map(line => line.message).join("\n");
        byId("log-text").hidden = !logs.length;
        logsLoaded = true;
      } catch {
        if (current === card) byId("log-status").textContent = t("logsError");
      }
    });

    function compareUrl() {
      const base = card.active.commitSha;
      const head = card.latest.commitSha;
      const repo = card.repository;
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || repo.split("/").some(part => part === "." || part === "..")
          || !/^[a-f0-9]{7,40}$/i.test(base) || !/^[a-f0-9]{7,40}$/i.test(head)) return null;
      return "https://github.com/" + repo + "/compare/" + base + "..." + head;
    }

    byId("compare-button").addEventListener("click", () => {
      setExpanded("compare", byId("compare").hidden);
      setExpanded("logs", false);
      byId("commits").replaceChildren(element("code", card.active.commitSha.slice(0, 7)), " → ", element("code", card.latest.commitSha.slice(0, 7)));
      byId("github").hidden = !compareUrl();
      byId("github").textContent = t("github");
      byId("compare-status").textContent = "";
    });
    byId("github").addEventListener("click", async () => {
      const url = compareUrl();
      if (!url) return;
      try {
        const reply = await request("ui/open-link", { url });
        if (reply?.isError) throw new Error();
      } catch {
        byId("compare-status").textContent = t("linkError");
      }
    });

    byId("message").textContent = t("loading");
    connectCard({
      name: "Shelter project card",
      onResult: toolResult,
      onContext: render,
      onError: () => { if (!card) byId("message").textContent = t("error"); }
    });
  </script>
</body>
</html>`;
