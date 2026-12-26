import type { SupabaseConnection } from "@/api/supabase-types";
import type { Translate } from "@/i18n";

export type ConnectionStep = NonNullable<SupabaseConnection["nextStep"]>;

export function connectionStep(link: SupabaseConnection): ConnectionStep {
  if (link.nextStep) return link.nextStep;
  // Cached responses from the previous panel can survive an upgrade.
  const phase = link.delivery?.phase;
  if (phase === "checking" || phase === "deploying") return phase;
  if (phase === "preparing" || link.status === "pending") return "wait";
  if (link.status === "unavailable") return "review_service";
  if (link.status === "redeploy_required" ||
      (link.status === "needs_update" && link.errorCode === "KEYS_CHANGED")) return "redeploy";
  if (link.status !== "ready") return "repair";
  if (!link.verification || Date.parse(link.verification.checkedAt) < Date.parse(link.updatedAt)) return "test";
  if (!link.verification.ok) return "review_test";
  return link.suggestedSiteUrl ? "review_address" : "verified";
}

export function connectionBusy(link: SupabaseConnection) {
  return ["checking", "deploying", "wait", "rechecking"].includes(connectionStep(link));
}

export function connectionLabel(link: SupabaseConnection, t: Translate) {
  switch (connectionStep(link)) {
    case "wait": return t("Connecting", "Wird verbunden");
    case "deploying": return t("Updating app", "App wird aktualisiert");
    case "checking": return t("Testing", "Wird geprüft");
    case "rechecking": return t("Rechecking database", "Datenbank wird erneut geprüft");
    case "review_service": return t("Check database", "Datenbank prüfen");
    case "redeploy": return t("Update app", "App aktualisieren");
    case "repair": return t("Review connection", "Verbindung prüfen");
    case "review_address": return t("Review address", "Adresse prüfen");
    case "test": return t("Check connection", "Verbindung prüfen");
    case "review_test": return t("Retry test", "Erneut testen");
    case "verified": return t("Supabase reachable", "Supabase erreichbar");
  }
}
