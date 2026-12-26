import { useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "@/api/client";
import type { SupabaseInstance } from "@/api/supabase-types";
import type { SupabaseSmtpInput } from "@/api/smtp-types";
import { useI18n } from "@/i18n";
import { smtpError } from "@/lib/smtp-errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldDescription,
} from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";

export function SupabaseSmtpSettings({
  instance,
  busy,
}: {
  instance: SupabaseInstance;
  busy: boolean;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const id = useId();
  const current =
    instance.settings.smtpSource ??
    (instance.settings.smtp ? "custom" : "disabled");
  const [source, setSource] = useState(current);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [password, setPassword] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const testOnly = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "test";
    const data = new FormData(event.currentTarget);
    const input: SupabaseSmtpInput =
      source === "custom"
        ? {
            source,
            smtp: {
              host: String(data.get("host")),
              port: 465,
              user: String(data.get("user")),
              fromEmail: String(data.get("fromEmail")),
              fromName: String(data.get("fromName")),
              ...(password ? { password } : {}),
            },
          }
        : { source };
    setSaving(true);
    setError(null);
    setNotice("");
    try {
      if (testOnly) {
        await api.testSupabaseSender(instance.id,input);
        setNotice(t("The sender accepted the test. Check your admin inbox before saving.","Der Absender hat die Testmail angenommen. Prüfe vor dem Speichern dein Admin-Postfach."));
        return;
      }
      await api.selectSupabaseSmtp(instance.id, input);
      setEditing(false);
      setNotice(t("Your email settings will be updated shortly.", "Die E-Mail-Einstellungen werden in Kürze übernommen."));
      await Promise.all([
        client.invalidateQueries({ queryKey: ["supabase"] }),
        client.invalidateQueries({ queryKey: ["smtp"] }),
      ]);
    } catch (failure) {
      setError(failure);
    } finally {
      if (!testOnly) setPassword("");
      setSaving(false);
    }
  }
  const smtp = current === "custom" ? instance.settings.smtp : undefined;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm font-medium">
        {t("Mail server", "Mailserver")}:{" "}
        {current === "global"
          ? t("Shared mail server", "Gemeinsamer Mailserver")
          : current === "custom"
            ? t("Separate mail server", "Eigener Mailserver")
            : t("Disabled", "Deaktiviert")}
        {instance.settings.smtpPending
          ? ` · ${t("Update pending", "Aktualisierung ausstehend")}`
          : ""}
      </p>
      {instance.status !== "archived" && !editing && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setSource(current);
              setEditing(true);
              setError(null);
              setNotice("");
            }}
          >
            {t("Edit email settings", "E-Mail-Einstellungen bearbeiten")}
          </Button>
          <Button asChild variant="ghost">
            <Link to="/settings/smtp">
              {t("Shared email settings", "Gemeinsamer Mailserver")}
            </Link>
          </Button>
        </div>
      )}
      {editing && (
        <form onChange={()=>setNotice("")} onSubmit={save} className="flex max-w-2xl flex-col gap-5">
          <fieldset disabled={busy || saving} className="flex flex-col gap-4">
            <FieldGroup className="grid sm:grid-cols-2">
              <Field className="sm:col-span-2">
                <FieldLabel htmlFor={`${id}-source`}>
                  {t("Mail server", "Mailserver")}
                </FieldLabel>
                <NativeSelect
                  id={`${id}-source`}
                  value={source}
                  onChange={(event) => {
                    setSource(event.target.value as typeof source);
                    setPassword("");
                  }}
                >
                  <NativeSelectOption value="global">
                    {t("Use shared mail server", "Gemeinsamer Mailserver")}
                  </NativeSelectOption>
                  <NativeSelectOption value="custom">
                    {t("Separate mail server", "Eigener Mailserver")}
                  </NativeSelectOption>
                  <NativeSelectOption value="disabled">
                    {t("Disable email", "E-Mail deaktivieren")}
                  </NativeSelectOption>
                </NativeSelect>
                <FieldDescription>
                  {t(
                    "Own settings apply only to this instance. Saving verifies the connection and briefly restarts its Auth service. Stopped instances stay stopped.",
                    "Ein eigener Mailserver gilt nur für diese Datenbank. Beim Speichern prüft Shelter die Verbindung und startet den Anmeldedienst kurz neu. Gestoppte Datenbanken bleiben gestoppt.",
                  )}
                </FieldDescription>
              </Field>
              {source === "custom" && (
                <>
                  {(
                    [
                      ["host", t("Mail server address (SMTP)", "Adresse des Mailservers (SMTP)"), "text", smtp?.host],
                      [
                        "user",
                        t("SMTP username", "SMTP-Benutzername"),
                        "text",
                        smtp?.user,
                      ],
                      [
                        "fromEmail",
                        t("Sender email", "Absender-E-Mail"),
                        "email",
                        smtp?.adminEmail,
                      ],
                      [
                        "fromName",
                        t("Sender name", "Absendername"),
                        "text",
                        smtp?.sender,
                      ],
                    ] as const
                  ).map(([name, label, type, value]) => (
                    <Field key={name}>
                      <FieldLabel htmlFor={`${id}-${name}`}>{label}</FieldLabel>
                      <Input
                        id={`${id}-${name}`}
                        name={name}
                        type={type}
                        defaultValue={value ?? ""}
                        required
                        maxLength={
                          name === "host"
                            ? 253
                            : name === "fromEmail"
                              ? 320
                              : name === "fromName"
                                ? 160
                                : 4096
                        }
                      />
                    </Field>
                  ))}
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor={`${id}-password`}>
                      {t(
                        "SMTP password / API key",
                        "SMTP-Passwort / API-Schlüssel",
                      )}
                    </FieldLabel>
                    <Input
                      id={`${id}-password`}
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      autoComplete="new-password"
                      maxLength={4096}
                      required={!smtp}
                    />
                    <FieldDescription>
                      {t(
                        "Leave empty to keep the password for the same server and username. TLS on port 465 is required.",
                        "Leer lassen, um das Passwort für denselben Server und Benutzer zu behalten. TLS auf Port 465 ist erforderlich.",
                      )}
                    </FieldDescription>
                  </Field>
                </>
              )}
            </FieldGroup>
            <div className="flex flex-wrap gap-2">
              <Button type="submit">
                {saving && <Spinner />}
                {t("Save email settings", "E-Mail-Einstellungen speichern")}
              </Button>
              {source!=="disabled" && <Button variant="outline" type="submit" value="test">
                {t("Send test to my inbox","Testmail an mich senden")}
              </Button>}
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  setPassword("");
                  setError(null);
                }}
              >
                {t("Cancel", "Abbrechen")}
              </Button>
            </div>
          </fieldset>
        </form>
      )}
      {error != null && (
        <Alert variant="destructive">
          <AlertDescription>{smtpError(error, t)}</AlertDescription>
        </Alert>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
    </div>
  );
}
