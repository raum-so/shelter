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
          <p className="text-sm text-muted-foreground">
            {publish
              ? t(
                  "Shelter updates production and tests the connection from the app. Previews stay separate.",
                  "Shelter aktualisiert die Live-App und prüft von dort die Verbindung. Vorschauen bleiben getrennt.",
                )
              : t(
                  "The settings take effect on the next deployment. Previews stay separate.",
                  "Die Einstellungen gelten ab der nächsten Veröffentlichung. Vorschauen bleiben getrennt.",
                )}
          </p>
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
                {publish && (
                  <p className="break-all">
                    {data.source === "git"
                      ? t("Latest commit on", "Letzter Commit auf") + " " + data.branch
                      : t("Current project upload", "Aktueller Projekt-Upload")}
                  </p>
                )}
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
