import { describe, expect, it } from "vitest";
import { analyzeProjectFiles } from "../src/services/project-analysis.js";
import { appPublicKey, suggestAppKeys } from "../src/services/supabase-app-keys.js";
import {
  createSupabaseSecrets,
  rotateSupabaseKeys,
  type SupabaseSecrets,
} from "../src/services/supabase-template.js";

function analyze(framework: "next" | "vite", source: string, example = "") {
  const analysis = analyzeProjectFiles([
    {
      path: "package.json",
      content: JSON.stringify({
        scripts: { build: framework + " build" },
        dependencies: { [framework]: "latest" },
      }),
    },
    { path: "src/client.ts", content: source },
    { path: ".env.example", content: example },
  ]);
  const app = analysis.applications.find((a) => a.id === analysis.recommendedApplicationId);
  expect(app).toBeDefined();
  return app;
}

describe("Supabase app variable detection", () => {
  it("uses a full public pair found in the app even if older names are still configured", () => {
    const next = analyze(
      "next",
      "createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)",
      "SUPABASE_SERVICE_ROLE_KEY=\nSUPABASE_SECRET_KEY=",
    );
    expect(suggestAppKeys(next, null, ["SUPABASE_URL", "SUPABASE_ANON_KEY"])).toEqual({
      urlVariable: "NEXT_PUBLIC_SUPABASE_URL",
      keyVariable: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    });
  });

  it("combines a Vite reference and an example name, ignoring private and unrelated variables", () => {
    const vite = analyze(
      "vite",
      "export const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY",
      "VITE_SUPABASE_URL=\nVITE_SUPABASE_SERVICE_ROLE_KEY=\nVITE_PRIVATE_KEY=",
    );
    expect(suggestAppKeys(vite, null, ["VITE_SUPABASE_SECRET_KEY"])).toEqual({
      urlVariable: "VITE_SUPABASE_URL",
      keyVariable: "VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY",
    });
  });

  it("keeps a configured pair when source evidence is partial and never joins frameworks", () => {
    const partial = analyze("next", "", "NEXT_PUBLIC_SUPABASE_URL=\nVITE_SUPABASE_PUBLISHABLE_KEY=");
    expect(suggestAppKeys(partial, null, ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY"])).toEqual({
      urlVariable: "SUPABASE_URL",
      keyVariable: "SUPABASE_PUBLISHABLE_KEY",
    });
    expect(suggestAppKeys(partial, null, [])).toEqual({
      urlVariable: "NEXT_PUBLIC_SUPABASE_URL",
      keyVariable: "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    });
  });

  it("does not promote a privileged key when no analysis is available", () => {
    expect(suggestAppKeys(undefined, "next", ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY"])).toEqual({
      urlVariable: "NEXT_PUBLIC_SUPABASE_URL",
      keyVariable: "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    });
  });
});

describe("Supabase public credentials", () => {
  it("rotates both aliases as a pair and never selects a service credential for an app", () => {
    const secrets = createSupabaseSecrets();
    const before = { ...secrets };
    rotateSupabaseKeys(secrets);
    expect(secrets.publishableKey !== before.publishableKey).toBe(true);
    expect(secrets.gatewaySecretKey !== before.gatewaySecretKey).toBe(true);
    expect(secrets.anonKey !== before.anonKey).toBe(true);
    expect(secrets.databasePassword === before.databasePassword).toBe(true);
    for (const key of ["SUPABASE_PUBLISHABLE_KEY", "NUXT_PUBLIC_SUPABASE_PUBLISHABLE_DEFAULT_KEY"]) {
      expect(appPublicKey(secrets, key) === secrets.publishableKey).toBe(true);
    }
    for (const key of ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_ANON_KEY"]) {
      expect(appPublicKey(secrets, key) === secrets.anonKey).toBe(true);
    }
  });

  it("keeps existing JWT-only gateways compatible on key rotation", () => {
    const secrets: SupabaseSecrets = createSupabaseSecrets();
    delete secrets.gatewaySecretKey;
    expect(appPublicKey(secrets, "SUPABASE_PUBLISHABLE_KEY") === secrets.anonKey).toBe(true);
    delete secrets.publishableKey;
    rotateSupabaseKeys(secrets);
    expect(Boolean(secrets.publishableKey || secrets.gatewaySecretKey)).toBe(false);
    expect(appPublicKey(secrets, "SUPABASE_PUBLISHABLE_KEY") === secrets.anonKey).toBe(true);
  });
});
