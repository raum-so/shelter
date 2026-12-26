import { WithHelp } from '@/components/Help';
import { useState } from "react";
import { formatBytes } from "@/utils/server-metrics";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, DatabaseBackup, CloudUpload, HardDrive, ShieldCheck } from "lucide-react";
import { api } from "@/api/client";
import type { SupabaseBackupPolicy, SupabaseInstance } from "@/api/supabase-types";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardAction } from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel, FieldDescription } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty";
import {
  needsDatabaseStorage,
  supabaseErrorCode,
  supabaseErrorMessage,
  supabaseOperationError,
} from "@/lib/supabase-errors";

type RecoveryPoint = SupabaseInstance["backups"][number];
function restoreFailed(check: RecoveryPoint["verification"]) {
  return check?.restoreError ?? check?.error === "BACKUP_VERIFY_FAILED";
}
function uploadFailed(check: RecoveryPoint["verification"]) {
  return check?.uploadError ?? check?.error === "BACKUP_UPLOAD_FAILED";
}

function verifiedCopy(check: RecoveryPoint["verification"]) {
  // Older servers only returned a timestamp, which can refer to a different
  // archive or storage destination.
  return Boolean(check?.offsiteAt && check.currentDestination === true && !uploadFailed(check));
}

export function recoverySummary({ backups, version }: Pick<SupabaseInstance, "version" | "backups">) {
  const ready = backups
    .filter((backup) => backup.status === "ready" && backup.version === version)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  // A failed restore probe can leave the previous successful timestamp in place.
  const tested = ready
    .filter(
      (backup) =>
        backup.verification?.restoredAt &&
        backup.verification.coverage &&
        !restoreFailed(backup.verification),
    )
    .sort((a, b) => b.verification!.restoredAt!.localeCompare(a.verification!.restoredAt!))[0];
  return {
    latest: ready[0],
    external: ready.find((backup) => verifiedCopy(backup.verification)),
    tested,
  };
}

export function BackupImpact({ instance, apps }: { instance: SupabaseInstance; apps?: string[] }) {
  const { t } = useI18n();
  return (
    <dl className="grid min-w-0 gap-1 text-sm">
      <dt className="text-muted-foreground">{t("Affected apps", "Betroffene Apps")}</dt>
      <dd className="mb-2 [overflow-wrap:anywhere]">{apps
        ? apps.join(", ") || t("No apps linked in Shelter", "Keine Apps in Shelter verbunden")
        : t("App list unavailable. All apps using this database are affected.", "App-Liste nicht verfügbar. Alle Apps mit dieser Datenbank sind betroffen.")}</dd>
      <dt className="text-muted-foreground">{t("Expected pause", "Voraussichtliche Pause")}</dt>
      <dd>{instance.maintenance
        ? t("About", "Etwa") + " " + instance.maintenance.pauseSeconds + " s"
        : t("Duration unknown for the first backup", "Dauer beim ersten Backup noch unbekannt")}</dd>
    </dl>
  );
}

