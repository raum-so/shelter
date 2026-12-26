import { connectionStep, connectionBusy, connectionLabel } from "./connection-step";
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
  navigate: (tab: string, app?: string) => void;
}) {
  const { t, locale } = useI18n();
  const policy = useQuery({
    queryKey: ["supabase-backup-policy", instance.id],
    queryFn: () => api.supabaseBackupPolicy(instance.id),
    refetchInterval: 30_000,
  });
  const { latest, external, tested } = recoverySummary(instance);
  const affected = connections.find(connectionBusy) ??
    connections.find(link => connectionStep(link) !== "verified");
  const appReady = connectionsReady && !!connections.length && !affected;
  function appGuidance() {
    if (!connectionsReady) return {
      detail: t("Connection status is unavailable.", "Der Verbindungsstatus ist nicht verfügbar."),
      label: t("View connections", "Verbindungen ansehen"),
    };
    if (!affected) return { detail: "", label: "" };
    const progress = t("View progress", "Fortschritt ansehen");
    switch (connectionStep(affected)) {
      case "deploying": return { detail: t("Updating app", "App wird aktualisiert"), label: progress };
      case "checking": return { detail: t("Testing connection", "Verbindung wird geprüft"), pending: true, label: progress };
      case "wait": return { detail: t("Preparing the connection", "Verbindung wird vorbereitet"), label: progress };
      case "rechecking": return { detail: connectionLabel(affected, t), pending: true, label: progress };
      case "redeploy": return {
        detail: t("Your database is ready. Update your app once to activate the connection.", "Deine Datenbank ist bereit. Aktualisiere deine App einmal, um die Verbindung zu aktivieren."),
        label: t("Update app", "App aktualisieren"),
      };
      case "repair": return {
        detail: t("Review the saved settings before publishing again.", "Prüfe vor der nächsten Veröffentlichung die gespeicherten Einstellungen."),
        label: connectionLabel(affected, t),
      };
      case "review_address": return {
        detail: t("Supabase is reachable. Check where users return after signing in.", "Supabase ist erreichbar. Prüfe, wohin Nutzer nach der Anmeldung zurückkehren."),
        label: connectionLabel(affected, t),
      };
      case "review_test": return {
        detail: t("The app is live. The last connection test failed.", "Die App ist online. Der letzte Verbindungstest ist fehlgeschlagen."),
        label: connectionLabel(affected, t),
      };
      case "review_service": return {
        detail: t("Check the database before updating this app.", "Prüfe erst den Datenbankstatus."),
        label: t("View connections", "Verbindungen ansehen"),
      };
      default: return {
        detail: t("The app is live. Test whether it can reach Supabase.", "Die App ist online. Prüfe, ob sie Supabase erreicht."),
        label: t("Test connection", "Verbindung testen"),
      };
    }
  }
  const recent = (time: string | undefined, hours: number) => {
    const age = Date.now() - Date.parse(time ?? "");
    return age >= -30_000 && age <= hours * 60 * 60 * 1000;
  };
  const protectionReady = !needsDatabaseStorage(instance.error) && !policy.data?.missedAt &&
    !latest?.verification?.error &&
    !external?.verification?.error &&
    external?.verification?.currentDestination === true &&
    recent(latest?.createdAt, 48) &&
    recent(external?.createdAt, 48) &&
    recent(external?.verification?.offsiteAt ?? undefined, 48) &&
    recent(tested?.verification?.restoredAt ?? undefined, 8 * 24);
  const rows = [
    ...(instance.status !== "running" && !instance.recheckAt ? [{
      icon: Database,
      title: t("Database & API", "Datenbank & API"),
      detail: t("Open the activity log to see the last operation.", "In den Aktivitäten siehst du den letzten Vorgang."),
      label: t("View activity", "Aktivitäten ansehen"),
      tab: "activity",
      pending: false,
    }] : []),
    ...(instance.status === "running" && (!connectionsReady || affected) ? [{
      icon: AppWindow,
      title: t("App connections", "App-Verbindungen"),
      ...appGuidance(),
      tab: "apps",
    }] : []),
    ...(instance.settings.smtpPending ? [{
      icon: Mail,
      title: t("Sign-in emails", "Anmelde-E-Mails"),
      pending: true,
      detail: t("Applying sender settings.", "Die Absendereinstellungen werden übernommen."),
      label: t("View settings", "Einstellungen ansehen"),
      tab: "settings",
    }] : []),
    ...(!protectionReady && !instance.recheckAt ? [{
      icon: ShieldCheck,
      title: t("Data protection", "Datensicherung"),
      detail: needsDatabaseStorage(instance.error)
        ? latest
          ? t("Test a compatible backup before restoring.", "Teste vor der Wiederherstellung ein passendes Backup.")
          : t("No compatible backup is listed. Check the original storage.", "Kein passendes Backup vorhanden. Prüfe den ursprünglichen Speicher.")
        : policy.data?.missedAt
          ? t("A scheduled backup was missed. Review the next window.", "Ein geplantes Backup ist ausgefallen. Prüfe das nächste Zeitfenster.")
          : !latest
            ? t("Create your first recovery point and choose a backup schedule.", "Erstelle den ersten Wiederherstellungspunkt und wähle einen Zeitplan.")
            : latest.verification?.error
              ? t("The latest backup check failed. Review the recovery point.", "Die letzte Backup-Prüfung ist fehlgeschlagen. Prüfe den Wiederherstellungspunkt.")
              : t("Check the age of your backups, external copies and restore tests.", "Prüfe die Aktualität von Backups, externen Kopien und Wiederherstellungstests."),
      label: t("Review protection", "Absicherung prüfen"),
      tab: "backups",
      pending: false,
    }] : []),
  ];
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.8fr)_minmax(16rem,1fr)] xl:grid-rows-[auto_1fr]">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="flex flex-wrap items-center justify-between gap-2">
              {t("Next steps", "Nächste Schritte")}
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!rows.length && <p className="flex items-center gap-2 text-sm" role="status">
            {instance.recheckAt
              ? t("Wait for the automatic check before making changes.", "Warte vor Änderungen die automatische Prüfung ab.")
              : <><CheckCircle2 className="size-4 text-success" aria-hidden="true" />
                {t("No open tasks", "Keine offenen Aufgaben")}</>}
          </p>}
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
                    {row.tab === "apps" && connectionsReady && affected &&
                      <span className="max-w-full rounded-md bg-muted px-2 py-1 text-xs [overflow-wrap:anywhere]">{affected.projectName}</span>}
                  </div>
                  <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">
                    {row.detail}
                  </p>
                  {!row.pending && (
                    <div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => row.tab === "apps" && affected && connections.length > 1
                          ? navigate("apps", affected.projectId) : navigate(row.tab)}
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
      <div className="flex min-w-0 flex-col gap-6 xl:row-span-2">
        <Card>
          <CardHeader>
            <CardTitle>
              {t("Recovery at a glance", "Absicherung im Blick")}
              {protectionReady && <span className="ml-2 inline-flex items-center gap-1 text-xs text-success">
                <CheckCircle2 className="size-3.5" />{t("Protected", "Abgesichert")}
              </span>}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <dl className="flex flex-col gap-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">{t("Local backup", "Lokales Backup")}</dt>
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
                    ? <time dateTime={external.verification!.offsiteAt!} title={new Date(external.verification!.offsiteAt!).toLocaleString(locale)}>
                        {formatRelative(external.verification!.offsiteAt!, locale)}
                      </time>
                    : t("Missing", "Fehlt")}
                </dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">
                  {t("Restore test", "Wiederherstellungstest")}
                </dt>
                <dd>
                  {tested
                    ? <time dateTime={tested.verification!.restoredAt!} title={new Date(tested.verification!.restoredAt!).toLocaleString(locale)}>
                        {formatRelative(tested.verification!.restoredAt!, locale)}
                      </time>
                    : t("Not tested", "Nicht geprüft")}
                </dd>
              </div>
            </dl>
            {protectionReady && <Button variant="outline" onClick={() => navigate("backups")}>
              <Cloud data-icon="inline-start" />
              {t("Manage backups", "Backups verwalten")}
            </Button>}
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
                {t("No apps connected yet", "Noch keine App verbunden")}
              </p>
            ) : (
              connections.map((link) => (
                <Link
                  key={link.projectId}
                  to={`/projects/${link.projectId}`}
                  className="flex items-center justify-between gap-3 text-sm hover:underline"
                >
                  <span className="grid min-w-0 gap-1">
                    <span className="truncate">{link.projectName}</span>
                    <span className="text-xs text-muted-foreground">{connectionLabel(link, t)}</span>
                  </span>
                  <ArrowRight
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </Link>
              ))
            )}
            {appReady && <Button variant="outline" onClick={() => navigate("apps")}>
              <AppWindow data-icon="inline-start" />
              {t("Manage connections", "Verbindungen verwalten")}
            </Button>}
          </CardContent>
        </Card>
      </div>
      <Card className="xl:col-start-1 xl:row-start-2">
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
