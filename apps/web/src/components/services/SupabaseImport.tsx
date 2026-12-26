import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, Copy } from "lucide-react";
import { api } from "@/api/client";
import type { SupabaseInstance } from "@/api/supabase-types";
import { useI18n } from "@/i18n";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

interface Report {
  stage: "before" | "after";
  blockers: string[];
  unavailable: string[];
  extensions: string[];
  schemas: string[];
  totals: { key: string; source: number; target: number }[];
  sourceVersion: number;
  targetVersion: number;
}

export function parseInventory(raw: string) {
  const json: unknown = JSON.parse(raw);
  const row: unknown = Array.isArray(json) && json.length === 1 ? json[0] : json;
  const value = typeof row === "object" && row && "inventory" in row ? row.inventory : row;
  const data = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>;
  const numbers = ["postgres", "tables", "users", "buckets", "objects"];
  const lists = ["schemas", "extensions"];
  if (
    !data ||
    typeof data !== "object" ||
    Object.keys(data).length !== 7 ||
    numbers.some((k) => !Number.isSafeInteger(data[k])) ||
    lists.some(
      (k) =>
        !Array.isArray(data[k]) ||
        data[k].length > 256 ||
        data[k].some((item: unknown) => typeof item !== "string" || !/^[A-Za-z0-9._$-]{1,63}$/.test(item)),
    )
  )
    throw new Error("INVALID_INVENTORY");
  return data;
}

