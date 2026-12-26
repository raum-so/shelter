import { cn } from '@/lib/utils';
import { TechnicalDetails, useExpertMode } from '@/components/ExpertMode';
import { ProjectMark } from '@/components/ProjectMark';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CircleStop,
  GitCommitHorizontal,
  LoaderCircle,
  RotateCcw,
  ShieldCheck,
  TimerOff,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ApiError, api } from '../api/client';
import {QueueNotice} from '@/components/WorkerActivity';
import type {RollbackReview} from '@/types';
import { DeploymentLogsPanel } from '../components/DeploymentLogsPanel';
import { Button, ErrorState, PageIntro, Skeleton, StatusBadge } from '../components/ui';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from '../components/ui/alert-dialog';
import { Badge } from '../components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import {
  activeDeploymentStates,
  canRequestDeploymentCancellation,
  canRollbackToDeployment,
  cancellableDeploymentStates,
  deploymentAutomaticRecovery,
  deploymentFailureKind,
  deploymentRefetchInterval,
  deploymentSourceLabel,
} from '../utils/deployment';
import { formatDate, formatDuration, formatRelative } from '../utils/format';
import { BRAND_NAME } from '../lib/brand';
import { useI18n, type Translate } from '@/i18n';

function failureTitle(kind: string | null, t: Translate): string {
  if (kind === 'capacity') return t('Server capacity unavailable', 'Serverkapazität nicht verfügbar');
  if (kind === 'network') return t('No network capacity available', 'Kein freier Netzwerkbereich');
  if (kind === 'timeout') return t('Deployment timed out', 'Die Veröffentlichung hat zu lange gedauert');
  if (kind === 'healthcheck') return t('Health check failed', 'Der Testaufruf ist fehlgeschlagen');
  if (kind === 'activation') return t('Activation failed', 'Aktivierung fehlgeschlagen');
  if (kind === 'worker') return t('Build service stopped', 'Build-Dienst wurde gestoppt');
  return t('Deployment failed', 'Veröffentlichung fehlgeschlagen');
}

function failureDescription(kind: string | null, hasActiveProduction: boolean, t: Translate, code?: string | null): string {
  if (kind === 'capacity') {
    if (code === 'DEPLOYMENT_CAPACITY_MEMORY') return t(
      'There was too little free memory to start this version. Check memory use before retrying.',
      'Für den Start war zu wenig Arbeitsspeicher frei. Prüfe die Auslastung vor dem nächsten Versuch.',
    );
    if (code === 'DEPLOYMENT_CAPACITY_DISK') return t(
      'Free up storage before trying again.', 'Gib vor dem nächsten Versuch Speicherplatz frei.',
    );
    return t(
      'Shelter could not confirm enough free capacity to start this version. Check the latest server measurements and try again.',
      'Shelter konnte die freie Kapazität für den Start nicht bestätigen. Prüfe die aktuellen Serverdaten und versuche es erneut.',
    );
  }
  if (kind === 'network') return t('The server needs a free network range for this app. Ask the administrator to configure or expand the project network pool. Existing apps remain online.', 'Der Server benötigt einen freien Netzwerkbereich für diese App. Der Administrator muss den Netzwerkpool für Projekte einrichten oder erweitern. Bestehende Apps bleiben online.');
  if (kind === 'timeout') {
    return hasActiveProduction
      ? t(
          'The build exceeded its configured time limit and was stopped. The active production version was not replaced.',
          'Shelter hat die Vorbereitung gestoppt. Die bisherige Website bleibt online.',
        )
      : t(
          'The build exceeded its configured time limit and was stopped. No version was activated, so this project still has no production deployment.',
          'Shelter hat die Vorbereitung gestoppt. Für dieses Projekt ist noch keine Version online.',
        );
  }
  if (kind === 'healthcheck') {
    return t(
      'The candidate did not pass its health check and was not activated.',
      'Die neue Version hat beim Test nicht wie erwartet geantwortet und wurde nicht aktiviert.',
    );
  }
  if (kind === 'activation') {
    return hasActiveProduction
      ? t(
          'Shelter could not switch production traffic to this version safely. The active version stayed unchanged.',
          'Shelter konnte die neue Version nicht sicher freigeben. Die bisherige Website blieb unverändert.',
        )
      : t(
          'Shelter could not activate this first version safely. The project still has no production deployment.',
          'Shelter konnte die erste Version nicht sicher freigeben. Für dieses Projekt ist noch keine Version online.',
        );
  }
  if (kind === 'worker') {
    return t(
      'The build service could not finish this operation. Review the output before trying again.',
      'Der Build-Dienst konnte diesen Vorgang nicht abschließen. Prüfe vor einem neuen Versuch die Ausgabe.',
    );
  }
  return hasActiveProduction
    ? t(
        'The build output contains more details about the cause. The active production version was not replaced.',
        'Die bisherige Website bleibt online. Im Protokoll findest du Hinweise zur Ursache.',
      )
    : t(
        'The build output contains more details about the cause. No version was activated, so this project still has no production deployment.',
        'Es ist noch keine Version online. Im Protokoll findest du Hinweise zur Ursache.',
      );
}

