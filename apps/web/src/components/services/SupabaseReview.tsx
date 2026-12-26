import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useExpertMode } from '@/components/ExpertMode';
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { api } from "@/api/client";
import type { SupabaseConnectionInput } from "@/api/supabase-types";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";

export function useConnectionReview(
  input: SupabaseConnectionInput & { instanceId?: string },
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["supabase-connection-review", input],
    queryFn: async ({ signal }) => {
      // Keep submission disabled immediately, and avoid sending intermediate edits.
      if (input.urlVariable || input.keyVariable) {
        await new Promise((resolve) => setTimeout(resolve, 180));
        signal.throwIfAborted();
      }
      return api.previewSupabaseConnection(input, signal);
    },
    enabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function PublicationChoice({ id, publish, onChange, disabled }: {
  id: string; publish: boolean; onChange: (value: boolean) => void; disabled: boolean;
}) {
  const { t } = useI18n();
  const options = [
    ["prepare", t("Prepare for the next publication", "Für die nächste Veröffentlichung vorbereiten")],
    ["publish", t("Publish and test now", "Jetzt veröffentlichen und testen")],
  ] as const;
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-2 text-sm font-medium">{t("When should the app change?", "Wann soll sich die App ändern?")}</legend>
      <RadioGroup disabled={disabled} value={publish ? "publish" : "prepare"} onValueChange={value => onChange(value === "publish")}
        aria-label={t("Publication", "Veröffentlichung")}>
        {options.map(([value, name]) => (
          <label key={value} htmlFor={id + "-" + value}
            className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm leading-5 has-[[aria-checked=true]]:border-primary/50 has-[[aria-checked=true]]:bg-primary/5">
            <RadioGroupItem value={value} id={id + "-" + value} className="mt-0.5" />
            {name}
          </label>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

export function SupabaseReview({
  review,
  consent,
  onConsent,
  id,
  publish,
  children,
}: {
  review: ReturnType<typeof useConnectionReview>;
  consent: string;
  onConsent: (revision: string) => void;
  id: string;
  publish: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const { expert } = useExpertMode();
  const data = review.isError ? undefined : review.data;
  return (
    <div className="grid min-w-0 gap-3 text-sm">
      {review.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {t(
            "Couldn’t review the connection. Check the app and variable names.",
            "Verbindung konnte nicht geprüft werden. Prüfe App und Variablennamen.",
          )}
          <Button size="sm" type="button" variant="link" onClick={() => review.refetch()}>
            {t("Retry", "Erneut versuchen")}
          </Button>
        </p>
      ) : !data ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          {t("Checking connection…", "Verbindung wird geprüft…")}
        </p>
      ) : (
        <>
          {data.addRedirect && (
            <div className="grid min-w-0 gap-1">
              <span>{t("Add sign-in destination", "Anmeldeziel hinzufügen")}</span>
              <span className="break-all font-mono text-xs text-muted-foreground">{data.addRedirect}</span>
              <span className="text-xs text-muted-foreground">
                {t(
                  "Other destinations stay in place. Sign-in may pause briefly.",
                  "Bestehende Ziele bleiben erhalten. Die Anmeldung kann kurz pausieren.",
                )}
              </span>
            </div>
          )}
          {data.replacement && (
            <Field orientation="horizontal">
              <Checkbox
                id={id + "-replace"}
                checked={consent === data.revision}
                onCheckedChange={(value) => onConsent(value === true ? data.revision : "")}
              />
              <FieldLabel htmlFor={id + "-replace"} className="min-w-0 flex-wrap break-all">
                {t("Replace existing Supabase settings", "Bestehende Supabase-Einstellungen ersetzen")}{" "}
                {data.conflicts.join(", ")}
              </FieldLabel>
            </Field>
          )}
          <div className="grid min-w-0 gap-1 text-sm text-muted-foreground" aria-live="polite">
            <p className="break-words font-medium text-foreground [overflow-wrap:anywhere]">
              {data.projectName}
              {publish && <> · {data.source === "git"
                ? t("Latest commit on", "Letzter Commit auf") + " " + data.branch
                : t("Current project upload", "Aktueller Projekt-Upload")}</>}
            </p>
            <p>{publish
              ? t("Shelter publishes this version and tests whether the live app can reach Supabase. Previews stay separate.",
                  "Shelter veröffentlicht diese Version und prüft, ob die Live-App Supabase erreicht. Vorschauen bleiben getrennt.")
              : t("Shelter saves the settings. The live app stays as it is until the next publication.",
                  "Shelter speichert die Einstellungen. Die Live-App bleibt bis zur nächsten Veröffentlichung unverändert.")}</p>
          </div>
          {data.busy && (
            <p className="text-sm text-muted-foreground" role="status">
              {t(
                "A deployment is running. Refresh after it finishes.",
                "Eine Veröffentlichung läuft. Aktualisiere die Prüfung danach.",
              )}
              <Button variant="link" size="sm" type="button" onClick={() => review.refetch()}>
                {t("Refresh", "Aktualisieren")}
              </Button>
            </p>
          )}
        </>
      )}
      {(children || data) && (
        <Collapsible defaultOpen={expert}>
          <CollapsibleTrigger asChild>
            <Button type="button" size="sm" variant="ghost" className="-ml-2">
              <ChevronDown data-icon="inline-start" />
              {t("Review changes", "Änderungen ansehen")}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="grid min-w-0 gap-2 pt-2 text-xs text-muted-foreground">
            <p>
              {t(
                "Only the API address and public key are shared with the app.",
                "Die App erhält nur die API-Adresse und den öffentlichen Schlüssel.",
              )}
            </p>
            {children}
            {data && (
              <>
                <p className="break-all">
                  {data.changes.length
                    ? data.changes.join(" · ")
                    : t("Variables unchanged", "Variablen unverändert")}
                </p>
                {data.unconfirmedVariables.length > 0 && (
                  <p className="break-words [overflow-wrap:anywhere]">
                    {t(
                      "Check that your Supabase client reads these variables. Shelter could not confirm their use in the app.",
                      "Prüfe, ob dein Supabase-Client diese Variablen liest. Shelter konnte die Verwendung im Code nicht bestätigen.",
                    )}{" "}
                    {data.unconfirmedVariables.join(", ")}
                  </p>
                )}
              </>
            )}
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}
