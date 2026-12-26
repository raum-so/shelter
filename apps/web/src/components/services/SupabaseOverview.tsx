import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  AppWindow,
  CheckCircle2,
  Cloud,
  Database,
  Mail,
  ShieldCheck,
} from "lucide-react";
import { api } from "@/api/client";
import type {
  SupabaseConnection,
  SupabaseInstance,
} from "@/api/supabase-types";
import { useI18n } from "@/i18n";
import { formatRelative } from "@/utils/format";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { recoverySummary } from "./SupabaseBackups";
import { needsDatabaseStorage } from "@/lib/supabase-errors";
import { SupabaseActivity } from "./SupabaseActivity";

export function SupabaseOverview({
  instance,
  connections,
  connectionsReady,
  navigate,
}: {
  instance: SupabaseInstance;
  connections: SupabaseConnection[];
  connectionsReady: boolean;
  navigate: (tab: string) => void;
}) {
  const { t, locale } = useI18n();
  const policy = useQuery({
    queryKey: ["supabase-backup-policy", instance.id],
    queryFn: () => api.supabaseBackupPolicy(instance.id),
  });
  const { latest, external, tested } = recoverySummary(instance);
  const appReady =
    instance.status === "running" &&
    connectionsReady &&
    connections.length > 0 &&
    connections.every(
      (link) =>
        link.status === "ready" &&
        link.verification?.ok &&
        Date.parse(link.verification.checkedAt) >= Date.parse(link.updatedAt),
    );
  const needsAppUpdate = connections.some(link => link.status === "redeploy_required");
  const needsConnectionUpdate = connections.some(link => ["needs_update", "error"].includes(link.status));
  const waiting = connections.some(link => link.status === "pending");
  const failedTest = connections.some(link => link.status === "ready" && link.verification?.ok === false);
  function appGuidance() {
    if (!connectionsReady) return {
      detail: t("Connection status is unavailable.", "Der Verbindungsstatus ist nicht verfügbar."),
      label: t("View connections", "Verbindungen ansehen"),
    };
    if (!connections.length) return {
      detail: t("Connect your app to start using Supabase.", "Verbinde deine App, um Supabase zu nutzen."),
      label: t("Set up connection", "Verbindung einrichten"),
    };
    if (instance.status !== "running" || connections.some(link => link.status === "unavailable")) return {
      detail: t("Check the database status before updating your app.", "Prüfe den Datenbankstatus, bevor du die App aktualisierst."),
      label: t("View connections", "Verbindungen ansehen"),
    };
    if (needsConnectionUpdate) return {
      detail: t("Review the connection settings before deploying again.", "Prüfe vor der nächsten Veröffentlichung die Verbindungseinstellungen."),
      label: t("Update connection", "Verbindung aktualisieren"),
    };
    if (needsAppUpdate) return {
      detail: t("Your database is ready. Update your app once to activate the connection.", "Deine Datenbank ist bereit. Aktualisiere deine App einmal, um die Verbindung zu aktivieren."),
      label: t("Update app", "App aktualisieren"),
    };
    if (waiting) return {
      detail: t("Shelter is preparing the connection. You can leave this page.", "Shelter bereitet die Verbindung vor. Du kannst diese Seite schließen."),
      label: t("View progress", "Fortschritt ansehen"),
    };
    if (appReady) return {
      detail: t("All connected apps passed their last test.", "Alle verbundenen Apps haben den letzten Test bestanden."),
      label: t("Checked", "Geprüft"),
    };
    return {
      detail: failedTest
        ? t("The last test failed. Review the affected app and try again.", "Der letzte Test ist fehlgeschlagen. Prüfe die betroffene App und teste erneut.")
        : t("Check that your app can reach the database.", "Prüfe, ob deine App die Datenbank erreicht."),
      label: t("Test connection", "Verbindung testen"),
    };
  }
  const recent = (time: string | undefined, hours: number) => {
    const age = Date.now() - Date.parse(time ?? "");
    return age >= -30_000 && age <= hours * 60 * 60 * 1000;
  };
  const protectionReady =
    !latest?.verification?.error &&
    !external?.verification?.error &&
    external?.verification?.currentDestination === true &&
    recent(latest?.createdAt, 48) &&
    recent(external?.createdAt, 48) &&
    recent(external?.verification?.offsiteAt ?? undefined, 48) &&
    recent(tested?.verification?.restoredAt ?? undefined, 8 * 24);
  const rows = [
    {
      icon: Database,
      title: t("Database & API", "Datenbank & API"),
      detail:
        instance.status === "running"
          ? t(
              "Your database is running and ready for requests.",
              "Deine Datenbank läuft und kann Anfragen verarbeiten.",
            )
          : t(
              "Open the activity log to see the current operation.",
              "In den Aktivitäten siehst du den aktuellen Vorgang.",
            ),
      done: instance.status === "running",
      label:
        instance.status === "running"
          ? t("Running", "Läuft")
          : t("View activity", "Aktivitäten ansehen"),
      tab: "activity",
    },
    {
      icon: AppWindow,
      title: t("App connections", "App-Verbindungen"),
      ...appGuidance(),
      done: appReady,
      tab: "apps",
    },
    ...(instance.settings.smtp || instance.settings.smtpPending ? [{
      icon: Mail,
      title: t("Sign-in emails", "Anmelde-E-Mails"),
      pending: !!instance.settings.smtpPending,
      detail: instance.settings.smtpPending
        ? t("Applying sender settings.", "Die Absendereinstellungen werden übernommen.")
        : t("The sender is configured. Send a test email to check delivery.",
            "Der Absender ist eingerichtet. Prüfe die Zustellung mit einer Testmail."),
      done: !!instance.settings.smtp && !instance.settings.smtpPending,
      label: t("Configured","Eingerichtet"),
      tab: "settings",
    }] : []),
    {
      icon: ShieldCheck,
      title: t("Data protection", "Datensicherung"),
      detail: needsDatabaseStorage(instance.error)
        ? latest
          ? t("Test a compatible backup before restoring.", "Teste vor der Wiederherstellung ein passendes Backup.")
          : t("No compatible backup is listed. Check the original storage.", "Kein passendes Backup vorhanden. Prüfe den ursprünglichen Speicher.")
        : !latest
        ? t(
            "Create your first recovery point and choose a backup schedule.",
            "Erstelle den ersten Wiederherstellungspunkt und wähle einen Zeitplan.",
          )
        : protectionReady
          ? t("A recent backup, external copy and restore test are available.", "Aktuelles Backup, externe Kopie und Wiederherstellungstest sind vorhanden.")
          : latest.verification?.error
            ? t("The latest backup check failed. Review the recovery point.", "Die letzte Backup-Prüfung ist fehlgeschlagen. Prüfe den Wiederherstellungspunkt.")
            : t("Check the age of your backups, external copies and restore tests.", "Prüfe die Aktualität von Backups, externen Kopien und Wiederherstellungstests."),
      done: protectionReady,
      label: protectionReady
        ? t("Protected", "Abgesichert")
        : t("Review protection", "Absicherung prüfen"),
      tab: "backups",
    },
  ];
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.8fr)_minmax(16rem,1fr)]">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="flex flex-wrap items-center justify-between gap-2">
              {t("Service status", "Dienststatus")}
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="divide-y">
            {rows.map((row) => (
              <li
                key={row.tab}
                className="flex items-start gap-4 py-5 first:pt-0 last:pb-0"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-muted/40">
                  <row.icon className="size-4 text-muted-foreground" aria-hidden="true" />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-medium">{row.title}</h3>
                    {row.done && (
                      <span className="flex items-center gap-1.5 text-xs text-success">
                        <CheckCircle2 className="size-3.5" aria-hidden="true" />
                        {row.label}
                      </span>
                    )}
                  </div>
                  <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">
                    {row.detail}
                  </p>
                  {!row.done && !row.pending && (
                    <div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigate(row.tab)}
                      >
                        {row.label}
                        <ArrowRight data-icon="inline-end" />
                      </Button>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <div className="flex min-w-0 flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle>
              {t("Recovery at a glance", "Absicherung im Blick")}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <dl className="flex flex-col gap-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">{t("Last backup", "Letztes Backup")}</dt>
                <dd>{latest
                  ? <time dateTime={latest.createdAt} title={new Date(latest.createdAt).toLocaleString(locale)}>
                      {formatRelative(latest.createdAt, locale)}
                    </time>
                  : t("Not created yet", "Noch nicht erstellt")}</dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">
                  {t("Schedule", "Zeitplan")}
                </dt>
                <dd>
                  {policy.isPending ? (
                    <Skeleton className="h-4 w-16" />
                  ) : policy.isError ? (
                    t("Unavailable", "Nicht verfügbar")
                  ) : policy.data?.enabled ? (
                    t("Daily", "Täglich")
                  ) : (
                    t("Not enabled", "Nicht aktiviert")
                  )}
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">
                  {t("External copy", "Externe Kopie")}
                </dt>
                <dd>
                  {external
                    ? formatRelative(external.verification!.offsiteAt!, locale)
                    : t("Missing", "Fehlt")}
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">
                  {t("Restore test", "Wiederherstellungstest")}
                </dt>
                <dd>
                  {tested
                    ? formatRelative(tested.verification!.restoredAt!, locale)
                    : t("Not tested", "Nicht geprüft")}
                </dd>
              </div>
            </dl>
            <Button variant="outline" onClick={() => navigate("backups")}>
              <Cloud data-icon="inline-start" />
              {t("Manage backups", "Backups verwalten")}
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t("Connected apps", "Verbundene Apps")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {!connectionsReady ? (
              <p className="text-sm text-muted-foreground">
                {t("Status unavailable", "Status nicht verfügbar")}
              </p>
            ) : !connections.length ? (
              <p className="text-sm text-muted-foreground">
                {t(
                  "Connect an app to use this database.",
                  "Verbinde eine App mit dieser Datenbank.",
                )}
              </p>
            ) : (
              connections.map((link) => (
                <Link
                  key={link.projectId}
                  to={`/projects/${link.projectId}`}
                  className="flex items-center justify-between gap-3 text-sm hover:underline"
                >
                  <span className="truncate">{link.projectName}</span>
                  <ArrowRight
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </Link>
              ))
            )}
            <Button variant="outline" onClick={() => navigate("apps")}>
              <AppWindow data-icon="inline-start" />
              {t("Manage connections", "Verbindungen verwalten")}
            </Button>
          </CardContent>
        </Card>
      </div>
      <Card className="xl:col-span-2">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>{t("Recent activity", "Letzte Aktivitäten")}</CardTitle>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate("activity")}
          >
            {t("View all", "Alle ansehen")}
            <ArrowRight data-icon="inline-end" />
          </Button>
        </CardHeader>
        <CardContent>
          <SupabaseActivity jobs={instance.jobs} compact />
        </CardContent>
      </Card>
    </div>
  );
}