export type PageErrorContext = 'project' | 'deployment' | 'cancel' | 'rollback';
export type CancelDialogBlock = 'requested' | 'switching' | 'finished';
export type RollbackDialogBlock = 'deletion' | 'deployment-active' | 'target-active' | 'target-unavailable' | 'cancellation';

function apiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError) || !error.details || typeof error.details !== 'object') return null;
  const details = error.details as Record<string, unknown>;
  if (typeof details.code === 'string') return details.code;
  if (details.error && typeof details.error === 'object') {
    const nestedCode = (details.error as Record<string, unknown>).code;
    if (typeof nestedCode === 'string') return nestedCode;
  }
  return null;
}

export function localizedPageError(error: unknown, context: PageErrorContext, t: Translate): string {
  const code = apiErrorCode(error);
  if (code==='ROLLBACK_CHANGED')return t('Production changed. Close this dialog and refresh before starting another rollback.',
    'Die Produktion hat sich geändert. Schließe den Dialog und aktualisiere die Ansicht vor dem Rollback.');
  if (code === 'DEPLOYMENT_ACTIVATING') {
    return t('Final activation has already started, so cancellation is no longer safe.', 'Die finale Aktivierung hat bereits begonnen; ein Abbruch ist nicht mehr sicher.');
  }
  if (code === 'DEPLOYMENT_TERMINAL') {
    return t('This deployment has already finished and can no longer be cancelled.', 'Dieses Deployment ist bereits abgeschlossen und kann nicht mehr abgebrochen werden.');
  }
  if (code === 'DEPLOYMENT_ACTIVE') {
    return t('This version is already serving production traffic.', 'Besucher sehen bereits diese Version.');
  }
  if (code === 'PROJECT_UNAVAILABLE') {
    return t('This project is unavailable while deletion or cleanup is in progress.', 'Dieses Projekt ist während der Löschung oder des Cleanups nicht verfügbar.');
  }
  if (code === 'INVALID_ROLLBACK') {
    return t('This version is no longer a valid rollback target.', 'Diese Version ist kein gültiges Rollback-Ziel mehr.');
  }
  if (code === 'NOT_FOUND' || (error instanceof ApiError && error.status === 404)) {
    return context === 'project'
      ? t('This project no longer exists or is unavailable.', 'Dieses Projekt existiert nicht mehr oder ist nicht verfügbar.')
      : t('This deployment no longer exists or is unavailable.', 'Dieses Deployment existiert nicht mehr oder ist nicht verfügbar.');
  }

  if (context === 'project') return t('The project could not be loaded. Please try again.', 'Das Projekt konnte nicht geladen werden. Bitte versuche es erneut.');
  if (context === 'deployment') return t('The deployment could not be loaded. Please try again.', 'Das Deployment konnte nicht geladen werden. Bitte versuche es erneut.');
  if (context === 'cancel') return t('The cancellation request could not be sent. Refresh the status and try again.', 'Die Abbruchanfrage konnte nicht gesendet werden. Aktualisiere den Status und versuche es erneut.');
  return t('The rollback could not be started. Refresh the status and try again.', 'Der Rollback konnte nicht gestartet werden. Aktualisiere den Status und versuche es erneut.');
}

export function cancelDialogBlock(deployment?: { id: string; status: string; cancelRequestedAt?: string | null }): CancelDialogBlock | null {
  if (!deployment || canRequestDeploymentCancellation(deployment)) return null;
  if (deployment.cancelRequestedAt) return 'requested';
  if (deployment.status === 'switching') return 'switching';
  return 'finished';
}

export function rollbackDialogBlock(
  deployment: { id: string; status: string; scope?: 'production' | 'preview' } | undefined,
  project: { status: string; activeDeploymentId?: string | null; deletionStatus?: string | null } | undefined,
  projectDeploymentActive: boolean,
  cancellationPending: boolean,
): RollbackDialogBlock | null {
  if (!deployment || !project || deployment.scope === 'preview') return 'target-unavailable';
  if (project.deletionStatus || project.status === 'deletion_failed') return 'deletion';
  if (projectDeploymentActive) return 'deployment-active';
  if (cancellationPending) return 'cancellation';
  if (project.activeDeploymentId === deployment.id) return 'target-active';
  if (deployment.status !== 'ready') return 'target-unavailable';
  return null;
}

