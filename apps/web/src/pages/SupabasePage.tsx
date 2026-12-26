import { useExpertMode } from '@/components/ExpertMode';
import { WorkspaceIcon } from "@/components/WorkspaceIcon";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ExternalLink, ArrowLeft, ChevronRight, AppWindow, Archive, Plus } from "lucide-react";
import { api } from "@/api/client";
import { useI18n } from "@/i18n";
import { formatRelative } from "@/utils/format";
import { PageIntro } from "@/components/ui";
import { SupabaseSetup } from "@/components/services/SupabaseSetup";
import { ModelList } from "@/components/services/ModelList";
import { ServerCapacity } from "@/components/services/ServerCapacity";
import { SupabaseStatus } from "./SupabaseInstancePage";
import { Button } from "@/components/ui/button";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { ServiceIntro } from "@/components/services/ServiceIntro";
import { supabaseErrorMessage as errorMessage } from "@/lib/supabase-errors";
export function SupabasePage() {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const connections = useQuery({
    queryKey: ["supabase-connections"],
    queryFn: ({ signal }) => api.supabaseConnections(signal),
    refetchInterval: 6000,
  });
  const query = useQuery({
    queryKey: ["supabase"],
    queryFn: api.supabaseInstances,
    refetchInterval: 4000,
  });
  const [params, setParams] = useSearchParams();
  const projectId = params.get("project");
  const initialProject = connections.data?.projects.find(p=>p.id===projectId && !connections.data?.connections.some(c=>c.projectId===p.id));
  const [open, setOpen] = useState(!!projectId);
  const [createError, setCreateError] = useState<Error | null>(null);
  const create = useMutation({
    gcTime: 0,
    mutationFn: api.createSupabase,
    onMutate: () => setCreateError(null),
    onError: (error) => setCreateError(error),
    onSettled: (): void => {
      create.reset();
    },
    onSuccess: ({ instance }) => {
      setOpen(false);
      navigate(`/services/${instance.id}${projectId ? "?tab=apps" : ""}`);
      void client.invalidateQueries({ queryKey: ["supabase"] });
      void client.invalidateQueries({ queryKey: ["supabase-connections"] });
    },
  });
  const { expert } = useExpertMode();
  const addDatabase = (
    <Button variant={query.data?.instances.length ? "outline" : "default"} size={query.data?.instances.length ? "sm" : "default"}
      disabled={create.isPending} onClick={() => {setOpen(true); setCreateError(null);}}>
      <Plus data-icon="inline-start" />{t("Add database", "Datenbank hinzufügen")}
    </Button>
  );
  return (
    <div className="flex min-w-0 flex-col gap-7 sm:gap-9">
      <PageIntro
        mark={<WorkspaceIcon name={open ? "database" : "services"} className="size-11 sm:size-13" />}
        eyebrow={open ? <button type="button" className="inline-flex items-center gap-1.5 rounded-xs hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" disabled={create.isPending}
          onClick={()=>{if(projectId)setParams({}, {replace:true});setOpen(false);setCreateError(null);}}>
          <ArrowLeft className="size-3.5" aria-hidden="true"/>{t("Back to services","Zurück zu den Diensten")}
        </button> : undefined}
        title={
          open
            ? t("Set up a database", "Datenbank einrichten")
            : t("Services", "Dienste")
        }
        help={open
          ? t("Supabase stores app data and can handle sign-ins. You can connect an app later.", "Supabase speichert App-Daten und kann Anmeldungen verwalten. Eine App kannst du auch später verbinden.")
          : undefined}
        description={
          open
            ? t(
                "Name your database and choose which app can use it. Review the settings before creating it.",
                "Gib der Datenbank einen Namen und wähle eine App aus. Vor dem Anlegen kannst du alles prüfen.",
              )
            : t(
                "Add a database for your app or run a private AI model on this server.",
                "Speichere Daten für deine App oder betreibe ein eigenes KI-Modell auf diesem Server.",
              )
        }
      />
      {createError && (
        <Alert variant="destructive">
          <AlertTitle>
            {t(
              "Supabase could not be created",
              "Supabase konnte nicht erstellt werden",
            )}
          </AlertTitle>
          <AlertDescription>{errorMessage(createError, t)}</AlertDescription>
        </Alert>
      )}
      {open && (projectId && connections.isPending ? <Skeleton className="h-48"/> :
        <SupabaseSetup
          key={initialProject?.id}
          initialProject={initialProject}
          pending={create.isPending}
          onSubmit={(input) => create.mutate(input)}
        />
      )}
      {!open && <div className="service-shelf">
        {query.isLoading ? (
          <Skeleton className="h-48" />
        ) : query.isError ? (
          <Alert variant="destructive">
            <AlertTitle>
              {t(
                "Services could not be loaded",
                "Dienste konnten nicht geladen werden",
              )}
            </AlertTitle>
            <AlertDescription>
              <Button variant="outline" onClick={() => query.refetch()}>
                {t("Try again", "Erneut versuchen")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : !query.data?.instances.length ? (
          <ServiceIntro service="database" title={t("Supabase database", "Supabase-Datenbank")}
            description={t(
              "Give your app a database, user sign-in and file storage. Shelter handles the setup.",
              "Speichere Daten und Dateien und lass Nutzer sich in deiner App anmelden. Shelter richtet alles für dich ein.",
            )}>
            {addDatabase}
          </ServiceIntro>
        ) : (
          <section aria-labelledby="database-list-title">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
              <h2 className="section-name flex items-center gap-2" id="database-list-title">
                {t("Databases", "Datenbanken")}
                <Badge variant="secondary">{query.data.instances.length}</Badge>
              </h2>
              {addDatabase}
            </div>
            <div className="pt-4">
              {connections.isError && (
                <Alert className="mb-4">
                  <AlertTitle>{t("App connections could not be loaded", "App-Verbindungen konnten nicht geladen werden")}</AlertTitle>
                  <AlertDescription>
                    <Button size="sm" variant="outline" disabled={connections.isFetching} onClick={() => connections.refetch()}>
                      {t("Try again", "Erneut versuchen")}
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
              <div className="divide-y">
                {query.data.instances.map((instance) => {
                  const busy = instance.jobs.some(job => ["queued", "running"].includes(job.status));
                  const count = connections.isSuccess
                    ? connections.data.connections.filter(link => link.instanceId === instance.id).length
                    : null;
                  const latest = instance.backups
                    .filter(backup => backup.status === "ready")
                    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
                  return (
                    <article
                      key={instance.id}
                      aria-label={instance.name}
                      className="grid min-w-0 items-center gap-4 py-5 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1fr)_minmax(12rem,0.7fr)_auto]"
                    >
                      <div className="flex min-w-0 items-start gap-3">
                        <WorkspaceIcon name="database" className="size-10" />
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="min-w-0 text-base font-semibold tracking-tight [overflow-wrap:anywhere]">
                              <Link to={`/services/${instance.id}`} className="hover:underline">{instance.name}</Link>
                            </h3>
                            <SupabaseStatus instance={instance} />
                          </div>
                          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{new URL(instance.apiUrl).hostname}</p>
                          {busy && (
                            <span role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                              <Spinner /> {t("Operation in progress", "Vorgang läuft")}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground sm:col-start-1 sm:pl-[3.25rem] xl:col-start-2 xl:flex-col xl:pl-0">
                        <span className="flex items-center gap-1.5">
                          <AppWindow className="size-3.5" aria-hidden="true" />
                          {count === null
                            ? connections.isError ? t("Apps unavailable", "Apps nicht verfügbar") : t("Loading apps…", "Apps werden geladen…")
                            : count === 1 ? t("1 connected app", "1 verbundene App")
                            : t("{count} connected apps", "{count} verbundene Apps", { count })}
                        </span>
                        <span className="flex items-center gap-1.5">
                          <Archive className="size-3.5 shrink-0" aria-hidden="true" />
                          {latest
                            ? <time dateTime={latest.createdAt} title={new Date(latest.createdAt).toLocaleString(locale)}>
                                {t("Backup {time}", "Backup {time}", { time: formatRelative(latest.createdAt, locale) })}
                              </time>
                            : t("No backup yet", "Noch kein Backup")}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:justify-end xl:col-start-3 xl:row-span-1 xl:min-w-64">
                        <Button asChild variant="ghost" size="sm">
                          <Link to={`/services/${instance.id}`}>
                            {t("Overview", "Übersicht")}
                            <ChevronRight data-icon="inline-end" />
                          </Link>
                        </Button>
                        {instance.status === "running" && (
                          <Button asChild variant="outline" size="sm">
                            <Link to={`/studio/${instance.id}/launch`} target="_blank" rel="noreferrer">
                              {t("Open Studio", "Studio öffnen")}
                              <ExternalLink data-icon="inline-end" />
                            </Link>
                          </Button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          </section>
        )}
        <ModelList />
      </div>}
      {!open && <details open={expert} className="group min-w-0 border-t">
        <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 rounded-lg py-3 text-sm font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
          <WorkspaceIcon name="server" />{t("Server capacity", "Serverkapazität")}
          <ChevronDown className="ml-auto size-4 group-open:rotate-180" aria-hidden="true" />
        </summary>
        <ServerCapacity />
      </details>}
    </div>
  );
}
