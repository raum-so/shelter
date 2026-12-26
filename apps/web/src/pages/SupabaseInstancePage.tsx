import { useExpertMode } from '@/components/ExpertMode';
import { SectionTabs } from '@/components/SectionTabs';
import { WorkspaceIcon } from "@/components/WorkspaceIcon";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ExternalLink,
  Activity,
} from "lucide-react";
import { api } from "@/api/client";
import type { SupabaseInstance } from "@/api/supabase-types";
import { useI18n } from "@/i18n";
import { PageIntro, StatusBadge } from "@/components/ui";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { SupabaseImport } from "@/components/services/SupabaseImport";
import { SupabaseOverview } from "@/components/services/SupabaseOverview";
import { SupabaseConnections } from "@/components/services/SupabaseConnections";
import { SupabaseFunctions } from "@/components/services/SupabaseFunctions";
import { BackupImpact, SupabaseBackups } from "@/components/services/SupabaseBackups";
import {
  SupabaseActivity,
  operationLabel,
  operationPhase,
} from "@/components/services/SupabaseActivity";
import { SupabaseCredentials } from "@/components/services/SupabaseCredentials";
import { SupabaseSmtpSettings } from "@/components/settings/SupabaseSmtpSettings";
import {
  supabaseErrorMessage,
  supabaseOperationError,
  needsDatabaseStorage,
} from "@/lib/supabase-errors";

export function SupabaseStatus({ instance }: { instance: SupabaseInstance }) {
  const { t } = useI18n();
  if (instance.recheckAt) return <StatusBadge status="checking" label={t("Rechecking", "Erneute Prüfung")} />;
  const labels = {
    queued: t("Waiting", "Wartet"),
    provisioning: t("Working", "Vorgang läuft"),
    running: t("Running", "Läuft"),
    stopped: t("Paused", "Pausiert"),
    error: t("Needs attention", "Prüfung erforderlich"),
    archived: t("Archived", "Archiviert"),
  };
  return (
    <StatusBadge status={instance.status} label={labels[instance.status]} />
  );
}
export function SupabaseInstancePage() {
  const { id = "" } = useParams();
  return <InstanceWorkspace key={id} id={id} />;
}

