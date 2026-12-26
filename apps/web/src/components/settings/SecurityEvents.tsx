import { useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import { useI18n } from "@/i18n";
import { formatDate } from "@/utils/format";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
export function SecurityEvents() {
  const { t, locale } = useI18n();
  const query = useQuery({
    queryKey: ["security-events"],
    queryFn: api.securityEvents,
    refetchInterval: 30_000,
  });
  function label(event: string) {
    if (event.startsWith("agent ")) {
      const [, id, ...operation] = event.split(" ");
      const declined = operation[0] === "declined";
      const code = declined ? operation.slice(1).join(" ") : operation.join(" ");
      const labels: Record<string, string> = {
        "POST /api/agents/plans": t("Action review", "Aktionsprüfung"),
        "POST /api/agents/plans/:id/execute": t("Action request", "Aktionsanfrage"),
        "POST /api/projects/analyze": t("Project analysis", "Projektanalyse"),
        deploy: t("Production deployment", "Produktionsdeployment"),
        cancel: t("Cancel deployment", "Deployment abbrechen"),
        rollback: t("Roll back deployment", "Deployment zurücksetzen"),
        create: t("Create project", "Projekt erstellen"),
        delete: t("Delete project", "Projekt löschen"),
        environment: t("Set variable", "Variable setzen"),
        "preview-settings": t("Preview settings", "Preview-Einstellungen"),
        "preview-close": t("Close preview", "Preview schließen"),
        "domain-add": t("Add domain", "Domain hinzufügen"),
        "domain-verify": t("Verify domain", "Domain prüfen"),
        "domain-remove": t("Remove domain", "Domain entfernen"),
        "supabase-create": t("Create database", "Datenbank erstellen"),
        "supabase-connect": t("Connect database", "Datenbank verbinden"),
        "supabase-start": t("Start database", "Datenbank starten"),
        "supabase-stop": t("Stop database", "Datenbank stoppen"),
        "supabase-backup": t("Back up database", "Datenbank sichern"),
        "supabase-verify": t("Test database recovery", "Wiederherstellung testen"),
        "supabase-copy": t("Copy backup to external storage", "Backup extern sichern"),
        "supabase-restore": t("Restore database", "Datenbank wiederherstellen"),
      };
      return t("Agent {id} · {operation}", "Agent {id} · {operation}", {
        id: id?.slice(-8) ?? "", operation: labels[code] ?? t("Agent action", "Agentenaktion"),
      });
    }
    if (event === "auth.login.failed")
      return t("Sign-in attempt failed", "Anmeldeversuch fehlgeschlagen");
    if (event === "auth.login") return t("Signed in", "Angemeldet");
    if (event.includes("/mfa/enable"))
      return t(
        "Two-factor authentication enabled",
        "Zwei-Faktor-Anmeldung aktiviert",
      );
    if (event.includes("/mfa/disable"))
      return t(
        "Two-factor authentication disabled",
        "Zwei-Faktor-Anmeldung deaktiviert",
      );
    if (event.includes("/mfa/setup"))
      return t(
        "Authenticator setup started",
        "Authenticator-Einrichtung gestartet",
      );
    if (event.includes("/auth/password"))
      return t("Password change", "Passwortänderung");
    if (event.includes("/auth/logout")) return t("Signed out", "Abgemeldet");
    if (event.includes("/supabase"))
      return t("Supabase operation", "Supabase-Vorgang");
    if (event.includes("/api-tokens"))
      return t("Personal API token changed", "Persönlicher API-Token geändert");
    return t(
      "Settings or project changed",
      "Einstellung oder Projekt geändert",
    );
  }
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>
          {t("Security activity", "Sicherheitsaktivitäten")}
        </CardTitle>
        <CardDescription>
          {t(
            "Recent sign-ins and administrator actions. Credentials and request contents are never included.",
            "Letzte Anmeldungen und Admin-Aktionen. Zugangsdaten und Anfrageinhalte werden nicht aufgenommen.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <Skeleton className="h-28" />
        ) : query.isError ? (
          <Button variant="outline" onClick={() => query.refetch()}>
            {t("Retry", "Erneut versuchen")}
          </Button>
        ) : !query.data.events.length ? (
          <p className="text-sm text-muted-foreground">
            {t(
              "New security events will appear here.",
              "Neue Sicherheitsereignisse erscheinen hier.",
            )}
          </p>
        ) : (
          <ol className="max-h-96 divide-y overflow-auto">
            {query.data.events.map((event, index) => (
              <li
                key={`${event.createdAt}-${index}`}
                className="flex flex-col items-start justify-between gap-2 py-3 first:pt-0 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <span className="text-sm font-medium">
                    {label(event.event)}
                  </span>
                  {event.event.startsWith("agent ") && event.resourceId && (
                    <code className="text-xs text-muted-foreground">{event.resourceId.slice(-8)}</code>
                  )}
                  <time
                    className="text-xs tabular-nums text-muted-foreground sm:mr-3"
                    dateTime={event.createdAt}
                  >
                    {formatDate(event.createdAt, locale)}
                  </time>
                </div>
                <Badge
                  variant={event.status >= 400 ? "destructive" : "outline"}
                >
                  {event.status >= 400
                    ? t("Unsuccessful", "Fehlgeschlagen")
                    : event.event.includes(" declined ") ? t("Declined", "Abgelehnt") : t("Accepted", "Angenommen")}
                </Badge>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