export function SupabaseBackups({
  apps,
  instance,
  busy,
  onAction,
}: {
  instance: SupabaseInstance;
  apps?: string[];
  busy: boolean;
  onAction: (action: string, backupId?: string) => void;
}) {
  const { t, locale } = useI18n(),
    client = useQueryClient();
  const query = useQuery({
    queryKey: ["supabase-backup-policy", instance.id],
    queryFn: () => api.supabaseBackupPolicy(instance.id),
    refetchInterval: 30_000,
  });
  const { data: capacity } = useQuery({
    queryKey: ["supabase-readiness"],
    queryFn: api.supabaseReadiness,
    enabled:
      instance.status !== "archived" &&
      instance.backups.some((backup) => backup.status === "ready" && backup.version === instance.version),
    refetchInterval: 30_000,
    retry: false,
  });
  const testMemory =
    capacity?.checks.memory === false &&
    capacity.requiredMemory &&
    capacity.available?.totalMemoryBytes &&
    capacity.available.totalMemoryBytes < capacity.requiredMemory
      ? capacity.requiredMemory
      : null;
  const [confirmSchedule, setConfirmSchedule] = useState(false);
  const [editingStorage, setEditingStorage] = useState(false);
  const [copy, setCopy] = useState<{
    backupId: string;
    storageRevision: string;
    storageTarget: string;
    createdAt: string;
  } | null>(null);
  const [draft, setDraft] = useState<SupabaseBackupPolicy | null>(null),
    [notice, setNotice] = useState(false),
    [jobId, setJobId] = useState<string | null>(null);
  const form = draft ?? query.data;
  const setForm = (next: SupabaseBackupPolicy | null) => {
    // When the user undoes an edit the form must follow future server updates again.
    setDraft(next && JSON.stringify(next) !== JSON.stringify(query.data) ? next : null);
  };
  const save = useMutation({
    retry: false,
    onMutate: () => {
      setJobId(null);
      check.reset();
      upload.reset();
      setNotice(false);
    },
    mutationFn: () => api.supabaseSaveBackupPolicy(instance.id, form!),
    onSuccess: (policy) => {
      client.setQueryData(["supabase-backup-policy", instance.id], policy);
      setForm(null);
      setEditingStorage(false);
      setNotice(true);
      void client.invalidateQueries({ queryKey: ["supabase"] });
    },
  });
  const check = useMutation({
    retry: false,
    onMutate: () => {
      setJobId(null);
      upload.reset();
      save.reset();
      setNotice(false);
    },
    mutationFn: (backupId: string | null) =>
      backupId
        ? api.supabaseVerifyBackup(instance.id, backupId)
        : api.supabaseCheckBackupDestination(instance.id, query.data?.storageRevision),
    onSuccess: (result) => {
      setJobId(result.jobId);
      return client.invalidateQueries({ queryKey: ["supabase"] });
    },
  });
  const job = instance.jobs.find((job) => job.id === jobId);
  const upload = useMutation({
    retry: false,
    onMutate: () => {
      setJobId(null);
      check.reset();
      save.reset();
      setNotice(false);
    },
    mutationFn: ({ backupId, storageRevision }: NonNullable<typeof copy>) =>
      api.supabaseUploadBackup(instance.id, backupId, storageRevision),
    onSuccess: (result) => {
      setJobId(result.jobId);
      return client.invalidateQueries({ queryKey: ["supabase"] });
    },
  });
  const modified = draft !== null;
  const actionError = save.error ?? check.error ?? upload.error;
  const changed = draft && query.data && draft.policyRevision !== query.data.policyRevision;
  const conflict =
    changed ||
    ["BACKUP_POLICY_CHANGED", "BACKUP_DESTINATION_CHANGED"].includes(
      actionError ? supabaseErrorCode(actionError) : (job?.error ?? ""),
    );
  const pending = busy || save.isPending || check.isPending || upload.isPending;
  const blocked = pending || !!conflict;
  const reload = async () => {
    const current = await query.refetch();
    if (!current.isSuccess) return;
    setForm(null);
    setEditingStorage(false);
    setNotice(false);
    setJobId(null);
    check.reset();
    save.reset();
    upload.reset();
    void client.invalidateQueries({ queryKey: ["supabase"] });
  };
  const destination =
    query.data?.destination === "s3" && query.data.storageTarget && query.data.storageRevision
      ? { storageTarget: query.data.storageTarget, storageRevision: query.data.storageRevision }
      : null;
  const reuseSecret =
    query.data?.s3?.hasSecret &&
    query.data.s3.endpoint === form?.s3?.endpoint &&
    query.data.s3.accessKeyId === form?.s3?.accessKeyId;
  const copyChanged =
    copy &&
    (copy.storageRevision !== destination?.storageRevision ||
      copy.storageTarget !== destination.storageTarget ||
      !instance.backups.some(
        (backup) =>
          backup.id === copy.backupId && backup.status === "ready" && backup.createdAt === copy.createdAt,
      ));
  const updateS3 = (field: string, value: string) => {
    if (!form) return;
    setNotice(false);
    setForm({
      ...form,
      s3: {
        endpoint: "https://",
        region: "us-east-1",
        bucket: "",
        accessKeyId: "",
        ...form.s3,
        [field]: value,
      },
    });
  };
  const { latest, external: copied, tested } = recoverySummary(instance);
  return (
    <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(20rem,1fr)]">
      {query.data?.missedAt && <Alert className="border-warning/30 bg-warning/5 xl:col-span-2">
        <CalendarClock className="text-warning" />
        <AlertDescription>
          <p>
            <strong>{t("Backup window missed", "Backup-Zeitfenster verpasst")}</strong>{" · "}
            <time dateTime={query.data.missedAt}>{new Date(query.data.missedAt).toLocaleString(locale)}</time>
          </p>
          <p>{t("The database was not paused. No backup will start automatically outside this window.",
                "Die Datenbank wurde nicht pausiert. Außerhalb des Zeitfensters startet kein automatisches Backup.")}</p>
          {query.data.enabled && query.data.nextAt && <p>
            {t("Next window", "Nächstes Zeitfenster")}{" · "}
            <time dateTime={query.data.nextAt}>{new Date(query.data.nextAt).toLocaleString(locale)}</time>
          </p>}
        </AlertDescription>
      </Alert>}
      <Card className="xl:col-span-2">
        <CardHeader>
          <CardTitle>{t("Your recovery status", "Deine Absicherung")}</CardTitle>
          <CardDescription>
            {t(
              "A backup, an external copy and a restore test each cover a different risk.",
              "Backup, externe Kopie und Wiederherstellungstest sichern unterschiedliche Risiken ab.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            {([
              [
                t("Estimated pause", "Geschätzte Pause"),
                instance.maintenance
                  ? t("About", "Etwa") + " " + instance.maintenance.pauseSeconds + " s"
                  : latest
                    ? t("Not measured yet", "Noch nicht gemessen")
                    : t("Duration unknown for the first backup", "Dauer beim ersten Backup noch unbekannt"),
              ],
              [
                t("Local backup", "Lokales Backup"),
                latest
                  ? <time dateTime={latest.createdAt}>{new Date(latest.createdAt).toLocaleString(locale)}</time>
                  : t("Not created yet", "Noch nicht erstellt"),
              ],
              [
                t("External copy", "Externe Kopie"),
                copied
                  ? <time dateTime={copied.verification!.offsiteAt!}>{new Date(copied.verification!.offsiteAt!).toLocaleString(locale)}</time>
                  : t("Not available", "Nicht vorhanden"),
              ],
              [
                t("Restore tested", "Wiederherstellung geprüft"),
                tested
                  ? <time dateTime={tested.verification!.restoredAt!}>{new Date(tested.verification!.restoredAt!).toLocaleString(locale)}</time>
                  : t("Not tested yet", "Noch nicht getestet"),
              ],
            ] as const).map(([label, value]) => (
              <div key={label}>
                <dt className="text-sm text-muted-foreground">{label}</dt>
                <dd className="mt-1 text-sm font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          {!copied && query.data && (
            <p className="mt-5 text-sm text-muted-foreground">
              {destination
                ? latest
                  ? t(
                      "Choose a recovery point and copy it to your external storage.",
                      "Wähle einen Wiederherstellungspunkt und sichere ihn extern.",
                    )
                  : t(
                      "New backups will also be copied to your external storage.",
                      "Neue Backups werden auch extern gesichert.",
                    )
                : t(
                    "Connect external storage to keep a copy if this server fails.",
                    "Verbinde einen externen Speicher, damit dir bei einem Serverausfall eine Kopie bleibt.",
                  )}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <WithHelp topic={t("Recovery points", "Gesicherte Stände")} text={t("Each entry is a copy from a specific time. Check its date and test result before restoring it.", "Jeder Eintrag ist eine Kopie von einem bestimmten Zeitpunkt. Prüfe Datum und Testergebnis vor der Wiederherstellung.")}>
            <CardTitle>{t("Recovery points", "Gesicherte Stände")}</CardTitle>
          </WithHelp>
          <CardDescription>
            {t(
              "Encrypted copies of your database, files and functions. Creating a backup pauses the database while its data is copied.",
              "Verschlüsselte Kopien deiner Datenbank, Dateien und Funktionen. Die Datenbank pausiert während der Datenkopie.",
            )}
          </CardDescription>
          <CardAction className="mt-2 sm:mt-0">
            <Button
              disabled={blocked || instance.status === "archived" || needsDatabaseStorage(instance.error)}
              onClick={() => onAction("backup")}
            >
              <DatabaseBackup data-icon="inline-start" />
              {t("Create backup", "Backup erstellen")}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {!instance.backups.length ? (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HardDrive />
                </EmptyMedia>
                <EmptyTitle>
                  {t("Your first backup", "Dein erstes Backup")}
                </EmptyTitle>
                <EmptyDescription>
                  {t(
                    "Create a backup before changing important data.",
                    "Erstelle ein Backup, bevor du wichtige Daten änderst.",
                  )}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            instance.backups.map((backup) => (
              <div
                key={backup.id}
                className="flex flex-wrap items-center justify-between gap-4 border-b py-4 last:border-b-0"
              >
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">
                      {new Date(backup.createdAt).toLocaleString(locale)}
                    </span>
                    <Badge variant={backup.status === "failed" ? "destructive" : "outline"}>
                      {backup.status === "ready"
                        ? backup.version === instance.version
                          ? t("Available", "Verfügbar")
                          : t("Different version", "Andere Version")
                        : backup.status === "creating"
                          ? t("Creating", "Wird erstellt")
                          : t("Incomplete", "Unvollständig")}
                    </Badge>
                  </div>
                  {backup.status === "ready" && backup.version !== instance.version && (
                    <p className="text-sm text-muted-foreground">
                      {t("This backup requires version", "Dieses Backup benötigt Version")} {backup.version}.
                    </p>
                  )}
                  <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                    <span>{formatBytes(backup.sizeBytes, locale)}</span>
                    <span>
                      {restoreFailed(backup.verification)
                        ? t("Restore test failed", "Wiederherstellungstest fehlgeschlagen")
                        : backup.verification?.restoredAt && !backup.verification.coverage
                          ? t("Repeat the restore test", "Wiederherstellung erneut testen")
                          : backup.verification?.restoredAt
                            ? t("Restore tested", "Wiederherstellung getestet")
                            : t("Restore not tested yet", "Wiederherstellung noch nicht getestet")}
                    </span>
                    <span>
                      {uploadFailed(backup.verification)
                        ? t("External copy failed", "Externe Kopie fehlgeschlagen")
                        : backup.verification?.offsiteAt && !verifiedCopy(backup.verification)
                          ? t(
                              "No verified copy at the current destination",
                              "Keine geprüfte Kopie am aktuellen Speicherziel",
                            )
                          : backup.verification?.offsiteAt
                            ? t("External copy verified", "Externe Kopie geprüft")
                            : t("Stored on this server", "Auf diesem Server gespeichert")}
                    </span>
                  </div>
                  {backup.verification?.coverage && !restoreFailed(backup.verification) && (
                    <p className="text-xs text-muted-foreground">
                      {backup.verification.coverage === "database-auth-storage-file"
                        ? t(
                            "Database, sign-in, file upload and one restored file tested.",
                            "Datenbank, Anmeldung, Upload und eine wiederhergestellte Datei geprüft.",
                          )
                        : t(
                            "Database, sign-in and file upload tested on an isolated copy.",
                            "Datenbank, Anmeldung und Upload an einer isolierten Kopie geprüft.",
                          )}
                    </p>
                  )}
                  {backup.verification?.error && (
                    <p className="text-sm text-destructive">
                      {supabaseOperationError(backup.verification.error, t)}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {destination &&
                    backup.status === "ready" &&
                    instance.status !== "archived" &&
                    !verifiedCopy(backup.verification) && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={blocked || modified}
                        onClick={() =>
                          setCopy({ ...destination, backupId: backup.id, createdAt: backup.createdAt })
                        }
                      >
                        {upload.isPending && upload.variables?.backupId === backup.id ? (
                          <Spinner />
                        ) : (
                          <CloudUpload data-icon="inline-start" />
                        )}
                        {t("Copy externally", "Extern sichern")}
                      </Button>
                    )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={
                      blocked ||
                      backup.status !== "ready" ||
                      backup.version !== instance.version ||
                      instance.status === "archived"
                    }
                    onClick={() => check.mutate(backup.id)}
                  >
                    {check.isPending && check.variables === backup.id ? (
                      <Spinner />
                    ) : (
                      <ShieldCheck data-icon="inline-start" />
                    )}
                    {t("Test restore", "Wiederherstellung testen")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={
                      blocked ||
                      backup.status !== "ready" ||
                      backup.version !== instance.version ||
                      instance.status === "archived"
                    }
                    onClick={() => onAction("restore", backup.id)}
                  >
                    {t("Restore", "Wiederherstellen")}
                  </Button>
                </div>
              </div>
            ))
          )}
          {testMemory ? (
            <Alert>
              <AlertDescription>
                {t(
                  "A separate restore test currently needs",
                  "Für einen getrennten Wiederherstellungstest sind derzeit",
                )}{" "}
                <strong>{formatBytes(testMemory, locale)}</strong>{" "}
                {t(
                  "of total memory. Add memory or test during maintenance with fewer databases running. Shelter won’t stop any automatically.",
                  "Arbeitsspeicher insgesamt nötig. Erweitere ihn oder teste im Wartungsfenster mit weniger laufenden Datenbanken. Shelter stoppt keine davon automatisch.",
                )}
              </AlertDescription>
            </Alert>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t(
                "A restore test starts a separate temporary instance and checks its availability. Your active data stays unchanged. The test needs free server capacity.",
                "Der Test startet eine getrennte temporäre Instanz und prüft ihre Verfügbarkeit. Deine aktiven Daten bleiben unverändert. Der Test benötigt freie Serverkapazität.",
              )}
            </p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Automatic backups", "Automatische Backups")}</CardTitle>
          <CardDescription>
            {t(
              "Choose when and where recovery points are saved.",
              "Lege fest, wann und wo Wiederherstellungspunkte gespeichert werden.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {query.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {t(
                  "Could not load the backup settings.",
                  "Die Backup-Einstellungen konnten nicht geladen werden.",
                )}
                <Button variant="outline" disabled={query.isFetching} onClick={() => query.refetch()}>
                  {t("Retry", "Erneut versuchen")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : !form ? (
            <Spinner />
          ) : (
            <form
              className="flex flex-col gap-5"
              onSubmit={(event) => {
                event.preventDefault();
                if (blocked || !modified) return;
                setNotice(false);
                if (form.enabled && (!query.data?.enabled || query.data.hourUtc !== form.hourUtc))
                  setConfirmSchedule(true);
                else save.mutate();
              }}
            >
              <FieldGroup>
                <Field orientation="horizontal">
                  <FieldLabel htmlFor="backup-enabled">{t("Daily backup", "Tägliches Backup")}</FieldLabel>
                  <Switch
                    disabled={save.isPending}
                    id="backup-enabled"
                    checked={form.enabled}
                    onCheckedChange={(enabled) => {
                      setNotice(false);
                      setForm({ ...form, enabled });
                    }}
                  />
                </Field>
                <Field orientation="horizontal">
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <FieldLabel htmlFor="backup-verify-weekly">
                      {t("Weekly restore test", "Wöchentlicher Wiederherstellungstest")}
                    </FieldLabel>
                    <FieldDescription>
                      {t(
                        "Starts a separate temporary instance after a backup. Requires additional free memory and disk space.",
                        "Startet nach einem Backup eine getrennte temporäre Instanz. Benötigt zusätzlich freien Arbeitsspeicher und Speicherplatz.",
                      )}
                    </FieldDescription>
                  </div>
                  <Switch
                    disabled={save.isPending}
                    id="backup-verify-weekly"
                    checked={form.verifyWeekly}
                    onCheckedChange={(verifyWeekly) => {
                      setNotice(false);
                      setForm({ ...form, verifyWeekly });
                    }}
                  />
                </Field>
                <Field>
                  <WithHelp topic="UTC" text={t("UTC is a fixed reference time. Your local time can change with daylight saving time.", "UTC ist eine feste Weltzeit. In Deutschland ist es im Winter eine Stunde später, im Sommer zwei.")}>
                    <FieldLabel htmlFor="backup-hour">{t("Start time (UTC)", "Startzeit (UTC)")}</FieldLabel>
                  </WithHelp>
                  <NativeSelect
                    disabled={save.isPending}
                    id="backup-hour"
                    value={form.hourUtc}
                    onChange={(event) => {
                      setNotice(false);
                      setForm({ ...form, hourUtc: Number(event.target.value) });
                    }}
                  >
                    {Array.from({ length: 24 }, (_, hour) => (
                      <NativeSelectOption key={hour} value={hour}>
                        {String(hour).padStart(2, "0")}:00 UTC
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  {query.data?.nextAt && form.enabled && query.data.hourUtc === form.hourUtc && (
                    <FieldDescription>
                      {t("Next backup:", "Nächstes Backup:")} {new Date(query.data.nextAt).toLocaleString(locale)}
                    </FieldDescription>
                  )}
                </Field>
                <Field>
                  <FieldLabel htmlFor="backup-destination">{t("Storage", "Speicherziel")}</FieldLabel>
                  <NativeSelect
                    disabled={save.isPending}
                    id="backup-destination"
                    value={form.destination}
                    onChange={(event) => {
                      setNotice(false);
                      setForm({
                        ...form,
                        destination: event.target.value as "local" | "s3",
                      });
                    }}
                  >
                    <NativeSelectOption value="local">{t("This server", "Dieser Server")}</NativeSelectOption>
                    <NativeSelectOption value="s3">
                      {t("This server + S3 storage", "Dieser Server + S3-Speicher")}
                    </NativeSelectOption>
                  </NativeSelect>
                  <FieldDescription>
                    {t(
                      "Keep an external copy of Shelter’s recovery material as well. Backups are never automatically deleted.",
                      "Bewahre auch Shelters Wiederherstellungsdaten extern auf. Backups werden nicht automatisch gelöscht.",
                    )}
                  </FieldDescription>
                </Field>
                {form.destination === "local" && destination && (
                  <Alert>
                    <AlertDescription>
                      {t(
                        "Once saved, new backups will stay on this server. Copies already in external storage will remain there.",
                        "Nach dem Speichern bleiben neue Backups auf diesem Server. Vorhandene externe Kopien bleiben erhalten.",
                      )}
                    </AlertDescription>
                  </Alert>
                )}
                {form.destination === "s3" &&
                  (destination && !editingStorage ? (
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 text-sm [overflow-wrap:anywhere]">{destination.storageTarget}</p>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={save.isPending}
                        onClick={() => setEditingStorage(true)}
                      >
                        {t("Edit storage", "Speicherziel bearbeiten")}
                      </Button>
                    </div>
                  ) : (
                    <FieldGroup className="grid gap-4 sm:grid-cols-2">
                      {(
                        [
                          ["endpoint", t("S3 endpoint", "S3-Endpunkt")],
                          ["region", t("Region", "Region")],
                          ["bucket", t("Bucket", "Bucket")],
                          ["accessKeyId", t("Access key ID", "Access-Key-ID")],
                          ["secretAccessKey", t("Secret access key", "Geheimer Zugriffsschlüssel")],
                        ] as const
                      ).map(([key, label]) => (
                        <Field
                          key={key}
                          className={key === "region" || key === "bucket" ? "" : "sm:col-span-2"}
                        >
                          <FieldLabel htmlFor={`backup-${key}`}>{label}</FieldLabel>
                          <Input
                            disabled={save.isPending}
                            id={`backup-${key}`}
                            type={key === "secretAccessKey" ? "password" : "text"}
                            autoComplete="off"
                            value={form.s3?.[key] ?? ""}
                            onChange={(e) => updateS3(key, e.target.value)}
                            required={key !== "secretAccessKey" || !reuseSecret}
                          />
                          {key === "secretAccessKey" && reuseSecret && (
                            <FieldDescription>
                              {t(
                                "Leave blank to keep the saved key.",
                                "Leer lassen, um den gespeicherten Schlüssel zu behalten.",
                              )}
                            </FieldDescription>
                          )}
                        </Field>
                      ))}
                      {destination && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="w-fit sm:col-span-2"
                          disabled={save.isPending}
                          onClick={() => {
                            setForm({ ...form, s3: query.data?.s3 ?? null });
                            setEditingStorage(false);
                          }}
                        >
                          {t("Cancel editing", "Bearbeiten abbrechen")}
                        </Button>
                      )}
                    </FieldGroup>
                  ))}
              </FieldGroup>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={blocked || !modified}>
                  {save.isPending ? <Spinner /> : <CalendarClock data-icon="inline-start" />}
                  {t("Save backup settings", "Backup-Einstellungen speichern")}
                </Button>
                {form.destination === "s3" && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={blocked || modified}
                    onClick={() => check.mutate(null)}
                  >
                    {t("Test storage", "Speicherziel testen")}
                  </Button>
                )}
              </div>
              {notice && (
                <p role="status" className="text-sm xl:col-span-2">
                  {t("Backup settings saved.", "Backup-Einstellungen gespeichert.")}
                </p>
              )}
            </form>
          )}
        </CardContent>
      </Card>
      <AlertDialog
        open={!!copy}
        onOpenChange={(open) => {
          if (!open) setCopy(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("Copy this backup to external storage?", "Dieses Backup extern sichern?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "Shelter sends an encrypted copy to the saved storage. The database stays available.",
                "Shelter sendet eine verschlüsselte Kopie an den hinterlegten Speicher. Die Datenbank bleibt verfügbar.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {copy && (
            <dl className="grid gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">{t("Recovery point", "Wiederherstellungspunkt")}</dt>
                <dd className="font-medium [overflow-wrap:anywhere]">
                  {instance.name} · {new Date(copy.createdAt).toLocaleString(locale)}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("Destination", "Speicherziel")}</dt>
                <dd className="font-medium [overflow-wrap:anywhere]">{copy.storageTarget}</dd>
              </div>
            </dl>
          )}
          {copyChanged && (
            <Alert variant="destructive">
              <AlertDescription>
                {t(
                  "The backup or destination changed. Close this dialog and review the current details.",
                  "Backup oder Speicherziel haben sich geändert. Schließe diesen Dialog und prüfe die aktuellen Angaben.",
                )}
              </AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel", "Abbrechen")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={blocked || modified || !copy || !!copyChanged}
              onClick={() => {
                if (copy) upload.mutate(copy);
              }}
            >
              {t("Copy backup", "Backup kopieren")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmSchedule} onOpenChange={setConfirmSchedule}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Schedule a daily pause?", "Tägliche Pause einplanen?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "Backups can start during the hour beginning at",
                "Das tägliche Zeitfenster für den Backup-Start beginnt um",
              )}{" "}
              {String(form?.hourUtc).padStart(2, "0")}:00 UTC.{" "}
              {t(
                "The database pauses during the backup. Missed windows are skipped.",
                "Die Datenbank pausiert während des Backups. Verpasste Zeitfenster werden übersprungen.",
              )}{" "}
              {t(
                "Choose a quiet hour. Apps may be temporarily unavailable.",
                "Wähle eine ruhige Stunde. Apps können kurzzeitig nicht erreichbar sein.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <BackupImpact instance={instance} apps={apps} />
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel", "Abbrechen")}</AlertDialogCancel>
            <AlertDialogAction disabled={blocked} onClick={() => save.mutate()}>
              {t("Schedule backup", "Backup einplanen")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {(conflict || actionError || job?.status === "failed") && (
        <Alert variant="destructive" className="xl:col-span-2">
          <AlertDescription>
            {changed
              ? supabaseOperationError("BACKUP_POLICY_CHANGED", t)
              : actionError
                ? supabaseErrorMessage(actionError, t)
                : supabaseOperationError(job?.error ?? null, t)}
            {conflict && (
              <Button
                variant="outline"
                size="sm"
                className="mt-2 h-auto whitespace-normal"
                disabled={pending || query.isFetching}
                onClick={reload}
              >
                {query.isFetching && <Spinner />}
                {modified
                  ? t("Discard edits and reload", "Änderungen verwerfen und neu laden")
                  : t("Reload settings", "Einstellungen neu laden")}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {!conflict && job?.status === "ready" && (
        <p role="status" className="text-sm xl:col-span-2">
          {job.operation?.kind === "backup-upload"
            ? t("External copy verified.", "Externe Kopie geprüft.")
            : t("Verification completed successfully.", "Prüfung erfolgreich abgeschlossen.")}
        </p>
      )}
    </div>
  );
}