export function SupabaseImport({ instance, busy }: { instance: SupabaseInstance; busy: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false),
    [copied, setCopied] = useState(false),
    [failed, setFailed] = useState(false);
  const [jobId, setJobId] = useState(""),
    [after, setAfter] = useState(false);
  const sql = useQuery({
    queryKey: ["supabase-inventory-sql"],
    queryFn: api.supabaseInventorySql,
    enabled: open,
  });
  const submit = useMutation({
    gcTime: 0,
    mutationFn: (form: FormData) =>
      api.reviewSupabaseImport(instance.id, {
        inventory: parseInventory(String(form.get("inventory"))),
        functions: Number(form.get("functions")),
        redirects: String(form.get("redirects"))
          .split("\n")
          .map((v) => v.trim())
          .filter(Boolean),
        stage: after ? "after" : "before",
      }),
    onSuccess: (data) => setJobId(data.jobId),
  });
  const result = useQuery({
    queryKey: ["import-report", instance.id, jobId],
    enabled: !!jobId,
    queryFn: () => api.supabaseOperationResult<Report & { error?: string }>(instance.id, jobId),
    refetchInterval: (query) => (query.state.data?.result || query.state.error ? false : 2000),
    retry: 1,
  });
  const report = result.data?.result;
  const waiting = submit.isPending || (!!jobId && !report && !result.isError);
  const labels: Record<string, string> = {
    ALREADY_LINKED: t(
      "Use a new database without a connected app.",
      "Verwende eine neue Datenbank ohne verbundene App.",
    ),
    NOT_EMPTY: t(
      "The destination already contains data. Use a fresh instance.",
      "Das Ziel enthält bereits Daten. Verwende eine neue Instanz.",
    ),
    NEWER_POSTGRES: t(
      "The source uses a newer PostgreSQL version.",
      "Die Quelle nutzt eine neuere PostgreSQL-Version.",
    ),
    MISSING_EXTENSION: t(
      "Extensions are unavailable on this server.",
      "Erweiterungen fehlen auf diesem Server.",
    ),
    REDIRECT_LIMIT: t("Review the number of sign-in destinations.", "Prüfe die Anzahl der Anmeldeziele."),
    INVENTORY_MISMATCH: t(
      "The inventories differ. Keep the source active while you reconcile them.",
      "Die Bestände weichen ab. Lass die Quelle bis zur Klärung aktiv.",
    ),
    tables: t("Public tables", "Tabellen in public"),
    users: t("Users", "Nutzer"),
    buckets: t("Buckets", "Buckets"),
    objects: t("Stored files", "Dateien"),
    functions: t("Functions", "Funktionen"),
    redirects: t("Sign-in destinations", "Anmeldeziele"),
  };
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card>
        <CardHeader>
          <CardTitle>
            <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 text-left">
              {t("Review migration", "Umzug prüfen")}
              <ChevronDown className="size-4" />
            </CollapsibleTrigger>
          </CardTitle>
          <CardDescription>
            {t(
              "Compare inventories before switching apps. This check does not transfer data, files or functions.",
              "Vergleiche vor dem Wechsel die Bestände. Diese Prüfung überträgt keine Daten, Dateien oder Funktionen.",
            )}
          </CardDescription>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="grid gap-5">
            <p className="text-sm text-muted-foreground">
              {t(
                "Use a separate, empty destination. Run this query in the source SQL editor and paste only the JSON result. Keep credentials and database dumps outside Shelter.",
                "Verwende ein separates, leeres Ziel. Führe die Abfrage im SQL-Editor der Quelle aus und füge nur das JSON-Ergebnis ein. Zugangsdaten und Datenbankexporte bleiben außerhalb von Shelter.",
              )}
            </p>
            <div className="grid gap-2">
              <Button
                type="button"
                className="w-fit"
                variant="outline"
                size="sm"
                disabled={!sql.data}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(sql.data!.sql);
                    setCopied(true);
                    setFailed(false);
                  } catch {
                    setFailed(true);
                  }
                }}
              >
                <Copy data-icon="inline-start" />
                {copied ? t("Copied", "Kopiert") : t("Copy inventory query", "Prüfabfrage kopieren")}
              </Button>
              {sql.isError && (
                <Button variant="link" onClick={() => sql.refetch()}>
                  {t("Retry", "Erneut versuchen")}
                </Button>
              )}
              {failed && (
                <pre className="max-h-44 overflow-auto rounded-lg bg-muted p-3 text-xs">{sql.data?.sql}</pre>
              )}
            </div>
            <form
              className="grid gap-4"
              onChange={() => {
                setJobId("");
                submit.reset();
              }}
              onSubmit={(event) => {
                event.preventDefault();
                if (!waiting && !busy) {
                  setJobId("");
                  submit.mutate(new FormData(event.currentTarget));
                }
              }}
            >
              <fieldset disabled={waiting}>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="source-report">
                      {t("Source inventory", "Bestand der Quelle")}
                    </FieldLabel>
                    <Textarea
                      id="source-report"
                      name="inventory"
                      maxLength={32768}
                      required
                      autoComplete="off"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="source-count">
                      {t("Number of Edge Functions", "Anzahl der Edge Functions")}
                    </FieldLabel>
                    <Input
                      type="number"
                      id="source-count"
                      name="functions"
                      min={0}
                      defaultValue={0}
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="source-redirects">
                      {t(
                        "Sign-in destinations, one HTTPS address per line",
                        "Anmeldeziele, eine HTTPS-Adresse pro Zeile",
                      )}
                    </FieldLabel>
                    <Textarea id="source-redirects" name="redirects" maxLength={16384} />
                  </Field>
                  <Field orientation="horizontal">
                    <Checkbox
                      id="migration-stage"
                      checked={after}
                      onCheckedChange={(v) => {
                        setAfter(v === true);
                        setJobId("");
                      }}
                    />
                    <FieldLabel htmlFor="migration-stage">
                      {t("Data has already been copied", "Daten wurden bereits kopiert")}
                    </FieldLabel>
                  </Field>
                </FieldGroup>
              </fieldset>
              <Button
                className="w-fit"
                variant="outline"
                disabled={waiting || busy || instance.status !== "running"}
              >
                {waiting
                  ? t("Checking…", "Prüfung läuft…")
                  : t("Compare inventories", "Bestände vergleichen")}
              </Button>
              {instance.status !== "running" && (
                <p className="text-sm text-muted-foreground">
                  {t("Start the destination first.", "Starte zuerst die Zielinstanz.")}
                </p>
              )}
            </form>
            {(submit.isError || result.isError || report?.error) && (
              <p role="alert" className="text-sm text-destructive">
                {t(
                  "Check the inventory, addresses and destination, then retry.",
                  "Prüfe Bestand, Adressen und Ziel und versuche es erneut.",
                )}
              </p>
            )}
            {jobId && report && !report.error && (
              <div className="grid min-w-0 gap-4 text-sm" role="status">
                <p className="font-medium">
                  PostgreSQL {report.sourceVersion} → {report.targetVersion}
                </p>
                <dl className="divide-y">
                  {report.totals.map((row) => (
                    <div key={row.key} className="flex justify-between gap-2 py-2">
                      <dt>{labels[row.key]}</dt>
                      <dd className="font-mono">
                        {row.source} → {row.target}
                      </dd>
                    </div>
                  ))}
                </dl>
                {!!report.schemas.length && (
                  <p className="break-all">
                    {t("Missing schemas", "Fehlende Schemas")} · {report.schemas.join(", ")}
                  </p>
                )}
                {!!report.extensions.length && (
                  <p className="break-all">
                    {t("Missing extensions", "Fehlende Erweiterungen")} · {report.extensions.join(", ")}
                  </p>
                )}
                {report.blockers.map((code) => (
                  <p key={code} className="text-destructive">
                    {labels[code]} {code === "MISSING_EXTENSION" && report.unavailable.join(", ")}
                  </p>
                ))}
                {!report.blockers.length && (
                  <p>
                    {t(
                      "The inventory matches. Counts alone cannot confirm the contents, sign-in or access rules.",
                      "Die Bestände stimmen überein. Gleiche Anzahlen bestätigen weder Inhalte noch Anmeldung oder Zugriffsregeln.",
                    )}
                  </p>
                )}
                <a
                  className="underline underline-offset-4"
                  href="https://supabase.com/docs/guides/self-hosting/restore-from-platform"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("Supabase migration instructions", "Supabase-Migrationsanleitung")}
                </a>
                <ol className="grid list-decimal gap-2 pl-4 text-muted-foreground">
                  <li>
                    {t(
                      "Back up the source. Copy roles, schema and data to the test instance.",
                      "Sichere die Quelle. Kopiere Rollen, Schema und Daten in die Testinstanz.",
                    )}
                  </li>
                  <li>
                    {t(
                      "Copy files separately. Deploy functions and configure sign-in and email.",
                      "Kopiere Dateien separat. Stelle Funktionen bereit und richte Anmeldung und E-Mail ein.",
                    )}
                  </li>
                  <li>
                    {t(
                      "Check rows, file downloads, policies, sign-in, callback and password reset. Compare again.",
                      "Prüfe Datensätze, Downloads, Richtlinien, Anmeldung, Rückleitung und Passwort-Reset. Vergleiche erneut.",
                    )}
                  </li>
                  <li>
                    {t(
                      "Pause writes, sync final changes and verify a recovery point before connecting the app. Retain the source.",
                      "Pausiere Schreibzugriffe, gleiche Änderungen ab und prüfe eine Sicherung vor dem Verbinden. Behalte die Quelle.",
                    )}
                  </li>
                </ol>
              </div>
            )}
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}