function InstanceWorkspace({ id }: { id: string }) {
  const { t, locale } = useI18n(),
    client = useQueryClient();
  const [search, setSearch] = useSearchParams();
  const { expert } = useExpertMode();
  const tabs = [
    { id: "overview", label: t("Overview", "Übersicht"),
      guide: t("Check if your database is ready, which apps use it and when it was last backed up.", "Prüfe, ob die Datenbank bereit ist, welche Apps sie nutzen und wann sie zuletzt gesichert wurde."),
      help: t("Supabase stores your app’s data and manages sign-ins. Studio lets you open the tables and manage accounts.", "Supabase speichert die Daten deiner App und verwaltet Anmeldungen. In Studio kannst du Tabellen öffnen und Konten verwalten.") },
    { id: "apps", label: t("Apps", "Apps"),
      guide: t("Choose an app to connect. Review what will change before updating the app.", "Wähle die App, die auf diese Datenbank zugreifen soll. Prüfe die Änderungen vor der Aktualisierung."),
      help: t("Connecting saves the database address and access key for the next publication. Updating also publishes a new app version.", "Verbinden speichert Adresse und Schlüssel für die nächste Veröffentlichung. Aktualisieren veröffentlicht zusätzlich eine neue App-Version.") },
    { id: "functions", label: t("Edge Functions", "Funktionen"),
      guide: t("Write and test small tasks for your app, such as sending a welcome email.", "Erstelle und teste kleine Aufgaben für deine App, etwa den Versand einer Begrüßungsmail."),
      help: t("An Edge Function is code that runs on your server when called. Keep private keys on the server.", "Eine Edge Function ist Code, der bei einem Aufruf auf deinem Server läuft. Private Schlüssel gehören nur auf den Server.") },
    { id: "backups", label: t("Backups", "Sicherungen"),
      guide: t("Save a copy of your data, check whether it can be restored or schedule automatic backups.", "Sichere deine Daten, teste die Wiederherstellung oder plane automatische Sicherungen."),
      help: t("A test checks a separate copy. Restoring replaces the current data with the selected backup.", "Ein Test prüft eine getrennte Kopie. Eine Wiederherstellung ersetzt die aktuellen Daten durch den gewählten Stand.") },
    { id: "settings", label: t("Settings", "Einstellungen"),
      guide: t("Set up sign-in emails, review a data import and manage access to this database.", "Richte Anmelde-E-Mails ein, prüfe einen Datenimport und verwalte den Zugang zur Datenbank.") },
    { id: "activity", label: t("Activity", "Aktivitäten"),
      guide: t("See which tasks finished, which are still running and where something went wrong.", "Hier siehst du, was erledigt ist, welche Aufgaben noch laufen und wo etwas schiefging.") },
  ] as const;
  const currentTab = tabs.find(item => item.id === search.get("tab")) ?? tabs[0];
  const tab = currentTab.id;
  const query = useQuery({
    queryKey: ["supabase", id],
    queryFn: () => api.supabaseInstance(id),
    enabled: !!id,
    refetchInterval: 4000,
  });
  const connections = useQuery({
    queryKey: ["supabase-connections"],
    queryFn: ({ signal }) => api.supabaseConnections(signal),
    refetchInterval: 6000,
  });
  const [confirmation, setConfirmation] = useState(""),
    [pending, setPending] = useState<{
      action: string;
      backupId?: string;
    } | null>(null);

  const action = useMutation({
    mutationFn: (input: {
      action: string;
      backupId?: string;
      confirmation?: string;
    }) => api.supabaseAction(id, input),
    onSuccess: () => {
      setPending(null);
      setConfirmation("");
      void client.invalidateQueries({ queryKey: ["supabase"] });
    },
  });
  if (query.isPending) return <Skeleton className="h-80" />;
  if (query.isError || !query.data)
    return (
      <Alert variant="destructive">
        <AlertTitle>
          {t(
            "Instance could not be loaded",
            "Instanz konnte nicht geladen werden",
          )}
        </AlertTitle>
        <AlertDescription>
          <Button variant="outline" onClick={() => query.refetch()}>
            {t("Try again", "Erneut versuchen")}
          </Button>
          <Link to="/services">
            {t("Back to services", "Zurück zu den Diensten")}
          </Link>
        </AlertDescription>
      </Alert>
    );
  const instance = query.data.instance,
    current = instance.jobs.find((job) =>
      ["queued", "running"].includes(job.status),
    ),
    busy = action.isPending || !!current;
  const canRecover = needsDatabaseStorage(instance.error) &&
    instance.backups.some((backup) => backup.status === "ready" && backup.version === instance.version);
  const links =
    connections.data?.connections.filter(
      (link) => link.instanceId === instance.id,
    ) ?? [];
  const apps = connections.isSuccess ? links.map(link => link.projectName) : undefined;
  const firstApp = connections.isSuccess && !links.length && instance.status === "running";
  const openApps = (projectId?: string) => {
    if (projectId) setSearch({ tab: "apps", app: projectId });
    else setSearch(firstApp ? { tab: "apps", connect: "1" } : { tab: "apps" });
  };
  const ask = (operation: string, backupId?: string) => {
    action.reset();
    setConfirmation("");
    setPending({ action: operation, ...(backupId ? { backupId } : {}) });
  };
  const needsName =
    pending && ["restore", "archive", "rotate-keys"].includes(pending.action);
  const chosenBackup = instance.backups.find(
    (backup) => backup.id === pending?.backupId,
  );
  const dialogTitle =
    pending?.action === "restore"
      ? t("Restore this recovery point?", "Diesen Stand wiederherstellen?")
      : pending?.action === "archive"
        ? t("Archive this instance?", "Diese Instanz archivieren?")
        : pending?.action === "rotate-keys"
          ? t("Renew API keys?", "API-Schlüssel erneuern?")
          : pending?.action === "stop"
            ? t("Pause this instance?", "Diese Instanz pausieren?")
            : pending?.action === "backup"
              ? t("Create a backup?", "Backup erstellen?")
              : t("Renew the Studio password?", "Studio-Passwort erneuern?");
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageIntro
        mark={<WorkspaceIcon name="database" className="size-11 sm:size-13" />}
        eyebrow={<Link to="/services" className="inline-flex items-center gap-1.5 hover:text-foreground"><ArrowLeft className="size-3.5" aria-hidden="true" />{t("Services", "Dienste")}</Link>}
        title={instance.name}
        help={'help' in currentTab ? currentTab.help : undefined}
        description={<>{currentTab.guide}
          {expert && <span className="mt-1 block font-mono text-xs">{new URL(instance.apiUrl).hostname}</span>}
        </>}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <SupabaseStatus instance={instance} />
            {firstApp && tab !== "apps" && (
              <Button onClick={() => openApps()} disabled={busy}>{t("Connect app", "App verbinden")}</Button>
            )}
            {instance.recheckAt ? <Spinner /> : instance.status === "running" ? (
              <Button asChild variant={firstApp || tab === "apps" ? "outline" : "default"}>
                <Link
                  to={`/studio/${instance.id}/launch`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("Open Studio", "Studio öffnen")}
                  <ExternalLink data-icon="inline-end" />
                </Link>
              </Button>
            ) : canRecover && tab !== "backups" ? (
              <Button disabled={busy} onClick={() => setSearch({ tab: "backups" })}>
                {t("Review backups", "Backups prüfen")}
              </Button>
            ) : (
              <Button
                disabled={busy}
                onClick={() => action.mutate({ action: "start" })}
              >
                {busy && <Spinner />}
                {needsDatabaseStorage(instance.error)
                  ? t("Retry start", "Start erneut versuchen")
                  : t("Start / retry", "Starten / erneut versuchen")}
              </Button>
            )}
          </div>
        }
      />
      {action.error && !pending && (
        <Alert variant="destructive">
          <AlertDescription>
            {supabaseErrorMessage(action.error, t)}
          </AlertDescription>
        </Alert>
      )}
      {current && !(current.operation?.kind === "connection-check" && (tab === "apps" || tab === "overview")) && (
        <Alert>
          <Spinner />
          <AlertTitle>{operationLabel(current, t)}</AlertTitle>
          <AlertDescription>
            <span role="status">{operationPhase(current, t)}</span>
          </AlertDescription>
        </Alert>
      )}
      {instance.recheckAt ? (
        <Alert role="status">
          <AlertTitle>{t("Database status temporarily unknown", "Datenbankstatus vorübergehend unklar")}</AlertTitle>
          <AlertDescription>
            {t("Access is paused. Shelter checks the services and storage automatically. No restart is needed.",
               "Der Zugriff pausiert. Shelter prüft Dienste und Speicher automatisch. Du musst nichts neu starten.")}
            {" "}{t("Next check from", "Nächste Prüfung ab")}{" "}
            <time dateTime={instance.recheckAt}>{new Date(instance.recheckAt).toLocaleTimeString(locale)}</time>
          </AlertDescription>
        </Alert>
      ) : instance.error && (
        <Alert variant="destructive">
          <AlertTitle>
            {t(
              "This instance needs attention",
              "Diese Instanz benötigt Aufmerksamkeit",
            )}
          </AlertTitle>
          <AlertDescription>
            {supabaseOperationError(instance.error, t)}
          </AlertDescription>
        </Alert>
      )}
      <Tabs
        value={tab}
        onValueChange={(value) => setSearch({ tab: value })}
        className="gap-6"
      >
        <SectionTabs label={t("Database sections", "Datenbankbereiche")} items={tabs}
          selected={tab} onSelect={value => setSearch({ tab: value })} />
        <TabsContent value="overview">
          <SupabaseOverview instance={instance} connections={links} connectionsReady={connections.isSuccess} navigate={(tab, app) => tab === "apps" ? openApps(app) : setSearch({ tab })} />
        </TabsContent>
        <TabsContent value="apps">
          <Card>
            <CardContent>
              <SupabaseConnections instance={instance} startOpen={firstApp && search.get("connect") === "1"}
                focusApp={search.get("app")} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent
          value="functions"
          forceMount
          className="data-[state=inactive]:hidden"
        >
          <Card>
            <CardContent>
              <SupabaseFunctions
                key={instance.id}
                instance={instance}
                busy={busy}
                active={tab === "functions"}
              />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="backups">
          <SupabaseBackups instance={instance} apps={apps} busy={busy || !!instance.recheckAt} onAction={ask} />
        </TabsContent>
        <TabsContent value="settings" className="flex max-w-5xl flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>{t("Email delivery", "E-Mail-Versand")}</CardTitle>
              <CardDescription>
                {t(
                  "Email for sign-up, password resets and invitations.",
                  "E-Mails für Registrierung, Passwort-Resets und Einladungen.",
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <SupabaseSmtpSettings
                key={JSON.stringify(instance.settings)}
                instance={instance}
                busy={busy}
              />
            </CardContent>
          </Card>
          <SupabaseImport instance={instance} busy={busy} key={instance.id}/>
          <Card>
            <CardHeader>
              <CardTitle>
                {t("Connection and access", "Verbindung und Zugang")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <SupabaseCredentials
                key={instance.id}
                id={instance.id}
                busy={busy}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>
                {t("Instance controls", "Instanz verwalten")}
              </CardTitle>
              <CardDescription>
                {t(
                  "Changes here can interrupt connected applications.",
                  "Änderungen hier können verbundene Anwendungen unterbrechen.",
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="divide-y">
                <div className="flex flex-col gap-3 pb-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="text-sm font-medium">{t("Instance availability", "Verfügbarkeit der Instanz")}</h3>
                    <p className="text-sm text-muted-foreground">{t("Pausing keeps your data. Connected apps are unavailable until you restart.", "Beim Pausieren bleiben deine Daten erhalten. Verbundene Apps sind bis zum Neustart nicht erreichbar.")}</p>
                  </div>
                  {instance.status === "running" || instance.recheckAt ? (
                    <Button variant="outline" disabled={busy} onClick={() => ask("stop")}>{t("Pause instance", "Instanz pausieren")}</Button>
                  ) : (
                    <Button variant="outline" disabled={busy} onClick={() => action.mutate({ action: "start" })}>{t("Start instance", "Instanz starten")}</Button>
                  )}
                </div>
                <div className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="text-sm font-medium">{t("Studio access", "Studio-Zugang")}</h3>
                    <p className="text-sm text-muted-foreground">{t("Replace the password used for manual Studio sign-in.", "Ersetzt das Passwort für die manuelle Anmeldung im Studio.")}</p>
                  </div>
                  <Button variant="outline" disabled={busy || !!instance.recheckAt} onClick={() => ask("rotate")}>{t("Renew Studio password", "Studio-Passwort erneuern")}</Button>
                </div>
                <div className="flex flex-col gap-3 py-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="text-sm font-medium">{t("API keys", "API-Schlüssel")}</h3>
                    <p className="text-sm text-muted-foreground">{t("Existing keys stop working. Connected apps need to be updated.", "Bisherige Schlüssel werden ungültig. Verbundene Apps müssen aktualisiert werden.")}</p>
                  </div>
                  <Button variant="outline" disabled={busy || !!instance.recheckAt} onClick={() => ask("rotate-keys")}>{t("Renew API keys", "API-Schlüssel erneuern")}</Button>
                </div>
                <div className="flex flex-col gap-3 pt-5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="text-sm font-medium">{t("Archive instance", "Instanz archivieren")}</h3>
                    <p className="text-sm text-muted-foreground">{t("Stop this instance and disconnect its apps. Data and backups are retained.", "Stoppt die Instanz und trennt ihre Apps. Daten und Backups bleiben erhalten.")}</p>
                  </div>
                  <Button variant="destructive" disabled={busy || !!instance.recheckAt || instance.status === "archived"} onClick={() => ask("archive")}>{t("Archive instance", "Instanz archivieren")}</Button>
                </div>
              </div>
              <p className="mt-6 text-xs text-muted-foreground">{instance.version}</p>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="activity">
          <Card>
            <CardHeader>
              <CardTitle>
                <Activity className="mr-2 inline size-4" />
                {t("Activity", "Aktivitäten")}
              </CardTitle>
              <CardDescription>
                {t(
                  "Operations and their outcomes, without credentials or source code in logs.",
                  "Vorgänge und ihre Ergebnisse, ohne Zugangsdaten oder Quellcode in Protokollen.",
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <SupabaseActivity jobs={instance.jobs} />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <Dialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open && !action.isPending) {
            setPending(null);
            setConfirmation("");
            action.reset();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialogTitle}</DialogTitle>
            <DialogDescription>
              {pending?.action === "restore"
                ? t(
                    "This replaces the database, files and functions. Connected apps will be interrupted and may need new keys. Shelter keeps any previous data on the server.",
                    "Das Backup ersetzt Datenbank, Dateien und Funktionen. Verbundene Apps verlieren kurz den Zugriff und brauchen eventuell neue Schlüssel. Vorhandene Daten bleiben separat erhalten.",
                  )
                : pending?.action === "archive"
                  ? t(
                      "Connected apps lose access. Data and backups are retained so you can reactivate this instance.",
                      "Verbundene Apps verlieren den Zugriff. Daten und Backups bleiben erhalten, damit du die Instanz reaktivieren kannst.",
                    )
                  : pending?.action === "rotate-keys"
                    ? t(
                        "Existing API keys and user sessions stop working. Reconnect and redeploy your apps afterwards.",
                        "Vorhandene API-Schlüssel und Benutzersitzungen werden ungültig. Verbinde deine Apps danach neu und stelle sie erneut bereit.",
                      )
                    : pending?.action === "stop"
                      ? t(
                          "Connected apps cannot access their database until you start this instance again.",
                          "Verbundene Apps können bis zum erneuten Start nicht auf ihre Datenbank zugreifen.",
                        )
                      : pending?.action === "backup"
                        ? instance.status === "stopped" ? t("The database will stay paused.", "Die Datenbank bleibt pausiert.") : t(
                            "The database pauses while its data is copied. Connected apps may be temporarily unavailable.",
                            "Die Datenbank pausiert während der Datenkopie. Verbundene Apps können vorübergehend nicht erreichbar sein.",
                          )
                        : t(
                            "Existing manual Studio credentials will stop working.",
                            "Die bisherigen manuellen Studio-Zugangsdaten werden ungültig.",
                          )}
            </DialogDescription>
          </DialogHeader>
          {pending?.action === "backup" && instance.status !== "stopped" && (
            <BackupImpact instance={instance} apps={apps} />
          )}
          {chosenBackup && (
            <p className="text-sm">
              <span className="block text-muted-foreground">{t("Recovery point", "Wiederherstellungspunkt")}</span>
              <time className="font-medium" dateTime={chosenBackup.createdAt}>
                {new Date(chosenBackup.createdAt).toLocaleString(locale)}
              </time>
              {!chosenBackup.verification?.coverage && <span className="mt-2 block text-muted-foreground">
                {t("Shelter first tests an isolated copy. If the test fails, the current database stays in place.","Shelter prüft zuerst eine isolierte Kopie. Schlägt der Test fehl, bleibt die aktuelle Datenbank bestehen.")}
              </span>}
            </p>
          )}
          {needsName && (
            <Field>
              <FieldLabel htmlFor="confirm-instance" className="block max-w-full [overflow-wrap:anywhere]">
                {t("Enter", "Gib zur Bestätigung")} <strong>“{instance.name}”</strong>{" "}
                {t("to confirm", "ein")}
              </FieldLabel>
              <Input
                id="confirm-instance"
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
                autoComplete="off"
              />
            </Field>
          )}
          {action.error && (
            <Alert variant="destructive">
              <AlertDescription>
                {supabaseErrorMessage(action.error, t)}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={action.isPending}
              onClick={() => {
                setPending(null);
                setConfirmation("");
                action.reset();
              }}
            >
              {t("Cancel", "Abbrechen")}
            </Button>
            <Button
              variant={needsName ? "destructive" : "default"}
              disabled={
                busy ||
                (pending?.action === "restore" && (chosenBackup?.status !== "ready" ||
                  chosenBackup.version !== instance.version || instance.status === "archived")) ||
                Boolean(needsName && confirmation !== instance.name)
              }
              onClick={() => {
                if (pending)
                  action.mutate({
                    ...pending,
                    ...(needsName ? { confirmation } : {}),
                  });
              }}
            >
              {action.isPending && <Spinner />}
              {pending?.action === "restore" ? t("Restore backup", "Backup wiederherstellen")
                : pending?.action === "archive" ? t("Archive instance", "Instanz archivieren")
                : pending?.action === "rotate-keys" ? t("Renew API keys", "API-Schlüssel erneuern")
                : pending?.action === "stop" ? t("Pause instance", "Instanz pausieren")
                : pending?.action === "backup" ? t("Create backup", "Backup erstellen")
                : t("Renew Studio password", "Studio-Passwort erneuern")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
