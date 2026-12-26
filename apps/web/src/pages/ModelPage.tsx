import { useExpertMode } from '@/components/ExpertMode';
import { SectionTabs } from '@/components/SectionTabs';
import { WorkspaceIcon } from '@/components/WorkspaceIcon';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, RotateCw, Play, Pause, Trash2 } from 'lucide-react';
import { api } from '@/api/client';
import type { ManagedModel, ModelDecision } from '@/api/model-types';
import { useI18n } from '@/i18n';
import { Button, Field, PageIntro, Skeleton } from '@/components/ui';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardTitle, CardHeader } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Spinner } from '@/components/ui/spinner';
import { formatBytes } from '@/utils/server-metrics';
import { formatDate, formatRelative } from '@/utils/format';
import {
  modelError,
  taskName,
  licenseName,
  ModelStatus,
  busyJob,
  phaseLabel,
  ServicesBack,
  useModels,
} from '@/components/services/ModelList';
import { ModelPlayground } from '@/components/services/ModelPlayground';
import { ModelApps } from '@/components/services/ModelApps';

export function ModelPage() {
  const { id } = useParams();
  const { t } = useI18n();
  const query = useModels();
  if (query.isPending) return <Skeleton className="h-52" />;
  const model = query.data?.models?.find((row) => row.id === id);
  if (!model || query.isError)
    return (
      <div className="grid gap-4">
        <ServicesBack />
        <Alert>
          <AlertDescription>
            {t('Model unavailable.', 'Modell nicht verfügbar.')}
            <Button
              size="sm"
              variant="outline"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {t('Refresh', 'Aktualisieren')}
            </Button>
          </AlertDescription>
        </Alert>
      </div>
    );
  return <Workspace key={model.id} model={model} available={query.data?.playgroundAvailable !== false} />;
}

