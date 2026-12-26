import { MemoryRouter, Routes, Route } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider, LOCALE_STORAGE_KEY } from "../i18n";
import type { SupabaseInstance } from "../api/supabase-types";
import { SupabaseInstancePage } from "./SupabaseInstancePage";

afterEach(() => vi.unstubAllGlobals());
function panel(initial: Partial<SupabaseInstance> = {}, tab = "overview") {
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => (key === LOCALE_STORAGE_KEY ? "de" : null),
    },
    navigator: { language: "de", languages: ["de"] },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const instance: SupabaseInstance = {
    id: "sb_" + "a".repeat(32),
    name: "<script>untrusted()</script>",
    version: "self-hosted/v0.8.3",
    apiUrl: "https://api.example.com",
    studioUrl: "https://studio.example.com",
    status: "provisioning",
    databasePort: null,
    error: null,
    createdAt: new Date().toISOString(),
    settings: { siteUrl: "https://app.example.com", redirectUrls: [] },
    jobs: [{ id: "sbj_a", action: "backup", status: "running", error: null }],
    backups: [],
    ...initial,
  };
  client.setQueryData(["supabase", instance.id], { instance });
  try {
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/services/${instance.id}?tab=${tab}`]}>
          <I18nProvider>
            <Routes>
              <Route path="/services/:id" element={<SupabaseInstancePage />} />
            </Routes>
          </I18nProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  } finally {
    client.clear();
  }
}
it("keeps lifecycle actions disabled while a persisted job runs and renders untrusted names as text", () => {
  const html = panel();
  expect(html).toContain("&lt;script&gt;untrusted()&lt;/script&gt;");
  expect(html).not.toContain("<script>untrusted()");
  for (const label of ["Starten / erneut versuchen"]) {
    const index = html.indexOf(label);
    expect(index).toBeGreaterThan(0);
    expect(html.slice(html.lastIndexOf("<button", index), html.indexOf("</button>", index))).toContain(
      'disabled=""',
    );
  }
  expect(html).toContain("Absicherung prüfen");
  expect(html).not.toContain("Studio öffnen");
  expect(html).toContain("Übersicht");
  expect(html).toContain("Einstellungen");
});

it("directs a database without its original files to compatible recovery points", () => {
  const instance = {
    status: "error" as const,
    jobs: [],
    error: "SUPABASE_DATA_MISSING",
    backups: [
      {
        id: "sbb_test",
        version: "self-hosted/v0.8.3",
        sizeBytes: 422,
        status: "ready",
        createdAt: new Date().toISOString(),
      },
    ],
  };
  const page = panel(instance);
  expect(page).toContain("ursprünglichen Speicher");
  expect(page).toContain("Backups prüfen");
  expect(page).not.toContain("Starten / erneut versuchen");
  const backups = panel(instance, "backups");
  expect(backups).toContain("Start erneut versuchen");
  const index = backups.indexOf("Backup erstellen");
  expect(index).toBeGreaterThan(0);
  expect(backups.slice(backups.lastIndexOf("<button", index), index)).toContain('disabled=""');
  expect(panel({ ...instance, backups: [] })).not.toContain("Backups prüfen");
  const incompatible = { ...instance, version: "self-hosted/v0.8.4" };
  expect(panel(incompatible)).not.toContain("Backups prüfen");
  const old = panel(incompatible, "backups");
  expect(old).toContain("Andere Version");
  expect(old).toContain("Dieses Backup benötigt Version");
  for (const action of ["Wiederherstellung testen", "Wiederherstellen"]) {
    const location = old.indexOf(action);
    expect(location).toBeGreaterThan(0);
    expect(old.slice(old.lastIndexOf("<button", location), location)).toContain('disabled=""');
  }
});

it("separates evidence of a restored backup from its external copy", () => {
  const now = new Date().toISOString();
  const review = (error: string) =>
    panel(
      {
        jobs: [],
        status: "running",
        backups: [
          {
            id: "sbb_test",
            version: "self-hosted/v0.8.3",
            sizeBytes: 422,
            status: "ready",
            createdAt: now,
            verification: {
              error, checkedAt: now, restoredAt: now, offsiteAt: now,
              coverage: "database-auth-storage", currentDestination: true,
            },
          },
        ],
      },
      "backups",
    );
  const upload = review("BACKUP_UPLOAD_FAILED");
  expect(upload).toContain("Wiederherstellung getestet");
  expect(upload).toContain("Externe Kopie fehlgeschlagen");
  expect(upload).not.toContain("Externe Kopie geprüft");
  const restore = review("BACKUP_VERIFY_FAILED");
  expect(restore).toContain("Externe Kopie geprüft");
  expect(restore).toContain("Wiederherstellungstest fehlgeschlagen");
  expect(restore).not.toContain("Wiederherstellung getestet");
});

it("asks to check legacy timestamps before reporting a verified copy or restore test", () => {
  const now = new Date().toISOString();
  const result = panel(
    {
      status: "running",
      jobs: [],
      backups: [{
        id: "sbb_legacy",
        version: "self-hosted/v0.8.3",
        sizeBytes: 422,
        status: "ready",
        createdAt: now,
        verification: { error: null, checkedAt: now, restoredAt: now, offsiteAt: now },
      }],
    },
    "backups",
  );
  expect(result).toContain("Noch nicht gemessen");
  expect(result).toContain("Keine geprüfte Kopie am aktuellen Speicherziel");
  expect(result).toContain("Wiederherstellung erneut testen");
  expect(result).not.toContain("Externe Kopie geprüft");
  expect(result).not.toContain("Wiederherstellung getestet");
});
