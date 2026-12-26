import { connectionBusy, connectionLabel, connectionStep } from "./connection-step";
import { PublicationChoice } from "./SupabaseReview";
import { WithHelp } from '@/components/Help';
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ChevronDown, Link2, Plus, Unplug, CheckCircle2, Circle, ShieldCheck } from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { SupabaseConnection, SupabaseConnectionInput, SupabaseInstance } from "@/api/supabase-types";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { SupabaseReview, useConnectionReview } from "./SupabaseReview";
import { Spinner } from "@/components/ui/spinner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";

type Context =
  | { instance: SupabaseInstance; project?: never; startOpen?: boolean; focusApp?: string | null }
  | { project: { id: string; name: string }; instance?: never; startOpen?: boolean; updateInstance?: string };

export function canReviewAppUpdate(link: SupabaseConnection) {
  return connectionStep(link) === "redeploy";
}
function message(error: unknown, t: ReturnType<typeof useI18n>["t"]) {
  const details = error instanceof ApiError ? error.details : null;
  const code = details && typeof details === "object" && "code" in details ? details.code : null;
  const messages: Record<string, [string, string]> = {
    CONNECTION_CHANGED: [
      "The settings changed. Review them again.",
      "Die Einstellungen haben sich geändert. Prüfe sie erneut.",
    ],
    CONNECTION_BUSY: ["Wait for this connection to finish.", "Warte, bis die Verbindung eingerichtet ist."],
    DEPLOYMENT_ACTIVE: ["Wait for the current deployment.", "Warte auf das laufende Deployment."],
    ENV_EXISTS: [
      "Existing Supabase variables need explicit replacement.",
      "Bestätige ausdrücklich das Ersetzen vorhandener Supabase-Variablen.",
    ],
    ENV_CHANGED: [
      "The app variables changed. Review them before replacing.",
      "Die App-Variablen wurden geändert. Prüfe sie vor dem Ersetzen.",
    ],
    CONNECTION_EXISTS: [
      "This app is linked to another instance. Confirm replacement.",
      "Diese App ist mit einer anderen Instanz verbunden. Bestätige das Ersetzen.",
    ],
    CONNECTION_VARIABLES_CHANGED: [
      "Disconnect first to change the variable names.",
      "Trenne zuerst die Verbindung, um Variablennamen zu ändern.",
    ],
    PROJECT_UNAVAILABLE: [
      "Wait until the app’s current operation has finished.",
      "Warte, bis der laufende Vorgang der App abgeschlossen ist.",
    ],
    INSTANCE_ARCHIVED: [
      "Reactivate Supabase before connecting it.",
      "Reaktiviere Supabase, bevor du es verbindest.",
    ],
    REDIRECT_LIMIT: [
      "Review the sign-in destinations before adding another app.",
      "Prüfe die Anmelde-Ziele, bevor du eine weitere App hinzufügst.",
    ],
  };
  return typeof code === "string" && messages[code]
    ? t(...messages[code])
    : t(
        "The connection could not be saved. Check your settings and retry.",
        "Die Verbindung konnte nicht gespeichert werden. Prüfe die Einstellungen und versuche es erneut.",
      );
}
export function SupabaseConnections(context: Context) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const catalog = useQuery({
    queryKey: ["supabase-connections"],
    queryFn: ({ signal }) => api.supabaseConnections(signal),
    refetchInterval: 5000,
  });
  const instances = useQuery({
    queryKey: ["supabase"],
    queryFn: api.supabaseInstances,
    enabled: !!context.project,
    refetchInterval: 5000,
  });
  const initialUpdate = context.project ? context.updateInstance : undefined;
  const [updateId, setUpdateId] = useState(initialUpdate && context.project ? context.project.id : "");
  const [publish, setPublish] = useState(false);
  const [editing, setEditing] = useState(Boolean(initialUpdate || context.startOpen)),
    [choice, setSelected] = useState<string | null>(initialUpdate ?? null);
  const [customUrl, setUrlVariable] = useState<string | null>(null),
    [customKey, setKeyVariable] = useState<string | null>(null);
  const [consent, setConsent] = useState(""),
    [notice, setNotice] = useState("");
  const id = context.instance?.id ?? context.project!.id;
  const links =
    catalog.data?.connections.filter((link) =>
      context.instance ? link.instanceId === id : link.projectId === id,
    ) ?? [];
  if (context.instance && context.focusApp) {
    const index = links.findIndex(link => link.projectId === context.focusApp);
    if (index > 0) links.unshift(...links.splice(index, 1));
  }
  const projectId = context.project?.id ?? choice ?? "";
  const existing = catalog.data?.connections.find((link) => link.projectId === projectId);
  const inactive =
    instances.data?.instances.filter((item) => item.status !== "running" && item.status !== "archived") ?? [];
  const options = context.instance
    ? catalog.data?.projects.map((project) => ({
        id: project.id,
        name: project.name,
      }))
    : instances.data?.instances
        .filter((instance) => instance.status === "running")
        .map((instance) => ({ id: instance.id, name: instance.name }));
  const onlyInstance =
    context.project && context.startOpen && !existing && catalog.data && options?.length === 1
      ? options[0]!.id
      : "";
  // Render the suggestion immediately and keep it stable across catalog refreshes.
  const selected = choice ?? onlyInstance;
  const instanceId = context.instance?.id ?? selected;
  useEffect(() => {
    if (choice === null && onlyInstance) setSelected(onlyInstance);
  }, [choice, onlyInstance]);
  // Another tab may already have submitted the reviewed update. Retire
  // the old form as soon as the receipt changes, even for a manual test.
  useEffect(() => {
    if (!editing || !existing || existing.instanceId !== instanceId) return;
    if (!connectionBusy(existing) && !(updateId && !canReviewAppUpdate(existing))) return;
    setEditing(false);
    setUpdateId("");
    setPublish(false);
    setConsent("");
  }, [editing, existing, instanceId, updateId]);
  const defaults = catalog.data?.projects.find((project) => project.id === projectId);
  const urlVariable = customUrl ?? existing?.urlVariable ?? defaults?.urlVariable ?? "";
  const keyVariable = customKey ?? existing?.keyVariable ?? defaults?.keyVariable ?? "";
  // Never reuse a review for the old database under a newly linked instance's name.
  const changedTarget = !!updateId && existing?.instanceId !== instanceId;
  const sharedBy = catalog.data?.connections.filter(link => link.projectId !== projectId && link.instanceId === instanceId) ?? [];
  const available =
    !changedTarget &&
    !(existing && connectionBusy(existing)) &&
    !!selected &&
    !!options?.some((option) => option.id === selected) &&
    (!context.instance || context.instance.status === "running") &&
    !catalog.isError &&
    !(context.project && instances.isError);
  const input = {
    projectId,
    ...(urlVariable ? { urlVariable } : {}),
    ...(keyVariable ? { keyVariable } : {}),
  };
  const review = useConnectionReview({ ...input, instanceId }, editing && available);
  const reviewed =
    available &&
    !!review.data &&
    !review.isError &&
    !review.isFetching &&
    (!review.data.replacement || consent === review.data.revision);
  function refresh() {
    void client.invalidateQueries({ queryKey: ["supabase"] });
    void client.invalidateQueries({ queryKey: ["project"] });
    void client.invalidateQueries({ queryKey: ["projects"] });
    void client.invalidateQueries({ queryKey: ["supabase-connection-review"] });
    return client.invalidateQueries({ queryKey: ["supabase-connections"] });
  }
  const connect = useMutation({
    mutationFn: (input: { instanceId: string; connection: SupabaseConnectionInput }) =>
      api.connectSupabase(input.instanceId, input.connection),
    onError: () => {
      setConsent("");
      void review.refetch();
    },
    onSuccess: () => {
      setEditing(false);
      setUpdateId("");
      setConsent("");
      setNotice(
        t(
          "Connection saved. The status below shows the next step.",
          "Verbindung gespeichert. Der Status unten zeigt den nächsten Schritt.",
        ),
      );
      return refresh();
    },
  });
  const disconnect = useMutation({
    mutationFn: (link: SupabaseConnection) => api.disconnectSupabase(link.instanceId, link.projectId),
    onSuccess: (result) => {
      setNotice(
        result.environmentRetained
          ? t(
              "Link removed. Modified app variables were kept.",
              "Zuordnung entfernt. Geänderte App-Variablen wurden beibehalten.",
            )
          : t(
              "Link and managed variables removed. Redeploy the app to apply this.",
              "Zuordnung und verwaltete Variablen entfernt. Stelle die App erneut bereit, um das zu übernehmen.",
            ),
      );
      return refresh();
    },
  });
  const cancel = useMutation({
    mutationFn: (link: SupabaseConnection) =>
      api.cancelSupabaseConnection(link.instanceId, link.projectId, link.delivery!.id),
    onSuccess: () => {
      setNotice(
        t(
          "Connection cancelled. The database and saved settings are unchanged.",
          "Verbindung abgebrochen. Datenbank und gespeicherte Einstellungen bleiben erhalten.",
        ),
      );
      return refresh();
    },
    onError: refresh,
  });
  const check = useMutation({
    mutationFn: (link: SupabaseConnection) => api.supabaseCheckConnection(link.instanceId, link.projectId),
    onSuccess: () => {
      setNotice("");
      return refresh();
    },
    onError: refresh,
  });
  const redirect = useMutation({
    mutationFn: (link: SupabaseConnection) =>
      api.addSupabaseRedirect(link.instanceId, link.projectId, link.suggestedSiteUrl!),
    onSuccess: () => {
      setNotice("");
      return refresh();
    },
    onError: refresh,
  });
  const busy =
    redirect.isPending || connect.isPending || disconnect.isPending || cancel.isPending || check.isPending;
  function select(value: string) {
    setPublish(false);
    setSelected(value);
    setConsent("");
    connect.reset();
    setUrlVariable(null);
    setKeyVariable(null);
  }
  function edit(link?: SupabaseConnection) {
    setUpdateId("");
    setEditing(true);
    requestAnimationFrame(() => document.getElementById(id + "-connect-choice")?.focus());
    select(
      link
        ? context.instance
          ? link.projectId
          : link.instanceId
        : options?.length === 1
          ? options[0]!.id
          : "",
    );
  }
  function submit(publish: boolean) {
    if (
      busy ||
      !reviewed ||
      !review.data ||
      (publish && review.data.busy) ||
      (updateId && projectId !== updateId)
    )
      return;
    connect.mutate({
      instanceId,
      connection: {
        ...input,
        replace: review.data.replacement && consent === review.data.revision,
        revision: review.data.revision,
        publish,
      },
    });
  }
  const labels: Record<SupabaseConnection["status"], string> = {
    pending: t("Preparing connection", "Verbindung wird vorbereitet"),
    error: t("Needs review", "Prüfung erforderlich"),
    needs_update: t("Update needed", "Aktualisierung nötig"),
    redeploy_required: t("Redeploy app", "App neu bereitstellen"),
    ready: t("App live", "App online"),
    unavailable: t("Supabase paused", "Supabase pausiert"),
  };
  return (
    <section className="flex flex-col gap-4" aria-label={t("App connections", "App-Verbindungen")}>
      {(!context.project || (!context.startOpen && !updateId) || !editing) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold">
              {context.instance ? t("Connected apps", "Verbundene Apps") : "Supabase"}
            </h3>
            <p className="mt-1 text-sm text-muted-foreground">
              {t(
                "Manage production connections. Previews stay separate.",
                "Verwalte die Verbindungen deiner Live-Apps. Vorschauen bleiben getrennt.",
              )}
            </p>
          </div>
          <Button
            variant={context.instance && !links.length ? "default" : "outline"}
            size="sm"
            className={context.instance && editing && !updateId ? "hidden" : undefined}
            disabled={
              busy ||
              catalog.isPending ||
              (!!context.instance && context.instance.status !== "running") ||
              (!!context.project &&
                links.some(connectionBusy))
            }
            onClick={() => edit()}
          >
            <Plus data-icon="inline-start" />
            {context.instance
              ? t("Connect app", "App verbinden")
              : links.length
                ? t("Change connection", "Verbindung ändern")
                : t("Connect Supabase", "Supabase verbinden")}
          </Button>
        </div>
      )}
      {context.instance && context.instance.status !== "running" && (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            "The database must be running to connect an app.",
            "Die Datenbank muss laufen, damit du eine App verbinden kannst.",
          )}
        </p>
      )}
      {catalog.isError || (context.project && instances.isError) ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("Connections could not be loaded.", "Verbindungen konnten nicht geladen werden.")}{" "}
            <Button
              variant="link"
              onClick={() => {
                void catalog.refetch();
                if (context.project) void instances.refetch();
              }}
            >
              {t("Retry", "Erneut versuchen")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : catalog.isPending ? (
        <p role="status">
          <Spinner />
        </p>
      ) : updateId && !links.some((link) => link.projectId === updateId) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm" role="status">
          {t("This connection has been removed.", "Diese Verbindung wurde getrennt.")}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setEditing(false);
              setUpdateId("");
              select("");
            }}
          >
            {t("Back", "Zurück")}
          </Button>
        </div>
      ) : !links.length ? (
        editing ? null : (
          <p className="text-sm text-muted-foreground">
            {t("No app connection yet.", "Noch keine App-Verbindung.")}
          </p>
        )
      ) : (
        links.map((link) => {
          const step = connectionStep(link);
          const running = connectionBusy(link);
          const updating = !running && editing && updateId === link.projectId && step === "redeploy";
          const appUpdate = canReviewAppUpdate(link);
          const phase = link.delivery?.phase;

          return (
            <div key={link.projectId} className="flex flex-col gap-3 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link
                  className="min-w-0 font-medium underline-offset-4 hover:underline [overflow-wrap:anywhere]"
                  to={
                    context.instance ? `/projects/${link.projectId}` : `/services/${link.instanceId}?tab=apps`
                  }
                >
                  {context.instance ? link.projectName : link.instanceName}
                </Link>
                <Badge variant={step === "verified" ? "secondary" : "outline"}>
                  {step === "review_address" ? t("Supabase reachable", "Supabase erreichbar")
                    : step === "review_test" ? t("Test failed", "Test fehlgeschlagen")
                    : step === "verified" || running ? connectionLabel(link, t) : labels[link.status]}
                </Badge>
              </div>
              {!updating && !["verified", "review_address", "review_service", "rechecking"].includes(step) && (
                <ol className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground"
                  aria-label={t("Connection progress", "Verbindungsfortschritt")}>
                  {[
                    {
                      label: ["pending", "error", "needs_update"].includes(link.status)
                        ? t("Settings pending", "Einstellungen offen")
                        : t("Settings saved", "Einstellungen gespeichert"),
                      done: !["pending", "error", "needs_update"].includes(link.status),
                    },
                    {
                      label: link.status === "ready"
                        ? t("App deployed", "App bereitgestellt")
                        : t("Publication pending", "Veröffentlichung offen"),
                      done: link.status === "ready",
                    },
                    {
                      label: step === "review_test" ? t("Test failed", "Test fehlgeschlagen")
                        : step === "checking" ? t("Test in progress", "Test läuft") : t("Test pending", "Test steht aus"),
                      done: false,
                    },
                  ].map(({ label, done }) => (
                    <li key={label} className="flex items-center gap-1.5">
                      {done ? <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
                        : <Circle className="size-3.5" aria-hidden="true" />}
                      {label}
                    </li>
                  ))}
                </ol>
              )}
              {!updating && (
                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm">
                      <ChevronDown data-icon="inline-start" />
                      {t("Connection details", "Verbindungsdetails")}
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <dl className="grid gap-2 p-3 text-xs">
                      <div>
                        <dt className="text-muted-foreground">{t("App address", "App-Adresse")}</dt>
                        <dd className="break-all">{link.apiUrl}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">
                          {t("Configuration variables", "Konfigurationsvariablen")}
                        </dt>
                        <dd className="break-all">
                          {link.urlVariable} · {link.keyVariable}
                        </dd>
                      </div>
                    </dl>
                  </CollapsibleContent>
                </Collapsible>
              )}
              {running && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                  <Spinner />
                  {step === "rechecking" ? t("Shelter will check automatically. No restart is needed.", "Shelter prüft automatisch weiter. Du musst nichts neu starten.")
                    : step === "checking"
                    ? t("Testing from the app…", "Verbindung wird aus der App geprüft…")
                    : step === "deploying"
                      ? t("Updating production…", "Live-App wird aktualisiert…")
                      : t("Preparing the connection…", "Verbindung wird vorbereitet…")}
                </p>
              )}
              {phase === "preparing" && (
                <div>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => cancel.mutate(link)}>
                    {cancel.isPending && cancel.variables?.projectId === link.projectId && <Spinner />}
                    {t("Cancel connection", "Verbindung abbrechen")}
                  </Button>
                </div>
              )}
              {!running && step !== "test" && step !== "review_test" && phase === "failed" &&
                link.delivery?.errorCode !== "CONNECTION_CANCELLED" &&
                !link.verification?.ok && (
                  <Alert variant="destructive">
                    <AlertDescription>
                      {link.delivery?.errorCode === "INSTANCE_NOT_RUNNING"
                        ? t(
                            "Start the database, then review the connection again.",
                            "Starte die Datenbank und prüfe dann die Verbindung erneut.",
                          )
                        : link.delivery?.errorCode === "DEPLOYMENT_FAILED"
                          ? t(
                              "The update failed. Settings are saved. Review the build and try again.",
                              "Aktualisierung fehlgeschlagen. Die Einstellungen sind gespeichert. Prüfe den Build und versuche es erneut.",
                            )
                          : link.delivery?.errorCode === "ACCESS_EXPIRED"
                            ? t(
                                "Permission expired. Review the connection again.",
                                "Die Berechtigung ist abgelaufen. Prüfe die Verbindung erneut.",
                              )
                            : link.delivery?.errorCode === "CONNECTION_CHECK_FAILED"
                              ? t(
                                  "Check the app address and repeat the test.",
                                  "Prüfe die App-Adresse und wiederhole den Test.",
                                )
                              : t(
                                  "The operation stopped. Review the current settings.",
                                  "Der Vorgang wurde angehalten. Prüfe die aktuellen Einstellungen.",
                                )}
                      {link.delivery?.deploymentId && (
                        <Link
                          className="block underline"
                          to={`/projects/${link.projectId}/deployments/${link.delivery.deploymentId}`}
                        >
                          {t("View deployment", "Deployment ansehen")}
                        </Link>
                      )}
                    </AlertDescription>
                  </Alert>
                )}
              {link.suggestedSiteUrl && step === "review_address" && (
                <div className="grid gap-2 text-sm">
                  <p>
                    {t(
                      "Allow sign-in on your new app address?",
                      "Anmeldung an der neuen App-Adresse erlauben?",
                    )}
                  </p>
                  <div className="grid min-w-0 gap-1 break-all text-xs text-muted-foreground">
                    {link.siteUrl && <span>{t("Previous", "Bisher")} · {link.siteUrl}</span>}
                    <span className="font-medium text-foreground">{t("New", "Neu")} · {link.suggestedSiteUrl}</span>
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button disabled={busy} className="w-fit" size="sm">
                        {t("Review address", "Adresse prüfen")}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>
                          {t("Add sign-in destination?", "Anmeldeziel hinzufügen?")}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          {t(
                            "All previous destinations remain. Sign-in may briefly pause. No app update is needed.",
                            "Alle bisherigen Ziele bleiben erhalten. Die Anmeldung kann kurz pausieren. Die App muss nicht neu bereitgestellt werden.",
                          )}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <dl className="grid min-w-0 gap-1 text-sm">
                        {link.siteUrl && <>
                          <dt className="text-muted-foreground">{t("Previous address", "Bisherige Adresse")}</dt>
                          <dd className="mb-2 break-all">{link.siteUrl}</dd>
                        </>}
                        <dt className="text-muted-foreground">{t("New address", "Neue Adresse")}</dt>
                        <dd className="break-all">{link.suggestedSiteUrl}</dd>
                      </dl>
                      <p className="text-sm text-muted-foreground">{t(
                        "Review the exact paths for sign-in and password resets too. Adding the address alone does not test these flows.",
                        "Prüfe auch die genauen Pfade für Anmeldung und Passwort-Reset. Die Freigabe der Adresse testet diese Abläufe nicht.",
                      )}</p>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t("Cancel", "Abbrechen")}</AlertDialogCancel>
                        <AlertDialogAction onClick={() => redirect.mutate(link)}>
                          {t("Allow address", "Adresse erlauben")}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              )}
              {link.status === "pending" && !running && (
                <p className="text-sm text-muted-foreground">
                  {t(
                    "Settings are applied when Supabase and the app are ready. Running deployments are allowed to finish.",
                    "Die Einstellungen werden übernommen, sobald Supabase und App bereit sind. Laufende Deployments werden abgewartet.",
                  )}
                </p>
              )}
              {updating && (
                <div className="grid gap-3 border-t pt-4">
                  {!changedTarget && link.errorCode === "KEYS_CHANGED" && (
                    <p className="text-sm">
                      {t("This app will use the new public Supabase key.",
                        "Diese App erhält den neuen öffentlichen Supabase-Schlüssel.")}
                    </p>
                  )}
                  {available ? (
                    <SupabaseReview review={review} consent={consent} onConsent={setConsent} id={id} publish>
                      <p className="break-all">{link.apiUrl}</p>
                    </SupabaseReview>
                  ) : context.project && instances.isPending ? (
                    <Spinner />
                  ) : (
                    <p role="status" className="text-sm text-muted-foreground">
                      {changedTarget
                        ? t("The linked database changed. Cancel and review the current connection.",
                            "Die verbundene Datenbank hat sich geändert. Brich ab und prüfe die aktuelle Verbindung.")
                        : t("The database must be running to update this app.",
                            "Die Datenbank muss laufen, damit du diese App aktualisieren kannst.")}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || running || !reviewed || review.data?.busy}
                      onClick={() => submit(true)}
                    >
                      {connect.isPending && <Spinner />}
                      {t("Update app and test", "Aktualisieren und testen")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setEditing(false);
                        setUpdateId("");
                      }}
                    >
                      {t("Cancel", "Abbrechen")}
                    </Button>
                  </div>
                </div>
              )}
              {step === "test" && phase === "failed" && (
                <p className="text-sm" role="status">
                  {link.delivery?.errorCode === "ACCESS_EXPIRED" &&
                    t("The original permission is no longer valid. ", "Die ursprüngliche Freigabe ist nicht mehr gültig. ")}
                  {t(
                  "The app is live. Only the connection test is missing. No new publication is needed.",
                  "Die App ist online. Nur der Verbindungstest fehlt. Eine neue Veröffentlichung ist nicht nötig.",
                )}</p>
              )}
              {step === "test" && phase !== "failed" && (
                <p className="text-sm text-muted-foreground">
                  {t(
                    "Test whether Supabase is reachable from the app’s network. Your application code must use the saved variables.",
                    "Prüfe, ob Supabase aus dem Netzwerk der App erreichbar ist. Dein Anwendungscode muss die gespeicherten Variablen verwenden.",
                  )}
                </p>
              )}
              {!running && !updating && (link.status === "error" || link.status === "needs_update") && (
                <p className="text-sm text-muted-foreground">
                  {link.errorCode === "KEYS_CHANGED"
                    ? t(
                        "Supabase has a new public key. Update the app to use it.",
                        "Supabase hat einen neuen öffentlichen Schlüssel. Aktualisiere die App, um ihn zu verwenden.",
                      )
                    : t(
                        "Review the connection. Existing app values are preserved until you confirm replacement.",
                        "Prüfe die Verbindung. Bestehende App-Werte bleiben bis zur bestätigten Ersetzung erhalten.",
                      )}
                </p>
              )}
              {!running && link.verification && (
                <p className="text-sm" role="status">
                  {link.verification.ok
                    ? t(
                        "Supabase was reached from the app’s network.",
                        "Supabase wurde aus dem Netzwerk der App erreicht.",
                      )
                    : t(
                        "Supabase could not be reached from the app’s network. Check routing and retry.",
                        "Supabase konnte aus dem Netzwerk der App nicht erreicht werden. Prüfe das Routing und versuche es erneut.",
                      )}{" "}
                  <span className="text-xs text-muted-foreground">
                    {new Date(link.verification.checkedAt).toLocaleString(locale)}
                  </span>
                </p>
              )}
              {!running && link.verification?.ok && (
                <Collapsible>
                  <CollapsibleTrigger asChild>
                    <Button type="button" variant="ghost" size="sm" className="-ml-2">
                      <ChevronDown data-icon="inline-start" />
                      {t("What else should I test?", "Was sollte ich noch testen?")}
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="text-sm text-muted-foreground">
                    <p>{t("The test reaches the sign-in service with the public key. Check these steps separately in a test app.",
                          "Der Test erreicht den Anmeldedienst mit dem öffentlichen Schlüssel. Prüfe diese Schritte separat in einer Test-App.")}</p>
                    <ul className="mt-2 grid list-disc gap-1 pl-5">
                      <li>{t("Sign in and reset a password. Both links should return to the intended page.",
                            "Melde dich an und setze ein Passwort zurück. Beide Links sollen zur richtigen Seite führen.")}</li>
                      <li>{t("Compare a guest and two test accounts. Each must see only its own permitted data and private files.",
                            "Vergleiche einen Gast und zwei Testkonten. Jedes darf nur die erlaubten Daten und privaten Dateien sehen.")}</li>
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              )}
              {!updating && (
                <div className="flex flex-wrap gap-2">
                  {!running && link.status === "ready" && (
                    <Button
                      variant={link.verification?.ok ? "outline" : "default"}
                      size="sm"
                      disabled={
                        busy ||
                        context.instance?.jobs.some((job) => ["queued", "running"].includes(job.status))
                      }
                      onClick={() => check.mutate(link)}
                    >
                      <ShieldCheck data-icon="inline-start" />
                      {step === "review_test" ? connectionLabel(link, t) : t("Test connection", "Verbindung testen")}
                    </Button>
                  )}
                  {!running && appUpdate && (
                    <Button
                      size="sm"
                      onClick={() => {
                        setEditing(true);
                        setUpdateId(link.projectId);
                        select(context.instance ? link.projectId : link.instanceId);
                      }}
                      disabled={
                        busy || catalog.data?.projects.find((project) => project.id === link.projectId)?.busy
                      }
                    >
                      {t("Update app", "App aktualisieren")}
                    </Button>
                  )}
                  {!running && !appUpdate && (link.status === "error" || link.status === "needs_update") && (
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => edit(link)}>
                      {t("Review settings", "Einstellungen prüfen")}
                    </Button>
                  )}
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="ghost" size="sm" disabled={busy || running}>
                        <Unplug data-icon="inline-start" />
                        {t("Disconnect", "Trennen")}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t("Disconnect this app?", "Diese App trennen?")}</AlertDialogTitle>
                        <AlertDialogDescription>
                          {t(
                            "Unchanged managed variables are removed. Values you edited are kept. The app needs another deployment to use the change. Supabase data is retained.",
                            "Unveränderte verwaltete Variablen werden entfernt. Selbst geänderte Werte bleiben erhalten. Die App benötigt ein neues Deployment, um die Änderung zu nutzen. Supabase-Daten bleiben erhalten.",
                          )}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t("Cancel", "Abbrechen")}</AlertDialogCancel>
                        <AlertDialogAction onClick={() => disconnect.mutate(link)}>
                          {t("Disconnect", "Trennen")}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              )}
            </div>
          );
        })
      )}
      {editing && !updateId && !catalog.isError && !(context.project && instances.isError) && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit(publish);
          }}
          className={
            context.project && context.startOpen
              ? "flex flex-col gap-4"
              : "flex flex-col gap-4 rounded-lg border p-4"
          }
        >
          <FieldGroup className="gap-3">
            {context.project && instances.isPending && <Spinner />}
            {(!context.project || !!options?.length) && (
              <Field>
                <FieldLabel htmlFor={`${id}-connect-choice`}>
                  {context.instance ? t("App", "App") : t("Supabase instance", "Supabase-Instanz")}
                </FieldLabel>
                <NativeSelect
                  id={`${id}-connect-choice`}
                  value={selected}
                  onChange={(event) => select(event.target.value)}
                  required
                  disabled={busy}
                >
                  <NativeSelectOption value="">{t("Choose…", "Auswählen…")}</NativeSelectOption>
                  {options?.map((option) => (
                    <NativeSelectOption value={option.id} key={option.id}>
                      {option.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}
            {context.project && !instances.isPending && (
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                {!options?.length && inactive.length > 0 && (
                  <span>
                    {t(
                      "Start an existing database or create one for this app.",
                      "Starte eine vorhandene Datenbank oder erstelle eine für diese App.",
                    )}{" "}
                    <Link
                      className="underline underline-offset-4"
                      to={inactive.length === 1 ? "/services/" + inactive[0]!.id : "/services"}
                    >
                      {t("View databases", "Datenbanken ansehen")}
                    </Link>
                  </span>
                )}
                {!options?.length && inactive.length === 0 && (
                  <span>
                    {t(
                      "Create your first database for this app.",
                      "Erstelle die erste Datenbank für diese App.",
                    )}
                  </span>
                )}
                {!existing && (
                  <Button
                    asChild
                    size="sm"
                    variant={options?.length ? "link" : "outline"}
                    className="max-w-full"
                  >
                    <Link to={`/services?project=${encodeURIComponent(projectId)}`}>
                      <Plus data-icon="inline-start" />
                      {t("Create separate database", "Eigene Datenbank erstellen")}
                    </Link>
                  </Button>
                )}
              </div>
            )}
            {context.project && !existing && !!options?.length && (
              <p className="text-sm text-muted-foreground">{t(
                "A separate database needs additional memory and storage on this server.",
                "Eine eigene Datenbank benötigt zusätzlichen Arbeitsspeicher und Speicherplatz auf dem Server.")}</p>
            )}
            {available && !!sharedBy.length && <p className="text-sm [overflow-wrap:anywhere]">
              {t("This database already serves", "Diese Datenbank nutzen bereits")} {sharedBy.map(link => link.projectName).join(", ")}.
              {" "}{t("Apps share data, accounts and maintenance pauses.", "Die Apps teilen sich Daten, Konten und Wartungspausen.")}
            </p>}
            {available && <PublicationChoice id={id} publish={publish} onChange={setPublish} disabled={busy} />}
            {available && (
              <SupabaseReview review={review} consent={consent} onConsent={setConsent} id={id} publish={publish}>
                {!existing && (
                  <FieldGroup className="gap-3 pt-2">
                    <Field>
                      <WithHelp topic={t("URL variable", "URL-Variable")} text={t("This is the name your code uses for the database address. Keep the suggestion unless your app expects another name.", "Unter diesem Namen sucht deine App die Datenbankadresse. Lass den Vorschlag stehen, wenn deine App keinen anderen Namen erwartet.")}>
                        <FieldLabel htmlFor={`${id}-connect-url`}>{t("URL variable", "URL-Variable")}</FieldLabel>
                      </WithHelp>
                      <Input
                        id={`${id}-connect-url`}
                        value={urlVariable}
                        placeholder={defaults?.urlVariable}
                        maxLength={100}
                        onChange={(event) => {
                          setConsent("");
                          setUrlVariable(event.target.value);
                        }}
                        disabled={busy || !!existing}
                      />
                    </Field>
                    <Field>
                      <WithHelp topic={t("Public key variable", "Variable für öffentlichen Schlüssel")} text={t("Enter the variable name only. Shelter fills in the public key for the app. Never paste an administrator key here.", "Trage nur den Namen der Variable ein. Shelter hinterlegt den öffentlichen Schlüssel für die App. Füge hier niemals einen Admin-Schlüssel ein.")}>
                        <FieldLabel htmlFor={`${id}-connect-key`}>{t("Public key variable", "Variable für öffentlichen Schlüssel")}</FieldLabel>
                      </WithHelp>
                      <Input
                        id={`${id}-connect-key`}
                        value={keyVariable}
                        placeholder={defaults?.keyVariable}
                        maxLength={100}
                        onChange={(event) => {
                          setConsent("");
                          setKeyVariable(event.target.value);
                        }}
                        disabled={busy || !!existing}
                      />
                    </Field>
                  </FieldGroup>
                )}
              </SupabaseReview>
            )}
          </FieldGroup>
          <div className="flex flex-wrap gap-2">
            {available && (
              <Button type="submit" disabled={busy || !reviewed || (publish && review.data?.busy)}>
                {connect.isPending ? <Spinner /> : <Link2 data-icon="inline-start" />}
                {publish ? t("Connect and update app", "Verbinden und aktualisieren")
                  : t("Connect only", "Nur verbinden")}
              </Button>
            )}
            {(!context.project || !context.startOpen) && (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
                {t("Cancel", "Abbrechen")}
              </Button>
            )}
          </div>
        </form>
      )}
      {(connect.error || disconnect.error || cancel.error || check.error || redirect.error) && (
        <Alert variant="destructive">
          <AlertDescription>
            {message(connect.error || disconnect.error || cancel.error || check.error || redirect.error, t)}
          </AlertDescription>
        </Alert>
      )}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
    </section>
  );
}
