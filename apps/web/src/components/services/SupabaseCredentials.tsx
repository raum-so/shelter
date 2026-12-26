import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@/api/client";
import type { SupabaseCredentials as Credentials } from "@/api/supabase-types";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "@/components/ui/accordion";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel, FieldDescription } from "@/components/ui/field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { supabaseErrorMessage } from "@/lib/supabase-errors";
export function SupabaseCredentials({ id, busy }: { id: string; busy: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Accordion type="single" collapsible onValueChange={(value) => setOpen(Boolean(value))}>
      <AccordionItem value="credentials" className="border-0">
        <AccordionTrigger className="py-0">{t("Connection credentials", "Zugangsdaten")}</AccordionTrigger>
        <AccordionContent className="pt-5 pb-0">
          {/* Discard pending reveals immediately on close or a lifecycle change. */}
          {open &&
            (busy ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t(
                  "Wait for the current operation to finish.",
                  "Warte, bis der laufende Vorgang abgeschlossen ist.",
                )}
              </p>
            ) : (
              <CredentialForm key={id} id={id} />
            ))}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

function CredentialForm({ id }: { id: string }) {
  const { t } = useI18n();
  const [password, setPassword] = useState("");
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  useEffect(() => {
    if (!credentials) return;
    const timer = setTimeout(() => setCredentials(null), 60000);
    return () => clearTimeout(timer);
  }, [credentials]);
  async function copy(label: string, value: string) {
    setCopied(null);
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <form
        className="flex max-w-xl flex-col items-start gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (pending || !password) return;
          setPending(true);
          setCredentials(null);
          setCopied(null);
          setCopyFailed(false);
          setError(null);
          void api
            .supabaseCredentials(id, password)
            .then(setCredentials)
            .catch(setError)
            .finally(() => {
              setPending(false);
              setPassword("");
            });
        }}
      >
        <Field>
          <FieldLabel htmlFor="supabase-password">
            {t("Current Shelter password", "Aktuelles Shelter-Passwort")}
          </FieldLabel>
          <Input
            id="supabase-password"
            type="password"
            value={password}
            disabled={pending}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
          <FieldDescription>
            {t(
              "Visible for one minute. Keep administrative keys out of browser code.",
              "Eine Minute sichtbar. Administrationsschlüssel gehören nicht in Browser-Code.",
            )}
          </FieldDescription>
        </Field>
        <Button type="submit" variant="outline" disabled={pending || !password}>
          {pending && <Spinner />}
          {t("Reveal credentials", "Zugangsdaten anzeigen")}
        </Button>
      </form>
      {Boolean(error) && (
        <Alert variant="destructive">
          <AlertDescription>{supabaseErrorMessage(error, t)}</AlertDescription>
        </Alert>
      )}
      {credentials && (
        <>
          <div className="grid gap-5 sm:grid-cols-2">
            {(
              [
                ["apiUrl", t("App address", "App-Adresse"), false],
                ...(credentials.publishableKey
                  ? [
                      ["publishableKey", t("Public app key", "Öffentlicher App-Schlüssel"), true] as const,
                      ["anonKey", t("Legacy app key", "Bisheriger App-Schlüssel"), true] as const,
                    ]
                  : [["anonKey", t("Public app key", "Öffentlicher App-Schlüssel"), true] as const]),
                [
                  "serviceRoleKey",
                  t("Administrator key · server only", "Administratorschlüssel · nur für Server"),
                  true,
                ],
                ["studioUsername", t("Studio username", "Studio-Benutzername"), false],
                ["studioPassword", t("Studio password", "Studio-Passwort"), true],
                ["databaseUser", t("Database user", "Datenbank-Benutzer"), false],
                ["databaseName", t("Database name", "Datenbank-Name"), false],
                ["databasePassword", t("Database password", "Datenbank-Passwort"), true],
                ["databasePort", t("Database port · SSH tunnel", "Datenbank-Port · SSH-Tunnel"), false],
              ] as const
            ).map(([key, label, secret]) => (
              <Field key={key}>
                <FieldLabel htmlFor={`credential-${key}`}>{label}</FieldLabel>
                <div className="flex min-w-0 items-center gap-2">
                  <Input
                    id={`credential-${key}`}
                    value={String(credentials[key] ?? "—")}
                    type={secret ? "password" : "text"}
                    readOnly
                    autoComplete="off"
                    data-1p-ignore
                    className="min-w-0"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    disabled={credentials[key] == null}
                    aria-label={t("Copy {label}", "{label} kopieren", { label })}
                    onClick={() => void copy(label, String(credentials[key]))}
                  >
                    {copied === label ? <Check /> : <Copy />}
                  </Button>
                </div>
              </Field>
            ))}
            {copied && (
              <p role="status" className="text-sm text-muted-foreground">
                {t("{label} copied", "{label} kopiert", { label: copied })}
              </p>
            )}
          </div>
          {copyFailed && (
            <Alert variant="destructive">
              <AlertDescription>
                {t(
                  "Clipboard unavailable. Select the value and copy it manually.",
                  "Zwischenablage nicht verfügbar. Markiere den Wert und kopiere ihn manuell.",
                )}
              </AlertDescription>
            </Alert>
          )}
          <Button variant="outline" onClick={() => setCredentials(null)}>
            {t("Hide credentials", "Zugangsdaten ausblenden")}
          </Button>
        </>
      )}
    </div>
  );
}