export function DeploymentPage() {
  const { t, locale } = useI18n();
  const { id = '', deploymentId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { expert } = useExpertMode();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [review,setReview]=useState<RollbackReview|null>(null);
  const cancelCloseRef = useRef<HTMLButtonElement>(null);
  const rollbackCloseRef = useRef<HTMLButtonElement>(null);
  const deploymentQuery = useQuery({
    queryKey: ['deployment', deploymentId],
    queryFn: () => api.deployment(deploymentId),
    enabled: Boolean(deploymentId),
    refetchInterval: (query) => deploymentRefetchInterval(query.state.data),
  });
  const projectQuery = useQuery({
    queryKey: ['project', id],
    queryFn: () => api.project(id),
    enabled: Boolean(id),
    refetchInterval: () => deploymentQuery.data && activeDeploymentStates.has(deploymentQuery.data.status) ? 4_000 : 20_000,
  });
  const project = projectQuery.data;
  const deployment = deploymentQuery.data;
  const deploymentBelongsToProject = Boolean(project && deployment?.projectId === project.id);
  const preview = deployment?.scope === 'preview';
  const production = Boolean(!preview && deployment && project?.activeDeploymentId === deployment.id);
  const hasActiveProduction = Boolean(project?.activeDeploymentId);
  const cancelDeployment = useMutation({
    mutationFn: () => api.cancelDeployment(deploymentId),
    onSuccess: (cancelled) => {
      setCancelOpen(false);
      queryClient.setQueryData(['deployment', deploymentId], cancelled);
      void queryClient.invalidateQueries({ queryKey: ['deployment-logs', deploymentId] });
      void queryClient.invalidateQueries({ queryKey: ['project', id] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      const finished = cancelled.status === 'cancelled';
      toast.success(
        finished ? t('Deployment cancelled', 'Deployment abgebrochen') : t('Cancellation requested', 'Abbruch angefordert'),
        {
          description: finished
            ? hasActiveProduction
              ? t('The active production version was not changed.', 'Die aktive Produktionsversion wurde nicht verändert.')
              : t('No version went live. This project still has no active production deployment.', 'Es ging keine Version live. Dieses Projekt hat weiterhin kein aktives Produktions-Deployment.')
            : hasActiveProduction
              ? t('Shelter is stopping the active work and cleaning up its candidate. Production remains online.', 'Shelter stoppt die laufende Arbeit und räumt die unfertige Version auf. Die Produktion bleibt online.')
              : t('Shelter is stopping the active work and cleaning up its candidate. No version has gone live.', 'Shelter stoppt die laufende Arbeit und räumt die unfertige Version auf. Es ist noch keine Version live gegangen.'),
        },
      );
    },
  });
  const rollback = useMutation({
    mutationFn: () => api.rollbackProject(id, deploymentId,review?.revision),
    onSuccess: (queued) => {
      setRollbackOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['project', id] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      toast.success(t('Rollback queued', 'Rollback eingereiht'), {
        description: hasActiveProduction
          ? t('The existing version stays online until the new health check passes.', 'Die bisherige Version bleibt online, bis die neue Version auf den Testaufruf antwortet.')
          : t('The selected version will go live only after its health check passes.', 'Die gewählte Version geht erst online, wenn sie den Test besteht.'),
      });
      navigate(`/projects/${id}/deployments/${queued.id}`);
    },
  });

  const cancellationStateVisible = Boolean(deployment && cancellableDeploymentStates.has(deployment.status));
  const cancellationRequested = Boolean(deployment?.cancelRequestedAt);
  const cancellationAvailable = canRequestDeploymentCancellation(deployment);
  const rollbackAvailable = Boolean(!preview && deployment && project && canRollbackToDeployment(deployment, project));
  const projectDeploymentActive = Boolean(
    project && (
      project.status === 'deploying'
      || activeDeploymentStates.has(project.currentDeployment?.status ?? '')
    )
  );
  const rollbackDisabled = projectDeploymentActive || cancelDeployment.isPending;
  const cancelBlock = cancelOpen ? cancelDialogBlock(deployment) : null;
  const rollbackBlock = rollbackOpen
    ? rollbackDialogBlock(deployment, project, projectDeploymentActive, cancelDeployment.isPending)
    : null;

  useEffect(() => {
    document.title = project
      ? deployment
        ? `Deployment ${deployment.id.slice(0, 8)} · ${project.name} · ${BRAND_NAME}`
        : `Deployment · ${project.name} · ${BRAND_NAME}`
      : `Deployment · ${BRAND_NAME}`;
  }, [deployment, project, t]);

  useEffect(() => {
    if (cancelOpen && cancelBlock) cancelCloseRef.current?.focus();
  }, [cancelBlock, cancelOpen]);

  useEffect(() => {
    if (rollbackOpen && rollbackBlock) rollbackCloseRef.current?.focus();
  }, [rollbackBlock, rollbackOpen]);

  if (projectQuery.isLoading || deploymentQuery.isLoading) {
    return (
      <div className="grid gap-6" role="status" aria-label={t('Loading deployment', 'Deployment wird geladen')}>
        <div className="contents" aria-hidden="true">
          <Skeleton className="h-9 w-44" />
          <Skeleton className="h-28" />
          <Skeleton className="h-56" />
          <Skeleton className="h-96" />
        </div>
      </div>
    );
  }

  if (projectQuery.isError || !project) {
    return (
      <div className="grid gap-6">
        <Button asChild variant="ghost" className="w-fit"><Link to="/projects"><ArrowLeft /> {t('All projects', 'Alle Projekte')}</Link></Button>
        <ErrorState
          title={t('Project not found', 'Projekt nicht gefunden')}
          message={localizedPageError(projectQuery.error, 'project', t)}
          action={<Button onClick={() => projectQuery.refetch()}>{t('Try again', 'Erneut versuchen')}</Button>}
        />
      </div>
    );
  }

  if (deploymentQuery.isError || !deployment || !deploymentBelongsToProject) {
    const deploymentMissing = deploymentQuery.error instanceof ApiError && deploymentQuery.error.status === 404;
    return (
      <div className="grid gap-6">
        <Button asChild variant="ghost" className="-ml-2 w-fit text-muted-foreground">
          <Link to={`/projects/${project.id}?tab=deployments`}><ArrowLeft /> {t('Deployment history', 'Deployment-Verlauf')}</Link>
        </Button>
        <ErrorState
          title={deploymentQuery.isError && !deploymentMissing ? t('Deployment unavailable', 'Deployment nicht erreichbar') : t('Deployment not found', 'Deployment nicht gefunden')}
          message={deploymentQuery.isError && !deploymentMissing
            ? localizedPageError(deploymentQuery.error, 'deployment', t)
            : t('This deployment does not belong to this project or is no longer available.', 'Dieses Deployment gehört nicht zu diesem Projekt oder ist nicht mehr verfügbar.')}
          action={deploymentQuery.isError && !deploymentMissing ? (
            <Button onClick={() => deploymentQuery.refetch()}>{t('Try again', 'Erneut versuchen')}</Button>
          ) : (
            <Button asChild><Link to={`/projects/${project.id}?tab=deployments`}>{t('Open all deployments', 'Alle Deployments öffnen')}</Link></Button>
          )}
        />
      </div>
    );
  }

  const failureKind = deployment.error === 'PROJECT_NETWORK_CAPACITY' ? 'network' : deploymentFailureKind(deployment);
  const automaticRecovery = deploymentAutomaticRecovery(deployment);
  const historyUrl = preview
    ? `/projects/${project.id}?tab=previews${deployment.pullRequestPreviewId ? '&preview=' + encodeURIComponent(deployment.pullRequestPreviewId) : ''}`
    : `/projects/${project.id}?tab=deployments`;
  const trigger = preview ? t('Pull request', 'Pull Request') : deployment.trigger === 'github_push'
    ? 'GitHub Push' : deployment.trigger === 'rollback' ? 'Rollback' : t('Manual', 'Manuell');
  const showLog = expert || activeDeploymentStates.has(deployment.status) || deployment.status === 'failed';
  const details = [
    { label: t('Source', 'Quelle'), value: deploymentSourceLabel(deployment, project) },
    { technical: true, label: t('Reference', 'Versionskennung'), value: <code>{(deployment.commitSha || deployment.id).slice(0, 12)}</code> },
    { label: t('Trigger', 'Gestartet durch'), value: trigger },
    { label: deployment.startedAt ? t('Started', 'Gestartet') : t('Created', 'Erstellt'), value: formatDate(deployment.startedAt ?? deployment.createdAt, locale) },
    { label: t('Duration', 'Dauer'), value: formatDuration(deployment.durationSeconds) },
    { technical: true, label: t('Runtime', 'Laufzeit'), value: deployment.runtimeDescription || deployment.runtimeKind },
    { technical: true, label: t('Internal port', 'Interner Port'), value: deployment.internalPort },
  ];

  return (
    <div className="grid min-w-0 gap-6">
      <PageIntro
        mark={<ProjectMark id={project.id} className="size-11 rounded-2xl sm:size-13" />}
        eyebrow={<Link to={historyUrl} className="inline-flex min-w-0 items-center gap-1.5 hover:text-foreground"><ArrowLeft className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">{project.name}</span><span className="shrink-0">· {preview ? t('Previews', 'Vorschauen') : t('Deployments', 'Veröffentlichungen')}</span></Link>}
        title={deployment.commitMessage?.split('\n')[0]?.trim().slice(0, 70) || t('Deployment', 'Veröffentlichung')}
        help={t('A deployment prepares and checks a version of your site. The log shows each step and any errors.', 'Bei einer Veröffentlichung bereitet Shelter eine Version vor und prüft sie. Im Protokoll stehen die einzelnen Schritte und mögliche Fehler.')}
        description={<>
          {preview ? t('Check this preview separately from your live site.', 'Prüfe diese Vorschau getrennt von deiner öffentlichen Website.')
            : production ? t('This version is active. Check when and how it was published.', 'Diese Version ist aktiv. Unten siehst du, wann und wie sie veröffentlicht wurde.')
            : deployment.status === 'failed' ? t('This attempt failed. Check the reason below before trying again.', 'Dieser Versuch ist fehlgeschlagen. Prüfe unten die Ursache, bevor du es erneut versuchst.')
            : activeDeploymentStates.has(deployment.status) ? t('Follow the steps until Shelter finishes checking this version.', 'Verfolge die einzelnen Schritte, während Shelter diese Version prüft.')
            : t('Review the result of this publication and the files it used.', 'Prüfe, wie diese Veröffentlichung ausgegangen ist und welche Dateien sie verwendet hat.')}
          {expert && <span className="mt-1 block text-xs">{deploymentSourceLabel(deployment, project)} · {formatRelative(deployment.createdAt ?? deployment.startedAt, locale)}</span>}
        </>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={deployment.status} />
            {production && <Badge variant="secondary">{t('Production', 'Öffentliche Version')}</Badge>}
            {preview && <Badge variant="secondary">{t('Preview', 'Vorschau')}</Badge>}
            {cancellationStateVisible && (
              <Button
                variant="danger"
                onClick={() => {
                  cancelDeployment.reset();
                  setCancelOpen(true);
                }}
                loading={cancelDeployment.isPending}
                disabled={!cancellationAvailable || rollback.isPending}
                title={cancellationRequested
                  ? t('Cancellation has already been requested.', 'Der Abbruch wurde bereits angefordert.')
                  : hasActiveProduction
                    ? t('Stops this deployment without changing the active production version.', 'Stoppt dieses Deployment, ohne die aktive Produktionsversion zu verändern.')
                    : t('Stops this deployment before a first production version goes live.', 'Stoppt dieses Deployment, bevor eine erste Produktionsversion live geht.')}
              >
                {!cancelDeployment.isPending && <CircleStop />}
                {cancellationRequested ? t('Cancellation requested', 'Abbruch angefordert') : t('Cancel deployment…', 'Deployment abbrechen …')}
              </Button>
            )}
            {rollbackAvailable && (
              <div className="grid justify-items-end gap-1">
                <Button
                  variant="outline"
                  onClick={() => {
                    rollback.reset();
                    setReview(deployment.rollbackReview??null);
                    setRollbackOpen(true);
                  }}
                  disabled={rollbackDisabled}
                  title={t('Creates a new deployment from this immutable version.', 'Erstellt aus dieser unveränderlichen Version ein neues Deployment.')}
                >
                  <RotateCcw /> {t('Roll back to this version…', 'Auf diese Version zurückrollen …')}
                </Button>
                {projectDeploymentActive && (
                  <span className="max-w-64 text-right text-xs text-muted-foreground">
                    {t('Available after the current deployment finishes.', 'Verfügbar, sobald das aktuelle Deployment abgeschlossen ist.')}
                  </span>
                )}
              </div>
            )}
          </div>
        }
      />

      {deployment.progress && !cancellationRequested && <QueueNotice progress={deployment.progress} refresh={()=>void deploymentQuery.refetch()}/>}
      {cancellationRequested && activeDeploymentStates.has(deployment.status) && (
        <Alert role="status">
          <LoaderCircle className="animate-spin" />
          <AlertTitle>{t('Cancellation requested', 'Abbruch angefordert')}</AlertTitle>
          <AlertDescription>{preview
            ? t('Shelter will stop this preview as soon as it is safe to do so.', 'Shelter stoppt diese Vorschau, sobald das sicher möglich ist.')
            : hasActiveProduction ? t(
                'Shelter will stop this deployment as soon as it is safe to do so. The active production version remains online.',
                'Shelter stoppt diese Veröffentlichung, sobald das sicher möglich ist. Die aktive Produktionsversion bleibt online.',
              )
            : t(
                'Shelter will stop this deployment as soon as it is safe to do so. No version is live yet, and this deployment will not be activated.',
                'Shelter stoppt diese Veröffentlichung, sobald das sicher möglich ist. Es ist noch keine Version live und dieses Deployment wird nicht aktiviert.',
              )}</AlertDescription>
        </Alert>
      )}

      {deployment.status === 'switching' && (
        <Alert role="status">
          <ShieldCheck />
          <AlertTitle>{t('Final activation in progress', 'Finale Aktivierung läuft')}</AlertTitle>
          <AlertDescription>{preview
            ? t('The preview is being activated. Cancellation is disabled during this step.', 'Die Vorschau wird aktiviert. In diesem Schritt ist kein Abbruch möglich.')
            : hasActiveProduction
            ? t(
                'Shelter is switching traffic atomically from the active version. Cancellation is disabled during this final safety step.',
                'Shelter schaltet den Traffic atomar von der aktiven Version um. Während dieses letzten Sicherheitsschritts ist ein Abbruch deaktiviert.',
              )
            : t(
                'Shelter is safely activating this first version. Cancellation is disabled during this final safety step.',
                'Shelter aktiviert diese erste Version sicher. Während dieses letzten Sicherheitsschritts ist ein Abbruch deaktiviert.',
              )}</AlertDescription>
        </Alert>
      )}

      {deployment.status === 'cancelled' && (
        <Alert className="border-warning/30 bg-warning/5">
          <CircleStop className="text-warning" />
          <AlertTitle>{failureKind === 'superseded'
            ? t('Superseded by a newer deployment', 'Durch ein neueres Deployment ersetzt')
            : t('Deployment cancelled', 'Deployment abgebrochen')}</AlertTitle>
          <AlertDescription>
            <span className="block">{preview
              ? t('The preview stopped before activation. Production was unchanged.', 'Die Vorschau wurde vor der Aktivierung gestoppt. Die Produktion blieb unverändert.')
              : failureKind === 'superseded'
              ? hasActiveProduction
                ? t('Shelter stopped this outdated deployment before it could replace the active production version.', 'Shelter hat dieses veraltete Deployment gestoppt, bevor es die aktive Produktionsversion ersetzen konnte.')
                : t('Shelter stopped this outdated deployment before it could become the first production version.', 'Shelter hat dieses veraltete Deployment gestoppt, bevor es zur ersten Produktionsversion werden konnte.')
              : hasActiveProduction
                ? t('No new version was activated. The active production version stayed unchanged.', 'Es wurde keine neue Version aktiviert. Die aktive Produktionsversion blieb unverändert.')
                : t('No version was activated. This project still has no production deployment.', 'Es wurde keine Version aktiviert. Dieses Projekt hat weiterhin kein Produktions-Deployment.')}</span>
          </AlertDescription>
        </Alert>
      )}

      {deployment.status === 'failed' && (
        <Alert variant="destructive">
          {failureKind === 'timeout' ? <TimerOff /> : <AlertTriangle />}
          <AlertTitle>{failureTitle(failureKind, t)}</AlertTitle>
          <AlertDescription>
            <span className="block">{preview && failureKind !== 'capacity' ? t('Review the build output to find out why this preview failed.', 'Prüfe in der Build-Ausgabe, warum diese Vorschau fehlgeschlagen ist.') : failureDescription(failureKind, hasActiveProduction, t, deployment.error)}</span>
            {failureKind === 'capacity' && <Link className="font-medium underline underline-offset-4" to="/server">{t('Check server', 'Server prüfen')}</Link>}
          </AlertDescription>
        </Alert>
      )}

      {deployment.status==='failed' && !preview && project.activeDeploymentId && project.activeDeploymentId!==deployment.id &&
        automaticRecovery.status!=='succeeded' && automaticRecovery.status!=='failed' && <Alert>
          <ShieldCheck/><AlertTitle>{t('Your previous version remains active','Deine vorige Version ist weiter aktiv')}</AlertTitle>
          <AlertDescription><Link className="font-medium underline underline-offset-4" to={'/projects/'+project.id+'/deployments/'+project.activeDeploymentId}>
            {t('Open active version','Aktive Version öffnen')}{expert && ` · ${project.activeDeploymentId.slice(-8)}`}</Link></AlertDescription>
        </Alert>}
      {automaticRecovery.status === 'succeeded' && (
        <Alert className="border-success/30 bg-success/5">
          <ShieldCheck className="text-success" />
          <AlertTitle>{t('Production recovered automatically', 'Produktion automatisch wiederhergestellt')}</AlertTitle>
          <AlertDescription>{t(
            'Shelter kept the previous healthy version online. No manual rollback is required.',
            'Shelter hat die vorherige fehlerfreie Version online gehalten. Ein manueller Rollback ist nicht erforderlich.',
          )}</AlertDescription>
          {automaticRecovery.deploymentId && (
            <Button asChild variant="outline" size="sm" className="col-start-2 mt-2 w-fit">
              <Link to={`/projects/${project.id}/deployments/${automaticRecovery.deploymentId}`}>{t('Open recovered version', 'Wiederhergestellte Version öffnen')}</Link>
            </Button>
          )}
        </Alert>
      )}

      {automaticRecovery.status === 'failed' && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>{t('Automatic recovery failed', 'Automatische Wiederherstellung fehlgeschlagen')}</AlertTitle>
          <AlertDescription>{t(
            'Shelter could not confirm a healthy production version. Review the project immediately and roll back manually if a ready version is available.',
            'Shelter konnte keine fehlerfreie Produktionsversion bestätigen. Prüfe das Projekt sofort und rolle manuell zurück, falls eine bereite Version verfügbar ist.',
          )}</AlertDescription>
          <Button asChild variant="outline" size="sm" className="col-start-2 mt-2 w-fit">
            <Link to={`/projects/${project.id}?tab=deployments`}>{t('Review versions', 'Versionen prüfen')}</Link>
          </Button>
        </Alert>
      )}

      <div className={cn('grid min-w-0 items-start gap-5', showLog && 'lg:grid-cols-[minmax(0,1.9fr)_minmax(19rem,1fr)]')}>
        {showLog && <DeploymentLogsPanel deployment={deployment} />}
        <Card aria-labelledby="deployment-details-title">
          <CardHeader>
            <CardTitle><h2 id="deployment-details-title">{t('Deployment details', 'Angaben zur Version')}</h2></CardTitle>
          </CardHeader>
          <CardContent className="grid gap-5">
            <dl className={cn('grid gap-3 text-sm', !showLog && 'sm:grid-cols-2 sm:gap-x-10')}>
              {details.filter(detail => detail.value != null && (!detail.technical || expert)).map(({ label, value }) => (
                <div key={label} className="flex min-w-0 items-baseline justify-between gap-4">
                  <dt className="shrink-0 text-muted-foreground">{label}</dt>
                  <dd className="text-right font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
                </div>
              ))}
            </dl>
            {!expert && <TechnicalDetails title={t('Version and runtime details', 'Technische Angaben zur Version')}>
              <dl className="grid gap-2 text-sm">
                {details.filter(detail => detail.technical && detail.value != null).map(({ label, value }) =>
                  <div key={label} className="flex justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="break-all">{value}</dd></div>)}
              </dl>
            </TechnicalDetails>}
            {(deployment.commitMessage || deployment.commitAuthor) && (
              <div className="grid min-w-0 gap-1.5 border-t pt-4 [overflow-wrap:anywhere]">
                <h3 className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <GitCommitHorizontal className="size-4" aria-hidden="true" /> {expert ? 'Commit' : t('Change', 'Änderung')}
                </h3>
                {deployment.commitMessage && <p className="whitespace-pre-line text-sm font-medium leading-relaxed">{deployment.commitMessage}</p>}
                {deployment.commitAuthor && <p className="text-xs text-muted-foreground">{t('by {author}', 'von {author}', { author: deployment.commitAuthor })}</p>}
              </div>
            )}
          </CardContent>
        </Card>
        {!showLog && <TechnicalDetails lazy key={deployment.id} title={t('Publication log', 'Protokoll der Veröffentlichung')} className="border-t pt-2">
          <DeploymentLogsPanel deployment={deployment} />
        </TechnicalDetails>}
      </div>

      <AlertDialog open={cancelOpen} onOpenChange={(open) => {
        if (cancelDeployment.isPending) return;
        setCancelOpen(open);
        if (!open) cancelDeployment.reset();
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-destructive/10 text-destructive"><CircleStop /></AlertDialogMedia>
            <AlertDialogTitle>{t('Cancel this deployment?', 'Dieses Deployment abbrechen?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {cancelBlock
                ? t('The deployment status changed while this confirmation was open.', 'Der Deployment-Status hat sich geändert, während diese Bestätigung geöffnet war.')
                : preview ? t('This stops the preview deployment. Production stays unchanged.', 'Die Vorschau wird gestoppt. Die öffentliche Website bleibt unverändert.')
                : deployment.status === 'queued'
                  ? hasActiveProduction
                    ? t('This deployment will be removed from the queue before it can change production. The active production version stays unchanged.', 'Dieses Deployment wird aus der Warteschlange entfernt, bevor es die Produktion verändern kann. Die aktive Produktionsversion bleibt unverändert.')
                    : t('This deployment will be removed from the queue before a first production version can be activated.', 'Dieses Deployment wird aus der Warteschlange entfernt, bevor eine erste Produktionsversion aktiviert werden kann.')
                  : hasActiveProduction
                    ? t('Shelter stops the work at a safe checkpoint and discards the unfinished candidate. The active production version remains online.', 'Shelter stoppt die Arbeit an einem sicheren Kontrollpunkt und verwirft die unfertige Version. Die aktive Produktionsversion bleibt online.')
                    : t('Shelter stops the work at a safe checkpoint and discards the unfinished candidate. No version will be activated.', 'Shelter stoppt die Arbeit an einem sicheren Kontrollpunkt und verwirft die unfertige Version. Es wird keine Version aktiviert.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
            <span className="block font-medium text-foreground">Deployment {deployment.id.slice(0, 8)}</span>
            <span className="mt-1 block [overflow-wrap:anywhere]">{deploymentSourceLabel(deployment, project)}</span>
          </div>
          {cancelBlock && (
            <Alert id="cancel-deployment-status-change" role="status" aria-live="polite" className="border-warning/30 bg-warning/5">
              <AlertTriangle className="text-warning" />
              <AlertTitle>{cancelBlock === 'requested'
                ? t('Cancellation already requested', 'Abbruch bereits angefordert')
                : cancelBlock === 'switching'
                  ? t('Cancellation is no longer available', 'Abbruch nicht mehr verfügbar')
                  : t('Deployment already finished', 'Deployment bereits abgeschlossen')}</AlertTitle>
              <AlertDescription>{cancelBlock === 'requested'
                ? t('Shelter has already received the request. Wait for cleanup to finish; you do not need to send it again.', 'Shelter hat die Anfrage bereits erhalten. Warte, bis das Cleanup abgeschlossen ist; du musst sie nicht erneut senden.')
                : cancelBlock === 'switching'
                  ? t('Final activation has started. Cancelling now could interrupt the safe traffic switch.', 'Die finale Aktivierung hat begonnen. Ein Abbruch könnte jetzt die sichere Traffic-Umschaltung unterbrechen.')
                  : t('This deployment reached a final state and can no longer be cancelled. Close this dialog to review the latest status.', 'Dieses Deployment hat einen finalen Status erreicht und kann nicht mehr abgebrochen werden. Schließe diesen Dialog, um den aktuellen Status zu prüfen.')}</AlertDescription>
            </Alert>
          )}
          {cancelDeployment.isError && (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertTitle>{t('Deployment could not be cancelled', 'Deployment konnte nicht abgebrochen werden')}</AlertTitle>
              <AlertDescription>{localizedPageError(cancelDeployment.error, 'cancel', t)}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancelCloseRef} disabled={cancelDeployment.isPending}>
              {cancelBlock ? t('Close', 'Schließen') : t('Keep running', 'Weiterlaufen lassen')}
            </AlertDialogCancel>
            <Button
              variant="danger"
              loading={cancelDeployment.isPending}
              disabled={cancelDeployment.isPending || !cancellationAvailable}
              aria-describedby={cancelBlock ? 'cancel-deployment-status-change' : undefined}
              onClick={() => cancelDeployment.mutate()}
            >
              {!cancelDeployment.isPending && <CircleStop />} {t('Cancel deployment', 'Deployment abbrechen')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={rollbackOpen} onOpenChange={(open) => {
        if (rollback.isPending) return;
        setRollbackOpen(open);
        if (!open) rollback.reset();
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogMedia className="bg-warning/15 text-warning"><RotateCcw /></AlertDialogMedia>
            <AlertDialogTitle>{t('Roll back to this version?', 'Auf diese Version zurückrollen?')}</AlertDialogTitle>
            <AlertDialogDescription>{rollbackBlock
              ? t('The project status changed while this confirmation was open.', 'Der Projektstatus hat sich geändert, während diese Bestätigung geöffnet war.')
              : hasActiveProduction
                ? t(
                    'Shelter creates a new deployment from this immutable version. Current production stays online until the rollback passes its health check.',
                    'Shelter erstellt aus dieser unveränderlichen Version ein neues Deployment. Die aktuelle Produktion bleibt online, bis der Rollback seinen Healthcheck bestanden hat.',
                  )
                : t(
                    'Shelter creates a new deployment from this immutable version. It becomes the first production version only after its health check passes.',
                    'Shelter erstellt aus dieser unveränderlichen Version ein neues Deployment. Es wird erst nach einem erfolgreichen Healthcheck zur ersten Produktionsversion.',
                  )}</AlertDialogDescription>
          </AlertDialogHeader>
          <dl className="grid gap-3 rounded-lg border p-4 text-sm">
            <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted-foreground">{t('Live now','Aktuell live')}</dt>
              <dd><code>{(review?.activeId??project.activeDeploymentId)?.slice(-8)??'—'}</code></dd></div>
            <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted-foreground">{t('Restore version','Zielversion')}</dt>
              <dd><code>{deployment.id.slice(-8)}</code> · {formatDate(deployment.finishedAt ?? deployment.createdAt,locale)}</dd></div>
            {(review?.hostname || project.url) && <div className="flex flex-wrap justify-between gap-2"><dt className="text-muted-foreground">{t('Address','Adresse')}</dt>
              <dd className="[overflow-wrap:anywhere]">{review?.hostname??project.url}</dd></div>}
          </dl>
          <div className="grid gap-2 text-sm leading-relaxed text-muted-foreground">
            <p>{review?.environment==='built'?t('This static version keeps the values used at build time.','Diese statische Version behält die Werte aus ihrem Build.'):
              review?.environment==='changed'?t('Server settings have changed since that deployment. The restored app will use the current runtime variables.',
                'Seit diesem Deployment haben sich Servereinstellungen geändert. Die wiederhergestellte App nutzt die aktuellen Laufzeitvariablen.'):
              t('The app uses current runtime variables. Values built into the image stay as they were.',
                'Die App nutzt die aktuellen Laufzeitvariablen. Im Build enthaltene Werte bleiben unverändert.')}</p>
            <p>{t('Database changes and migrations remain in place.','Datenbankänderungen und Migrationen bleiben erhalten.')}</p>
          </div>
          {rollbackBlock && (
            <Alert id="rollback-deployment-status-change" role="status" aria-live="polite" className="border-warning/30 bg-warning/5">
              <AlertTriangle className="text-warning" />
              <AlertTitle>{t('Rollback is no longer available', 'Rollback nicht mehr verfügbar')}</AlertTitle>
              <AlertDescription>{rollbackBlock === 'deletion'
                ? t('Project deletion or cleanup is in progress. Rollback stays unavailable until the project is available again.', 'Die Projektlöschung oder das Cleanup läuft. Der Rollback bleibt nicht verfügbar, bis das Projekt wieder verfügbar ist.')
                : rollbackBlock === 'deployment-active'
                  ? t('Another deployment started. Wait for it to finish before starting a rollback.', 'Ein anderes Deployment wurde gestartet. Warte auf dessen Abschluss, bevor du einen Rollback startest.')
                  : rollbackBlock === 'target-active'
                    ? t('This version is now the active production version, so a rollback to it is no longer necessary.', 'Diese Version ist jetzt die aktive Produktionsversion; ein Rollback auf sie ist nicht mehr nötig.')
                    : rollbackBlock === 'cancellation'
                      ? t('Wait until the current cancellation request has finished before starting a rollback.', 'Warte, bis die aktuelle Abbruchanfrage abgeschlossen ist, bevor du einen Rollback startest.')
                      : t('This version is no longer a ready rollback target. Refresh the deployment history and choose another version.', 'Diese Version ist kein bereites Rollback-Ziel mehr. Aktualisiere den Deployment-Verlauf und wähle eine andere Version.')}</AlertDescription>
            </Alert>
          )}
          {rollback.isError && (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertTitle>{t('Rollback could not be started', 'Rollback konnte nicht gestartet werden')}</AlertTitle>
              <AlertDescription>{localizedPageError(rollback.error, 'rollback', t)}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel ref={rollbackCloseRef} disabled={rollback.isPending}>
              {rollbackBlock
                ? t('Close', 'Schließen')
                : hasActiveProduction
                  ? t('Keep current production', 'Aktuelle Produktion behalten')
                  : t('Do not start rollback', 'Rollback nicht starten')}
            </AlertDialogCancel>
            <Button
              loading={rollback.isPending}
              disabled={rollback.isPending || rollbackDisabled || !rollbackAvailable}
              aria-describedby={rollbackBlock ? 'rollback-deployment-status-change' : undefined}
              onClick={() => rollback.mutate()}
            >
              {!rollback.isPending && <RotateCcw />} {t('Start rollback', 'Rollback starten')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