function Workspace({ model, available }: { model: ManagedModel; available: boolean }) {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [confirm, setConfirm] = useState<'model-stop' | 'model-delete' | null>(null);
  const [typed, setTyped] = useState('');
  const { expert } = useExpertMode();
  const requested = params.get('tab');
  const tab = requested === 'apps' || requested === 'settings' ? requested : 'overview';
  const info = model.active ?? model.desired;
  const job = model.job;
  const running = busyJob(job);
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['models'] }),
      client.invalidateQueries({ queryKey: ['projects'] }),
    ]);
  };
  const action = useMutation({
    mutationFn: api.modelAction,
    retry: false,
    onSuccess: async (_, decision) => {
      setConfirm(null);
      setTyped('');
      if (decision.action.kind === 'model-delete') navigate('/services', { replace: true });
      await refresh();
    },
  });
  const cancel = useMutation({ mutationFn: api.cancelModelAction, onSuccess: refresh, retry: false });
  const busy = running || action.isPending || cancel.isPending;
  const risk = confirm === 'model-delete';
  const ready = model.state === 'ready' && !!model.active;
  const stale = ready && (!model.checkedAt || Date.now() - Date.parse(model.checkedAt) > 90000);
  const code = job?.phase === 'failed' ? job.errorCode : model.errorCode;
  const submit = (decision: ModelDecision) => {
    cancel.reset();
    action.mutate(decision);
  };
  const status = action.isError ? action.error : cancel.isError ? cancel.error : code;
  const tabs = [
    ['overview', t('Overview', 'Übersicht')],
    ['apps', t('Apps', 'Apps')],
    ['settings', t('Settings', 'Einstellungen')],
  ] as const;
  const choose = (next: string) => {
    setParams(next === 'overview' ? {} : { tab: next }, { replace: true });
  };
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageIntro
        mark={<WorkspaceIcon name="model" className="size-11 sm:size-13" />}
        eyebrow={<ServicesBack />}
        title={info.repository.split('/')[1]}
        description={<>
          {tab === 'apps'
            ? t('Choose which apps may use this model. Review the changes before updating an app.', 'Wähle, welche Apps dieses Modell nutzen dürfen. Prüfe die Änderungen vor dem Aktualisieren.')
            : tab === 'settings'
              ? t('Check the installed version, replace it or remove the model from this server.', 'Prüfe die installierte Version, ersetze sie oder entferne das Modell vom Server.')
              : t('Check whether this model responds on your server and try it with a short text.', 'Prüfe, ob das Modell auf deinem Server antwortet, und probiere es mit einem kurzen Text aus.')}
          {expert && <span className="mt-1 block text-xs">{info.repository} · {taskName(info.task, t)}</span>}
        </>}
        actions={
          <>
            <ModelStatus model={model} />
            {!running && !model.active && (
              <Button
                loading={action.isPending}
                disabled={busy}
                onClick={() =>
                  submit({ action: { kind: 'model-start', modelId: model.id }, revision: model.revision })
                }
              >
                <Play data-icon="inline-start" />
                {model.state === 'failed'
                  ? t('Retry', 'Erneut versuchen')
                  : t('Start model', 'Modell starten')}
              </Button>
            )}
            {!busy && ready && !stale && tab !== 'apps' && (
              <Button onClick={() => choose('apps')}>
                {model.bindings.length
                  ? t('Manage apps', 'Apps verwalten')
                  : t('Connect app', 'App verbinden')}
                <ArrowRight data-icon="inline-end" />
              </Button>
            )}
            {running &&
              job &&
              [
                'requested',
                'waiting-metrics',
                'waiting-activation',
                'downloading',
                'preparing-runtime',
                'downloaded',
                'verifying',
                'warming',
                'testing',
              ].includes(job.phase) && (
                <Button
                  variant="outline"
                  disabled={job.cancelling || cancel.isPending}
                  loading={cancel.isPending}
                  onClick={() => cancel.mutate({ jobId: job.id, modelId: model.id })}
                >
                  {t('Cancel', 'Abbrechen')}
                </Button>
              )}
          </>
        }
      />
      {running && job && (
        <Alert role="status">
          <Spinner />
          <AlertTitle>{phaseLabel(job.phase, t)}</AlertTitle>
          <AlertDescription>
            {job.phase === 'downloading' && !!job.downloadedBytes && (
              <span className="font-medium tabular-nums">
                {t('{amount} of {total} downloaded', '{amount} von {total} geladen', {
                  amount: formatBytes(job.downloadedBytes, locale),
                  total: formatBytes(model.desired.bytes, locale),
                })}
              </span>
            )}
            {job.deploymentId ? (
              <Link className="underline underline-offset-4" to={'/projects/' + job.projectId}>
                {t('Follow the deployment', 'Deployment ansehen')}
              </Link>
            ) : model.active && job.kind === 'model-update' ? (
              t(
                'Your current version continues to serve requests.',
                'Die bisherige Version beantwortet weiter Anfragen.',
              )
            ) : (
              t(
                'You can leave this page. Shelter will continue on the server.',
                'Du kannst die Seite verlassen. Shelter arbeitet auf dem Server weiter.',
              )
            )}
          </AlertDescription>
        </Alert>
      )}
      {!running && status && !confirm && (
        <Alert variant="destructive">
          {model.active && model.state === 'ready' && job?.kind === 'model-update' && (
            <AlertTitle>
              {t('The previous version is still running.', 'Die vorige Version läuft weiter.')}
            </AlertTitle>
          )}
          <AlertDescription>
            {modelError(status, t)}
            {job?.deploymentId && (
              <Link to={'/projects/' + job.projectId} className="underline underline-offset-4">
                {t('Open app', 'App öffnen')}
              </Link>
            )}
          </AlertDescription>
        </Alert>
      )}
      {stale && available && (
        <Alert>
          <AlertDescription>
            {t(
              'The last server check is out of date. Run an example to confirm availability.',
              'Die letzte Serverprüfung ist veraltet. Teste ein Beispiel, um die Verfügbarkeit zu prüfen.',
            )}
          </AlertDescription>
        </Alert>
      )}
      <Tabs
        value={tab}
        onValueChange={choose}
        className="gap-6"
      >
        <SectionTabs label={t('Model sections', 'Modellbereiche')} items={tabs.map(([id, label]) => ({ id, label }))}
          selected={tab} onSelect={choose} />
        <TabsContent
          value="overview"
          className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.8fr)_minmax(16rem,1fr)]"
        >
          <ModelPlayground
            key={model.revision}
            model={model}
            busy={busy}
            send={submit}
            available={available}
            onChecked={() => void client.invalidateQueries({ queryKey: ['models'] })}
          />
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>{t('On this server', 'Auf diesem Server')}</h2>
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              <dl className="grid gap-3">
                {[
                  [
                    t('Last test', 'Letzter Test'),
                    model.testedAt ? formatRelative(model.testedAt, locale) : '—',
                  ],
                  [
                    t('Last checked', 'Zuletzt geprüft'),
                    model.checkedAt ? formatDate(model.checkedAt, locale) : '—',
                  ],
                  [t('Connected apps', 'Verbundene Apps'), model.bindings.length],
                  [t('Model files', 'Modelldateien'), formatBytes(info.bytes, locale)],
                ].map(([label, value]) => (
                  <div key={label} className="flex flex-wrap justify-between gap-2">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <details open={expert} className="border-t pt-4">
                <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
                  {t('Performance', 'Leistung')}
                </summary>
                {model.metrics ? (
                  <dl className="mt-4 grid gap-3 text-sm">
                    {[
                      [t('Peak memory', 'Höchster Speicherbedarf'), formatBytes(model.metrics.peakMemory, locale)],
                      [
                        t('Median latency', 'Mittlere Antwortzeit'),
                        model.metrics.p50 === null ? '—' : model.metrics.p50 + ' ms',
                      ],
                      [
                        t('95th percentile', '95 % der Antworten in höchstens'),
                        model.metrics.p95 === null ? '—' : model.metrics.p95 + ' ms',
                      ],
                      [t('Completed', 'Abgeschlossen'), model.metrics.completed],
                      [t('Busy', 'Ausgelastet'), model.metrics.busy],
                      [t('Failed', 'Fehlgeschlagen'), model.metrics.failed],
                    ].map(([label, value]) => (
                      <div key={label} className="flex flex-wrap justify-between gap-2">
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-3 text-muted-foreground">
                    {t('No measurements yet.', 'Noch keine Messwerte.')}
                  </p>
                )}
              </details>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="apps">
          <ModelApps model={model} busy={busy} initial={params.get('project') ?? ''} send={submit} />
        </TabsContent>
        <TabsContent value="settings" className="grid gap-6">
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>{t('Model version', 'Modellversion')}</h2>
              </CardTitle>
              <CardDescription>
                {t(
                  'Updates are tested before any app switches to them.',
                  'Updates werden geprüft, bevor eine App sie verwendet.',
                )}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              <div className="grid min-w-0 gap-1 text-sm [overflow-wrap:anywhere]">
                <a
                  className="w-fit underline underline-offset-4"
                  target="_blank"
                  rel="noopener noreferrer"
                  href={'https://huggingface.co/' + info.repository + '/tree/' + info.revision}
                >
                  {info.repository}
                </a>
                <span className="text-muted-foreground">
                  {info.license
                    ? t('License · {license}', 'Lizenz · {license}', { license: licenseName(info.license) })
                    : t('Check license', 'Lizenz prüfen')}
                </span>
                <details open={expert} className="min-w-0 text-muted-foreground">
                  <summary className="w-fit cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
                    {t('Version details', 'Versionsdetails')}
                  </summary>
                  <div className="grid gap-1 text-xs">
                    <span>{info.file} · {info.runtime}</span>
                    <code>{info.revision}</code>
                  </div>
                </details>
              </div>
              {!busy && (
                <Button asChild variant="outline" className="w-fit">
                  <Link to={'/services/models/' + model.id + '/update'}>
                    <RotateCw data-icon="inline-start" />
                    {t('Check for an update', 'Nach Update suchen')}
                  </Link>
                </Button>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>{t('Availability', 'Verfügbarkeit')}</h2>
              </CardTitle>
              <CardDescription>
                {model.bindings.length
                  ? t(
                      'Disconnect all apps before deleting this model.',
                      'Trenne vor dem Löschen alle Apps vom Modell.',
                    )
                  : t(
                      'Stopping keeps the model files so you can start again later.',
                      'Beim Stoppen bleiben die Dateien für einen späteren Neustart erhalten.',
                    )}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {model.active && (
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() => {
                    action.reset();
                    setConfirm('model-stop');
                  }}
                >
                  <Pause data-icon="inline-start" />
                  {t('Stop model', 'Modell stoppen')}
                </Button>
              )}
              <Button
                disabled={busy || !!model.bindings.length}
                variant="destructive"
                onClick={() => {
                  action.reset();
                  setConfirm('model-delete');
                }}
              >
                <Trash2 data-icon="inline-start" />
                {t('Delete model', 'Modell löschen')}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
      <Dialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open && !action.isPending) {
            setConfirm(null);
            setTyped('');
            action.reset();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {risk ? t('Delete model?', 'Modell löschen?') : t('Stop model?', 'Modell stoppen?')}
            </DialogTitle>
            <DialogDescription>
              {risk
                ? t(
                    'This removes access and deletes files unused by other models. This cannot be undone.',
                    'Der Zugriff endet. Dateien, die kein anderes Modell verwendet, werden endgültig gelöscht.',
                  )
                : t(
                    'Connected apps cannot use this model until you start it again.',
                    'Verbundene Apps können das Modell erst nach dem nächsten Start wieder nutzen.',
                  )}
            </DialogDescription>
          </DialogHeader>
          {risk ? (
            <Field
              label={t('Enter {name} to confirm', 'Gib zum Bestätigen {name} ein', { name: info.repository })}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
            />
          ) : (
            <p className="text-sm [overflow-wrap:anywhere]">
              {model.bindings.map((b) => b.name).join(', ') || info.repository}
            </p>
          )}
          {action.isError && (
            <Alert variant="destructive">
              <AlertDescription>{modelError(action.error, t)}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={action.isPending}
              onClick={() => {
                setConfirm(null);
                setTyped('');
                action.reset();
              }}
            >
              {t('Cancel', 'Abbrechen')}
            </Button>
            <Button
              variant="destructive"
              loading={action.isPending}
              disabled={busy || (risk && typed !== info.repository)}
              onClick={() => {
                if (confirm)
                  submit({
                    action: { kind: confirm, modelId: model.id },
                    revision: model.revision,
                    ...(risk ? { confirmation: typed } : {}),
                  });
              }}
            >
              {risk ? t('Delete model', 'Modell löschen') : t('Stop model', 'Modell stoppen')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
