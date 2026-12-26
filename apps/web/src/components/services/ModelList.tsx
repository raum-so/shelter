import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AppWindow, ArrowLeft, ChevronRight, Plus, Tags, TextCursorInput } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import type { ManagedModel, ModelJob, ModelTask } from '@/api/model-types';
import { useI18n, type Translate } from '@/i18n';
import { Button, Skeleton, StatusBadge } from '@/components/ui';
import { Card, CardContent, CardHeader, CardTitle, CardAction } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { formatRelative } from '@/utils/format';

export function modelError(value: unknown, t: Translate) {
  const detail = value instanceof ApiError ? value.details : null;
  const code = detail && typeof detail === 'object' && 'code' in detail ? detail.code : value;
  switch (code) {
    case 'MODEL_REPOSITORY_INVALID':
      return t(
        'Enter owner/model or the repository URL on huggingface.co.',
        'Gib Anbieter/Modell oder die Repo-Adresse auf huggingface.co ein.',
      );
    case 'MODEL_HUB_UNAVAILABLE':
      return t(
        'Hugging Face could not be reached. Try again shortly.',
        'Hugging Face ist gerade nicht erreichbar. Versuche es gleich noch einmal.',
      );
    case 'MODEL_NOT_PUBLIC':
      return t(
        'Choose a public model with unrestricted downloads.',
        'Wähle ein öffentliches Modell mit frei zugänglichen Dateien.',
      );
    case 'MODEL_TASK_UNSUPPORTED':
      return t(
        'Choose Laya for classification or a GGUF for generation.',
        'Wähle Laya zum Einordnen oder ein GGUF-Modell zum Generieren.',
      );
    case 'MODEL_FILE_TOO_LARGE':
      return t(
        'Choose a smaller GGUF file, up to 4 GiB.',
        'Wähle eine kleinere GGUF-Datei mit höchstens 4 GiB.',
      );
    case 'MODEL_FILE_UNAVAILABLE':
      return t(
        'The selected file is no longer available. Ask Shelter to suggest a file.',
        'Die gewählte Datei ist nicht mehr verfügbar. Lass dir eine Datei vorschlagen.',
      );
    case 'MODEL_FORMAT_UNSUPPORTED':
    case 'MODEL_CATALOG_LIMIT':
      return t(
        'Use a repository with a complete GGUF file and a checksum.',
        'Wähle ein Repo mit einer vollständigen GGUF-Datei und Prüfsumme.',
      );
    case 'MODEL_METRICS_UNAVAILABLE':
    case 'MODEL_DOCKER_UNAVAILABLE':
      return t(
        'Server measurements are unavailable. Check the worker and retry.',
        'Aktuelle Serverwerte fehlen. Prüfe den Worker und versuche es erneut.',
      );
    case 'MODEL_ARCH_UNSUPPORTED':
      return t(
        'This server needs an ARM64 or x86-64 CPU.',
        'Der Server braucht eine ARM64- oder x86-64-CPU.',
      );
    case 'MODEL_CPU_LOW':
      return t('At least two CPU cores are needed.', 'Das Modell braucht mindestens zwei CPU-Kerne.');
    case 'MODEL_MEMORY_LOW':
      return t(
        'Not enough free memory. Choose a smaller file or free up RAM.',
        'Zu wenig Arbeitsspeicher. Wähle eine kleinere Datei oder gib RAM frei.',
      );
    case 'MODEL_DISK_LOW':
      return t(
        'Free up storage before installing this model.',
        'Gib vor der Installation Speicherplatz frei.',
      );
    case 'MODEL_REVIEW_EXPIRED':
    case 'MODEL_REVISION_CHANGED':
    case 'MODEL_CHANGED':
      return t(
        'The review is no longer current. Check again before continuing.',
        'Die Prüfung ist nicht mehr aktuell. Prüfe die Angaben erneut.',
      );
    case 'MODEL_CHECK_STALE':
    case 'MODEL_NOT_READY':
      return t(
        'Start the model and run a test before connecting an app.',
        'Starte das Modell und teste es, bevor du eine App verbindest.',
      );
    case 'MODEL_SERVER_REQUIRED':
      return t(
        'Choose a live app with a server runtime. Static sites cannot keep a private key.',
        'Wähle eine laufende App mit Server. Statische Seiten können keinen Schlüssel schützen.',
      );
    case 'MODEL_ENV_CONFLICT':
      return t(
        'The app already defines SHELTER_AI_URL or SHELTER_AI_TOKEN. Review its variables first.',
        'Die App setzt SHELTER_AI_URL oder SHELTER_AI_TOKEN bereits. Prüfe zuerst ihre Variablen.',
      );
    case 'MODEL_BOUND':
    case 'MODEL_BINDING_CHANGED':
      return t(
        'Disconnect the existing model connection first.',
        'Trenne zuerst die vorhandene Modellverbindung.',
      );
    case 'MODEL_CHECKSUM':
      return t(
        'The files did not pass verification. Nothing was activated.',
        'Die Dateien haben die Prüfung nicht bestanden. Es wurde nichts aktiviert.',
      );
    case 'MODEL_DOWNLOAD':
      return t(
        'The download failed. Check the repository and retry.',
        'Der Download ist fehlgeschlagen. Prüfe das Repo und versuche es erneut.',
      );
    case 'MODEL_PREDICTION':
      return t(
        'The model did not answer the test request. Try again when the server is less busy or choose a smaller model.',
        'Das Modell hat auf den Test nicht geantwortet. Versuche es bei geringerer Auslastung erneut oder wähle ein kleineres Modell.',
      );
    case 'MODEL_GATEWAY_UNAVAILABLE':
      return t(
        'The private connection is unavailable. Wait for the next check before trying again.',
        'Der private Zugang ist nicht erreichbar. Warte die nächste Prüfung ab und versuche es erneut.',
      );
    case 'MODEL_START':
    case 'MODEL_RUNTIME_FAILED':
    case 'MODEL_IMAGE':
      return t(
        'The model could not answer. Check server capacity and try another file.',
        'Das Modell konnte nicht antworten. Prüfe den Server und versuche eine andere Datei.',
      );
    case 'MODEL_PLAYGROUND_UNAVAILABLE':
      return t(
        'No response. Check whether the worker and model are available, or try a shorter text.',
        'Keine Antwort. Prüfe, ob Worker und Modell laufen, oder probiere einen kürzeren Text.',
      );
    case 'MODEL_BUSY':
    case 'DEPLOYMENT_ACTIVE':
    case 'CONNECTION_BUSY':
      return t(
        'An operation is already in progress. Try again when it finishes.',
        'Es läuft bereits ein Vorgang. Versuche es nach Abschluss erneut.',
      );
    case 'DEPLOYMENT_CANCELLED':
    case 'DEPLOYMENT_FAILED':
      return t(
        'The app update did not finish. Check the deployment before retrying.',
        'Das App-Update ist fehlgeschlagen. Prüfe das Deployment vor dem nächsten Versuch.',
      );
    case 'ACCESS_EXPIRED':
    case 'INSUFFICIENT_SCOPE':
      return t(
        'Access changed. Review permissions and start again.',
        'Der Zugriff hat sich geändert. Prüfe die Rechte und starte erneut.',
      );
    default:
      return t(
        'Could not complete the operation. Refresh and check its status.',
        'Der Vorgang konnte nicht abgeschlossen werden. Aktualisiere die Ansicht und prüfe den Status.',
      );
  }
}
export function taskName(task: ModelTask, t: Translate) {
  return task === 'classify' ? t('Classify text', 'Text einordnen') : t('Generate text', 'Text generieren');
}
export function busyJob(job: ModelJob | null) {
  return !!job && !['completed', 'failed', 'cancelled'].includes(job.phase);
}
export function phaseLabel(phase: string, t: Translate) {
  const labels: Record<string, string> = {
    'waiting-metrics': t('Waiting for current server data', 'Wartet auf aktuelle Serverdaten'),
    'waiting-activation': t('Checking available capacity', 'Freie Kapazität wird geprüft'),
    'preparing-runtime': t('Preparing model software', 'Modellsoftware wird vorbereitet'),
    requested: t('Waiting', 'Wartet'),
    downloaded: t('Waiting for verification', 'Wartet auf Prüfung'),
    downloading: t('Downloading model', 'Modell wird geladen'),
    verifying: t('Verifying files', 'Dateien werden geprüft'),
    warming: t('Starting and testing', 'Start und Test laufen'),
    switching: t('Switching version', 'Version wird gewechselt'),
    deploying: t('Updating app', 'App wird aktualisiert'),
    testing: t('Running example', 'Beispiel läuft'),
    cleanup: t('Finishing', 'Wird abgeschlossen'),
    retiring: t('Stopping model', 'Modell wird gestoppt'),
    ready: t('Running', 'Läuft'),
    stopped: t('Paused', 'Pausiert'),
    failed: t('Needs attention', 'Prüfung erforderlich'),
    degraded: t('Unavailable', 'Nicht erreichbar'),
  };
  return labels[phase] ?? t('Working', 'Vorgang läuft');
}
export function modelReady(model: ManagedModel) {
  return (
    model.state === 'ready' &&
    !!model.active &&
    !!model.checkedAt &&
    Date.now() - Date.parse(model.checkedAt) <= 90000
  );
}
export function useModels(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['models'],
    queryFn: api.models,
    retry: 1,
    refetchInterval: (query) =>
      query.state.data?.models?.some((m) => busyJob(m.job)) ||
      (query.state.data?.playgroundAvailable === false && query.state.data?.models?.some((m) => m.active))
        ? 2000
        : 15000,
  });
}
export function ModelStatus({ model }: { model: ManagedModel }) {
  const { t } = useI18n();
  const busy = busyJob(model.job);
  const old = model.state === 'ready' && !modelReady(model);
  const status = busy
    ? 'provisioning'
    : old
      ? 'unknown'
      : model.state === 'ready'
        ? 'running'
        : model.state === 'stopped'
          ? 'stopped'
          : 'error';
  return (
    <StatusBadge
      status={status}
      label={
        busy && model.job?.cancelling
          ? t('Cancelling', 'Wird abgebrochen')
          : old && !busy
            ? t('Check needed', 'Status prüfen')
            : phaseLabel(busy ? model.job!.phase : model.state, t)
      }
    />
  );
}
export function ServicesBack() {
  const { t } = useI18n();
  return (
    <Link to="/services" className="inline-flex items-center gap-1.5 hover:text-foreground">
      <ArrowLeft className="size-3.5" aria-hidden="true" />
      {t('Services', 'Dienste')}
    </Link>
  );
}
export function ModelList() {
  const { t, locale } = useI18n();
  const models = useModels();
  if (models.isPending) return <Skeleton className="h-28" />;
  if (models.isError)
    return (
      <Alert>
        <AlertDescription>
          {t('Models could not be loaded.', 'Modelle konnten nicht geladen werden.')}
          <Button size="sm" variant="outline" onClick={() => void models.refetch()}>
            {t('Retry', 'Erneut versuchen')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  const rows = models.data.models;
  const add = (
    <Button asChild size="sm" variant="outline">
      <Link to="/services/models/new">
        <Plus data-icon="inline-start" />
        {t('Add AI', 'KI hinzufügen')}
      </Link>
    </Button>
  );
  if (!rows.length)
    return (
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-muted/40">
              <TextCursorInput className="size-5 text-muted-foreground" aria-hidden="true" />
            </span>
            <div className="grid gap-1">
              <h2 className="font-semibold">{t('AI models', 'KI-Modelle')}</h2>
              <p className="text-sm text-muted-foreground">
                {t(
                  'Run a model from Hugging Face on this server.',
                  'Betreibe ein Modell von Hugging Face auf diesem Server.',
                )}
              </p>
            </div>
          </div>
          {add}
        </CardContent>
      </Card>
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="flex items-center gap-2">
            {t('AI models', 'KI-Modelle')} <Badge variant="secondary">{rows.length}</Badge>
          </h2>
        </CardTitle>
        <CardAction>{add}</CardAction>
      </CardHeader>
      <CardContent>
        <div className="divide-y">
          {rows.map((model) => {
            const info = model.active ?? model.desired;
            const Icon = info.task === 'generate' ? TextCursorInput : Tags;
            return (
              <article
                key={model.id}
                className="grid min-w-0 items-center gap-4 py-5 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1fr)_minmax(12rem,0.7fr)_auto]"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-muted/40">
                    <Icon className="size-5 text-muted-foreground" aria-hidden="true" />
                  </span>
                  <div className="grid min-w-0 gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="min-w-0 text-base font-semibold tracking-tight [overflow-wrap:anywhere]">
                        <Link to={'/services/models/' + model.id} className="hover:underline">
                          {info.repository.split('/')[1]}
                        </Link>
                      </h3>
                      <ModelStatus model={model} />
                    </div>
                    <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                      {taskName(info.task, t)} · {info.repository.split('/')[0]}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground sm:col-start-1 sm:pl-[3.25rem] xl:col-start-2 xl:flex-col xl:pl-0">
                  <span className="flex items-center gap-1.5">
                    <AppWindow className="size-3.5" aria-hidden="true" />
                    {model.bindings.length === 1
                      ? t('1 connected app', '1 verbundene App')
                      : t('{n} connected apps', '{n} verbundene Apps', { n: model.bindings.length })}
                  </span>
                  {model.testedAt && (
                    <span>
                      {t('Last test', 'Letzter Test')} {formatRelative(model.testedAt, locale)}
                    </span>
                  )}
                </div>
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="sm:col-start-2 sm:row-span-2 sm:row-start-1 xl:col-start-3 xl:row-span-1"
                >
                  <Link to={'/services/models/' + model.id}>
                    {t('Manage', 'Verwalten')}
                    <ChevronRight data-icon="inline-end" />
                  </Link>
                </Button>
              </article>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
