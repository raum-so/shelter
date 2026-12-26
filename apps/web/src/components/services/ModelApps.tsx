import { useExpertMode } from '@/components/ExpertMode';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AppWindow, Copy, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/api/client';
import type { ManagedModel, ModelDecision } from '@/api/model-types';
import { useI18n } from '@/i18n';
import { Button, SelectField, Skeleton } from '@/components/ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { copyText } from '@/lib/clipboard';
import { modelError, modelReady, useModels } from './ModelList';
import { acceptsModel } from './ProjectModel';

export function ModelApps({
  model,
  initial,
  busy,
  send,
}: {
  model: ManagedModel;
  initial: string;
  busy: boolean;
  send: (decision: ModelDecision) => void;
}) {
  const { t } = useI18n();
  const { expert } = useExpertMode();
  const [selected, setSelected] = useState(initial);
  const [disconnect, setDisconnect] = useState('');
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const models = useModels();
  const candidates = (projects.data ?? []).filter(
    (app) =>
      acceptsModel(app) &&
      !(models.data?.models ?? [model]).some((m) => m.bindings.some((link) => link.projectId === app.id)),
  );
  const remove = model.bindings.some((b) => b.projectId === disconnect && b.stage === 'active');
  const current = candidates.some((p) => p.id === selected) ? selected : '';
  const projectId = remove ? disconnect : current;
  const active = modelReady(model);
  const review = useQuery({
    queryKey: ['model-connection', model.id, model.revision, projectId, remove],
    queryFn: () => api.previewModelConnection({ modelId: model.id, projectId, remove }),
    enabled: !!projectId && !busy && (active || remove),
    retry: false,
    staleTime: 0,
  });
  const task = model.desired.task;
  const code = [
    'const reply = await fetch(process.env.SHELTER_AI_URL + "/' + task + '", {',
    '  method: "POST",',
    '  headers: {',
    '    Authorization: "Bearer " + process.env.SHELTER_AI_TOKEN,',
    '    "Content-Type": "application/json"',
    '  },',
    '  body: JSON.stringify(' +
      (task === 'classify'
        ? '{ text: "Where is my package?", labels: ["Billing", "Delivery"] }'
        : '{ text: "The capital of France is", maxTokens: 12 }') +
      '),',
    '  signal: AbortSignal.timeout(35000)',
    '});',
    'if (!reply.ok) throw new Error("Inference failed: " + reply.status);',
    'const { ' + (task === 'classify' ? 'label' : 'text') + ' } = await reply.json();',
  ].join('\n');
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.8fr)_minmax(16rem,1fr)]">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{remove ? t('Disconnect app', 'App trennen') : t('Connect app', 'App verbinden')}</h2>
          </CardTitle>
          <CardDescription>
            {t(
              'Only the production server gets access. Previews and browser code stay disconnected.',
              'Nur der Produktionsserver erhält Zugriff. Previews und Browser-Code bleiben getrennt.',
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-4">
          {!remove &&
            (projects.isPending ? (
              <Skeleton className="h-16" />
            ) : projects.isError ? (
              <Button variant="outline" onClick={() => void projects.refetch()}>
                {t('Retry loading apps', 'Apps erneut laden')}
              </Button>
            ) : candidates.length ? (
              <SelectField
                label={t('App', 'App')}
                value={current}
                disabled={busy}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">{t('Choose an app', 'App auswählen')}</option>
                {candidates.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.name}
                  </option>
                ))}
              </SelectField>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t(
                  'No other live app with a server runtime is available. Static sites cannot store private keys.',
                  'Es ist keine weitere laufende App mit Server verfügbar. Statische Seiten können private Schlüssel nicht schützen.',
                )}
              </p>
            ))}
          {!active && !remove && (
            <p className="text-sm text-muted-foreground">
              {t(
                'You can connect an app once the model has passed its test.',
                'Sobald der Modelltest erfolgreich ist, kannst du eine App verbinden.',
              )}
            </p>
          )}
          {projectId &&
            (active || remove) &&
            !busy &&
            (review.isPending ? (
              <Skeleton className="h-24" />
            ) : review.isError ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {modelError(review.error, t)}
                  <Button size="sm" variant="outline" onClick={() => void review.refetch()}>
                    {t('Retry', 'Erneut versuchen')}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : (
              <div className="grid min-w-0 gap-3 rounded-lg border p-4 text-sm">
                <h3 className="font-medium [overflow-wrap:anywhere]">
                  {review.data.name} · {t('Production', 'Produktion')}
                </h3>
                <p className="leading-relaxed text-muted-foreground">
                  {remove
                    ? t(
                        'Shelter deploys the current app without the model. The previous key stops working after the change.',
                        'Shelter veröffentlicht die App ohne Modellzugriff. Nach dem Wechsel verliert der bisherige Schlüssel seine Gültigkeit.',
                      )
                    : t(
                        'Shelter adds a private address and a dedicated key at runtime and deploys the current app. Your code must use them to call the model.',
                        'Shelter hinterlegt eine private Adresse und einen eigenen Schlüssel zur Laufzeit und veröffentlicht die App. Dein Code muss beide für Modellanfragen nutzen.',
                      )}
                </p>
                <dl className="grid min-w-0 gap-2 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-muted-foreground">{t('Source', 'Quelle')}</dt>
                    <dd className="[overflow-wrap:anywhere]">
                      {review.data.branch ?? t('Current upload', 'Aktueller Upload')}
                    </dd>
                  </div>
                </dl>
                <details open={expert} className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer rounded-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
                    {t('Variable names', 'Variablennamen')}
                  </summary>
                  <div className="mt-2 grid gap-1">
                    {review.data.variables.map((key) => (
                      <code key={key}>{key}</code>
                    ))}
                  </div>
                </details>
                <Button
                  className="mt-1 w-fit max-w-full"
                  variant={remove ? 'destructive' : 'primary'}
                  disabled={review.isFetching || busy}
                  onClick={() =>
                    send({
                      action: { kind: remove ? 'model-unbind' : 'model-bind', projectId, modelId: model.id },
                      revision: model.revision,
                      appRevision: review.data.revision,
                      deploymentId: review.data.activeDeploymentId,
                    })
                  }
                >
                  {remove
                    ? t('Disconnect and deploy', 'Trennen und aktualisieren')
                    : t('Connect and deploy', 'Verbinden und aktualisieren')}
                </Button>
              </div>
            ))}
          {remove && (
            <Button className="w-fit" variant="outline" disabled={busy} onClick={() => setDisconnect('')}>
              {t('Cancel', 'Abbrechen')}
            </Button>
          )}
          <details open={expert} className="min-w-0 border-t pt-4">
            <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
              {t('Server code example', 'Codebeispiel für den Server')}
            </summary>
            <div className="mt-4 grid min-w-0 gap-3">
              <p className="text-sm leading-relaxed text-muted-foreground">
                {t(
                  'Use on the server only. One request at a time, up to 20 per minute per app. Wait before retrying HTTP 429.',
                  'Nur auf dem Server nutzen. Eine Anfrage gleichzeitig, bis zu 20 pro Minute und App. Warte bei HTTP 429 vor dem nächsten Versuch.',
                )}
              </p>
              <pre
                className="max-w-full overflow-x-auto rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed"
                tabIndex={0}
              >
                <code>{code}</code>
              </pre>
              <Button
                className="w-fit"
                size="sm"
                variant="outline"
                onClick={async () => {
                  try {
                    await copyText(code);
                    toast.success(t('Example copied', 'Beispiel kopiert'));
                  } catch {
                    toast.error(t('Could not copy example', 'Beispiel konnte nicht kopiert werden'));
                  }
                }}
              >
                <Copy data-icon="inline-start" />
                {t('Copy example', 'Beispiel kopieren')}
              </Button>
            </div>
          </details>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>{t('Connected apps', 'Verbundene Apps')}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          {!model.bindings.length && (
            <p className="text-sm text-muted-foreground">
              {t('No app connected yet.', 'Noch keine App verbunden.')}
            </p>
          )}
          {model.bindings.map((link) => (
            <div
              key={link.projectId}
              className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
            >
              <Link
                className="flex min-w-0 items-center gap-2 text-sm font-medium hover:underline [overflow-wrap:anywhere]"
                to={'/projects/' + link.projectId}
              >
                <AppWindow className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                {link.name}
              </Link>
              {link.stage === 'active' ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDisconnect(link.projectId)}
                >
                  <Unplug data-icon="inline-start" />
                  {t('Disconnect', 'Trennen')}
                </Button>
              ) : (
                <span className="text-sm text-muted-foreground">{t('Updating', 'Wird aktualisiert')}</span>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
