import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, ExternalLink, ArrowLeft, ChevronRight, AppWindow, Archive, Plus } from "lucide-react";
import { api } from "@/api/client";
import { useI18n } from "@/i18n";
import { formatRelative } from "@/utils/format";
import { PageIntro } from "@/components/ui";
import { SupabaseSetup } from "@/components/services/SupabaseSetup";
import { ModelList } from "@/components/services/ModelList";
import { ServerCapacity } from "@/components/services/ServerCapacity";
import { SupabaseStatus } from "./SupabaseInstancePage";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from "@/components/ui/empty";
import { supabaseErrorMessage as errorMessage } from "@/lib/supabase-errors";
export function SupabasePage() {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const connections = useQuery({
    queryKey: ["supabase-connections"],
    queryFn: api.supabaseConnections,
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
  return (
    <div className="flex flex-col gap-6">
      <PageIntro
        eyebrow={open ? <button type="button" className="inline-flex items-center gap-1.5 rounded-xs hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" disabled={create.isPending}
          onClick={()=>{if(projectId)setParams({}, {replace:true});setOpen(false);setCreateError(null);}}>
          <ArrowLeft className="size-3.5" aria-hidden="true"/>{t("Back to services","Zurück zu den Diensten")}
        </button> : undefined}
        title={
          open
            ? t("Set up a database", "Datenbank einrichten")
            : t("Services", "Dienste")
        }
        description={
          open
            ? t(
                "Set up Supabase on this server and choose how your app connects.",
                "Richte Supabase auf diesem Server ein und verbinde deine App.",
              )
            : t(
                "Manage Supabase databases and private AI models on this server.",
                "Verwalte Supabase-Datenbanken und private KI-Modelle auf diesem Server.",
              )
        }
        actions={
          !open && query.data?.instances.length !== 0 && <Button
            disabled={create.isPending}
            onClick={()=>{setOpen(true);setCreateError(null);}}>
            <Plus data-icon="inline-start" />{t("Add database", "Datenbank hinzufügen")}
          </Button>
        }
      />
      {!open && <ServerCapacity />}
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
      {!open &&
        (query.isLoading ? (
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
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Database />
              </EmptyMedia>
              <EmptyTitle>
                {t(
                  "A home for your app’s data",
                  "Ein Zuhause für deine App-Daten",
                )}
              </EmptyTitle>
              <EmptyDescription>
                {t(
                  "Add a database, user sign-in and file storage. Shelter handles the setup on your server.",
                  "Ergänze Datenbank, Benutzeranmeldung und Dateiablage. Shelter übernimmt die Einrichtung auf deinem Server.",
                )}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => setOpen(true)}>
                <Plus data-icon="inline-start" />
                {t("Add database", "Datenbank hinzufügen")}
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>
                <h2 className="flex items-center gap-2">
                  {t("Databases", "Datenbanken")}
                  <Badge variant="secondary">{query.data.instances.length}</Badge>
                </h2>
              </CardTitle>
            </CardHeader>
            <CardContent>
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
                        <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-muted/40">
                          <Database className="size-5 text-muted-foreground" aria-hidden="true" />
                        </span>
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
            </CardContent>
          </Card>
        ))}
      {!open && <ModelList />}
    </div>
  );
}
