import type { ProjectApplicationAnalysis } from "./project-analysis.js";
import type { SupabaseSecrets } from "./supabase-template.js";

const prefixes = ["NEXT_PUBLIC_", "VITE_", "REACT_APP_", "PUBLIC_", "NUXT_PUBLIC_", ""] as const;
const publicKeyNames = [
  "SUPABASE_ANON_KEY",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_PUBLISHABLE_DEFAULT_KEY",
] as const;

export function appPublicKey(secrets: SupabaseSecrets, variable: string): string {
  // Existing installations may only have the legacy client JWT. Never substitute
  // a service credential for an app key, regardless of the user-supplied name.
  if (
    secrets.publishableKey &&
    secrets.gatewaySecretKey &&
    /(?:^|_)SUPABASE_PUBLISHABLE_(?:DEFAULT_)?KEY$/.test(variable)
  ) {
    return secrets.publishableKey;
  }
  return secrets.anonKey;
}

function defaultPrefix(app: ProjectApplicationAnalysis | undefined, runtime?: string | null) {
  if (app?.framework === "next" || runtime === "next") return "NEXT_PUBLIC_";
  if (
    app?.framework === "vite" ||
    (app?.framework === "react" &&
      Array.isArray(app.evidence) &&
      app.evidence.some((value) => typeof value === "string" && value.includes("Vite")))
  )
    return "VITE_";
  if (app?.framework === "react") return "REACT_APP_";
  if (app?.framework === "astro") return "PUBLIC_";
  return "";
}

export function suggestAppKeys(
  app: ProjectApplicationAnalysis | undefined,
  runtime: string | null | undefined,
  configured: string[],
) {
  const preferred = defaultPrefix(app, runtime);
  const known = new Set(configured);
  const observed = new Set(Array.isArray(app?.environmentKeys) ? app.environmentKeys : []);
  // Only rank fixed public pairs. An untrusted manifest must not choose arbitrary
  // keys, join two frameworks or suggest overwriting a service-role variable.
  const candidates = prefixes.flatMap((prefix) =>
    publicKeyNames.map((name) => {
      const urlVariable = prefix + "SUPABASE_URL";
      const keyVariable = prefix + name;
      const matches = (keys: Set<string>) => Number(keys.has(urlVariable)) + Number(keys.has(keyVariable));
      return {
        urlVariable,
        keyVariable,
        detected: matches(observed),
        configured: matches(known),
        preferred: Number(prefix === preferred),
      };
    }),
  );
  const [best] = candidates.sort(
    (a, b) =>
      Number(b.detected === 2) - Number(a.detected === 2) ||
      Number(b.configured === 2) - Number(a.configured === 2) ||
      b.detected - a.detected ||
      b.configured - a.configured ||
      b.preferred - a.preferred,
  );
  return { urlVariable: best!.urlVariable, keyVariable: best!.keyVariable };
}
