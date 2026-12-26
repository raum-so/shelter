import { WorkspaceIcon } from "@/components/WorkspaceIcon";
import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { api } from "@/api/client";
import { useI18n } from "@/i18n";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";

export function StudioLaunchPage() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const state = params.get("state") ?? undefined;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { t } = useI18n();
  useEffect(() => {
    let active = true;
    setFailed(false);
    // A discarded render must not issue an extra single-use Studio ticket.
    queueMicrotask(() => {
      if (!active) return;
      api.supabaseStudio(id, state).then(({ url }) => {
        if (active) window.location.replace(url);
      }).catch(() => { if (active) setFailed(true); });
    });
    return () => { active = false; };
  }, [id, state, attempt]);

  return (
    <Card className="mx-auto mt-8 w-full max-w-lg sm:mt-16">
      <CardHeader>
        <CardTitle>
          <h1 className="page-title flex items-center gap-3"><WorkspaceIcon name="database" className="size-10" /> Supabase Studio</h1>
        </CardTitle>
        <CardDescription>{t("Studio opens your database so you can view and edit tables and user accounts.", "In Studio kannst du Tabellen und Benutzerkonten deiner Datenbank ansehen und bearbeiten.")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {failed ? (
          <>
            <Alert variant="destructive">
              <AlertTitle>{t("Studio could not be opened", "Studio konnte nicht geöffnet werden")}</AlertTitle>
              <AlertDescription>
                {t("Make sure the instance is running and you are signed in to Shelter.", "Prüfe, ob die Datenbank läuft und du bei Shelter angemeldet bist.")}
              </AlertDescription>
            </Alert>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button asChild variant="ghost">
                <Link to="/services">
                  <ArrowLeft data-icon="inline-start" />
                  {t("Back to Services", "Zurück zu den Diensten")}
                </Link>
              </Button>
              <Button onClick={() => setAttempt(value => value + 1)}>
                <RefreshCw data-icon="inline-start" />
                {t("Try again", "Erneut versuchen")}
              </Button>
            </div>
          </>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            {t("Signing you in to Studio…", "Du wirst bei Studio angemeldet…")}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
