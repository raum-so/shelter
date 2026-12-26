import { useExpertMode } from '@/components/ExpertMode';
import { WorkspaceIcon } from '@/components/WorkspaceIcon';
import { useState, useRef, useEffect } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowUpRight,
  CircleCheck,
  CircleAlert,
  HardDrive,
  MemoryStick,
  Server,
  Tags,
  TextCursorInput,
} from 'lucide-react';
import { api } from '@/api/client';
import type { ManagedModel, ModelReview, ModelTask } from '@/api/model-types';
import { useI18n } from '@/i18n';
import { Button, Field, SelectField, PageIntro, Skeleton } from '@/components/ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Badge } from '@/components/ui/badge';
import { formatBytes } from '@/utils/server-metrics';
import { acceptsModel } from '@/components/services/ProjectModel';
import { LayaStarter } from '@/components/services/LayaStarter';
import { licenseName, modelError, taskName, ServicesBack, useModels } from '@/components/services/ModelList';

const defaults = { classify: 'Infin8-AI/laya', generate: 'Qwen/Qwen3-0.6B-GGUF' };
function repositoryName(input: string) {
  return input
    .trim()
    .replace(/^https:\/\/huggingface\.co\//, '')
    .replace(/\/$/, '')
    .toLowerCase();
}

export function ModelSetupPage() {
  const { id } = useParams();
  if (!id) return <Setup key="new" />;
  return <Replacement key={id} id={id} />;
}
function Replacement({ id }: { id: string }) {
  const models = useModels();
  const { t } = useI18n();
  const model = models.data?.models.find((row) => row.id === id);
  if (models.isPending) return <Skeleton className="h-52" />;
  if (!model || models.isError)
    return (
      <Alert>
        <AlertDescription>
          <ServicesBack />
          {t('Model unavailable.', 'Modell nicht verfügbar.')}
        </AlertDescription>
      </Alert>
    );
  return <Setup current={model} />;
}

function Setup({ current }: { current?: ManagedModel }) {
  const { t, locale } = useI18n();
  const { expert } = useExpertMode();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [task, setTask] = useState<ModelTask>(current?.desired.task ?? 'generate');
  const [repository, setRepository] = useState(current?.desired.repository ?? defaults[task]);
  const [selectedFile, setSelectedFile] = useState(
    current?.desired.task === 'generate' ? current.desired.file : undefined,
  );
  const [params] = useSearchParams();
  const [preferredProject, setProject] = useState(params.get('project') ?? '');
  const models = useModels(!current);
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects, enabled: !current });
  const candidates =
    projects.data?.filter(
      (app) =>
        acceptsModel(app) &&
        !models.data?.models?.some((m) => m.bindings.some((link) => link.projectId === app.id)),
    ) ?? [];
  const project = candidates.some((p) => p.id === preferredProject) ? preferredProject : '';
  const review = useMutation({
    mutationFn: api.inspectModel,
    retry: false,
    onSuccess: ({ model }, input) => {
      // A verified Hub URL and its short name identify the same repository.
      if (repositoryName(input.repository) === model.repository.toLowerCase())
        setRepository((value) => (value === input.repository ? model.repository : value));
    },
  });
  const submit = useMutation({
    mutationFn: api.modelAction,
    retry: false,
    onSuccess: async ({ job }) => {
      await client.invalidateQueries({ queryKey: ['models'] });
      navigate(
        '/services/models/' +
          job.modelId +
          (project ? '?tab=apps&project=' + encodeURIComponent(project) : ''),
      );
    },
  });
  function reset() {
    setSelectedFile(undefined);
    review.reset();
    submit.reset();
  }
  function check(file?: string) {
    setSelectedFile(file);
    submit.reset();
    review.mutate({ repository, task, ...(file ? { file } : {}) });
  }
  const busy = review.isPending || submit.isPending;
  const data = review.data;
  const result = useRef<HTMLElement>(null);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    setExpired(false);
    if (!data?.reviewId) return;
    const timeout = setTimeout(() => setExpired(true), Math.max(0, data.expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [data]);
  useEffect(() => {
    if (data && window.matchMedia?.('(max-width: 1279px)').matches) {
      result.current?.scrollIntoView?.({ behavior: 'instant', block: 'nearest' });
      result.current?.focus({ preventScroll: true });
    }
  }, [data]);
  const ready = !!data?.reviewId && data.capacity.fits && !busy && !expired;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageIntro
        mark={<WorkspaceIcon name="model" className="size-11 sm:size-13" />}
        eyebrow={
          current ? (
            <Link
              to={'/services/models/' + current.id}
              className="inline-flex items-center gap-1.5 hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              {current.desired.repository}
            </Link>
          ) : (
            <ServicesBack />
          )
        }
        help={t('The server check estimates how much space and memory the model needs. Only a successful test after installation shows it can respond.', 'Die Serverprüfung schätzt den Speicherbedarf. Ob das Modell wirklich antwortet, zeigt erst der Test nach der Installation.')}
        title={
          current ? t('Update model', 'Modell aktualisieren') : t('Add an AI model', 'KI-Modell hinzufügen')
        }
        description={
          current
            ? t(
                'The current model stays available until its replacement passes the test.',
                'Das bisherige Modell bleibt verfügbar, bis die neue Version den Test besteht.',
              )
            : t(
                'Choose a model from Hugging Face and check if this server has room for it.',
                'Wähle ein Modell von Hugging Face und prüfe, ob dein Server dafür ausreicht.',
              )
        }
      />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy && repository.trim())
                check(selectedFile ?? (data?.model.task === 'generate' ? data.model.file : undefined));
            }}
          >
            <Card>
              <CardHeader>
                <CardTitle>
                  <h2>{t('Model', 'Modell')}</h2>
                </CardTitle>
                <CardDescription>
                  {t(
                    'Runs privately on this server. Model hosting is experimental.',
                    'Das Modell läuft privat auf deinem Server. Diese Funktion ist noch in der Erprobung.',
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-5">
                {!current && (
                  <RadioGroup
                    disabled={busy}
                    aria-label={t('Task', 'Aufgabe')}
                    value={task}
                    onValueChange={(value) => {
                      const next = value as ModelTask;
                      setTask(next);
                      setRepository(defaults[next]);
                      reset();
                    }}
                    className="grid gap-3 sm:grid-cols-2"
                  >
                    {(['generate', 'classify'] as const).map((option) => {
                      const Icon = option === 'generate' ? TextCursorInput : Tags;
                      return (
                        <label
                          key={option}
                          className="flex cursor-pointer items-start gap-3 rounded-lg border p-4 text-sm has-aria-checked:border-primary has-aria-checked:bg-muted/30"
                        >
                          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="grid flex-1 gap-1 font-medium">
                            {taskName(option, t)}
                            <span className="font-normal leading-relaxed text-muted-foreground">
                              {option === 'generate'
                                ? t('Complete short texts.', 'Kurze Texte vervollständigen.')
                                : t('Sort messages into categories.', 'Nachrichten in Kategorien sortieren.')}
                            </span>
                          </span>
                          <RadioGroupItem value={option} className="mt-0.5" />
                        </label>
                      );
                    })}
                  </RadioGroup>
                )}
                <Field
                  label={t('Hugging Face repository', 'Modell auf Hugging Face')}
                  help={t('Copy the link to the public model page on Hugging Face. For text generation, choose GGUF. The entire model needs to fit in one file.', 'Kopiere den Link zur öffentlichen Modellseite auf Hugging Face. Wähle für Textmodelle das Dateiformat GGUF. Darin ist das komplette Modell in einer Datei gespeichert.')}
                  disabled={busy}
                  value={repository}
                  placeholder={defaults[task]}
                  required
                  maxLength={200}
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  hint={
                    task === 'generate'
                      ? t(
                          'Enter owner/model or its URL. Choose a public repo with one complete GGUF file up to 4 GiB.',
                          'Gib den Link oder Anbieter/Modell ein. Das Modell muss öffentlich sein und als einzelne GGUF-Datei bis 4 GiB vorliegen.',
                        )
                      : t(
                          'Classification uses the verified multilingual Laya version.',
                          'Zum Einordnen wird die geprüfte mehrsprachige Laya-Version verwendet.',
                        )
                  }
                  onChange={(event) => {
                    const next = event.target.value;
                    setRepository(next);
                    const name = repositoryName(next);
                    if (!current && name === defaults.classify.toLowerCase()) setTask('classify');
                    if (!current && name === defaults.generate.toLowerCase()) setTask('generate');
                    reset();
                  }}
                />
                {data && data.choices.length > 1 && (
                  <SelectField
                    label={t('Model file', 'Modelldatei')}
                    help={t('GGUF is a file format for text models. Smaller files often use less memory. Check the file you plan to use.', 'GGUF ist ein Dateiformat für Textmodelle. Kleinere Dateien brauchen oft weniger Arbeitsspeicher. Prüfe die Datei, die du verwenden möchtest.')}
                    disabled={busy}
                    value={data.model.file}
                    {...(data.suggestedForCapacity
                      ? {
                          hint: t(
                            'A smaller file fits this server. Check your selection before installing.',
                            'Eine kleinere Datei passt auf diesen Server. Prüfe die Auswahl vor der Installation.',
                          ),
                        }
                      : {})}
                    onChange={(e) => check(e.target.value)}
                  >
                    {data.choices.map((file) => (
                      <option key={file.file} value={file.file}>
                        {file.file} · {formatBytes(file.bytes, locale)}
                      </option>
                    ))}
                  </SelectField>
                )}
                {!current && candidates.length > 0 && (
                  <SelectField
                    label={t('App (optional)', 'App (optional)')}
                    value={project}
                    disabled={busy}
                    hint={t(
                      'You decide whether to update the app after the model passes its test.',
                      'Nach dem Modelltest entscheidest du, ob du die App aktualisieren möchtest.',
                    )}
                    onChange={(e) => setProject(e.target.value)}
                  >
                    <option value="">{t('Choose later', 'Später auswählen')}</option>
                    {candidates.map((app) => (
                      <option key={app.id} value={app.id}>
                        {app.name}
                      </option>
                    ))}
                  </SelectField>
                )}
                {projects.isError && (
                  <p className="text-sm text-muted-foreground">
                    {t(
                      'Apps could not be loaded. You can connect one later.',
                      'Apps konnten nicht geladen werden. Du kannst später eine verbinden.',
                    )}
                  </p>
                )}
                {review.isError && (
                  <Alert variant="destructive">
                    <AlertDescription>{modelError(review.error, t)}</AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    variant={data ? 'outline' : 'primary'}
                    disabled={busy || !repository.trim()}
                    loading={review.isPending}
                  >
                    {!review.isPending && <Server data-icon="inline-start" />}
                    {data ? t('Check again', 'Erneut prüfen') : t('Check server', 'Server prüfen')}
                  </Button>
                  {selectedFile &&
                    (review.isError || (data && data.choices.length > 1 && !data.capacity.fits)) && (
                      <Button type="button" disabled={busy} variant="ghost" onClick={() => check()}>
                        {t('Suggest a file', 'Datei vorschlagen')}
                      </Button>
                    )}
                  {repository !== defaults[task] && !current && (
                    <Button
                      type="button"
                      disabled={busy}
                      variant="ghost"
                      onClick={() => {
                        setRepository(defaults[task]);
                        reset();
                      }}
                    >
                      {t('Use example', 'Beispiel einsetzen')}
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          </form>
          {!current && task === 'classify' && (
            <details open={expert}>
              <summary className="cursor-pointer rounded-sm text-sm font-medium text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring">
                {t('Advanced · Laya as a Docker project', 'Erweitert · Laya als Docker-Projekt')}
              </summary>
              <div className="mt-3">
                <LayaStarter />
              </div>
            </details>
          )}
        </div>
        <aside
          ref={result}
          className="min-w-0 scroll-my-20 rounded-xl focus-visible:ring-2 focus-visible:ring-ring"
          tabIndex={-1}
          aria-label={t('Server check', 'Serverprüfung')}
          aria-live="polite"
        >
          <Card>
            <CardHeader>
              <CardTitle>
                <h2>{t('Server check', 'Serverprüfung')}</h2>
              </CardTitle>
              {!data && (
                <CardDescription>
                  {t(
                    'Check the model format, available memory and storage before downloading anything.',
                    'Prüfe vor dem Herunterladen, ob das Format passt und genügend Arbeitsspeicher und Platz auf der Festplatte frei sind.',
                  )}
                </CardDescription>
              )}
            </CardHeader>
            <CardContent className="grid min-w-0 gap-4">
              {review.isPending ? (
                <Skeleton className="h-24" />
              ) : data ? (
                <Capacity data={data} />
              ) : (
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {t(
                    'After installation, Shelter sends a sample request to confirm the model actually runs.',
                    'Nach der Installation prüft Shelter mit einer Beispielanfrage, ob das Modell wirklich läuft.',
                  )}
                </p>
              )}
              {data && (
                <>
                  {current && current.bindings.length > 0 && (
                    <p className="text-sm leading-relaxed [overflow-wrap:anywhere]">
                      {t('Apps that will use this version', 'Diese Apps nutzen dann die neue Version')} ·{' '}
                      {current.bindings.map((b) => b.name).join(', ')}
                    </p>
                  )}
                  {expired && (
                    <Alert>
                      <AlertDescription>
                        {t(
                          'This check has expired. Check the server again.',
                          'Diese Prüfung ist abgelaufen. Prüfe den Server erneut.',
                        )}
                      </AlertDescription>
                    </Alert>
                  )}
                  {submit.isError && (
                    <Alert variant="destructive">
                      <AlertDescription>{modelError(submit.error, t)}</AlertDescription>
                    </Alert>
                  )}
                  {data.capacity.fits && (
                    <Button
                      type="button"
                      loading={submit.isPending}
                      disabled={!ready || submit.isError}
                      onClick={() => {
                        if (!ready || !data.reviewId || data.expiresAt <= Date.now()) {
                          setExpired(true);
                          return;
                        }
                        submit.mutate(
                          current
                            ? {
                                action: {
                                  kind: 'model-update',
                                  modelId: current.id,
                                  reviewId: data.reviewId,
                                },
                                revision: current.revision,
                              }
                            : { action: { kind: 'model-create', reviewId: data.reviewId } },
                        );
                      }}
                    >
                      {current
                        ? t('Test and switch', 'Testen und wechseln')
                        : t('Install and test', 'Installieren und testen')}
                    </Button>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function Capacity({ data }: { data: ModelReview }) {
  const { t, locale } = useI18n();
  const { expert } = useExpertMode();
  const { model, capacity } = data;
  return (
    <>
      <div role="status" className="flex items-start gap-2 text-sm font-medium">
        {!capacity.fits ? (
          <>
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            {modelError(capacity.reason, t)}
          </>
        ) : capacity.serverBusy ? (
          <>
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            {t(
              'The server is busy. You can start a test now or check again later.',
              'Der Server ist stark ausgelastet. Du kannst jetzt testen oder später erneut prüfen.',
            )}
          </>
        ) : (
          <>
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
            {t('Enough capacity for a trial run', 'Genug Kapazität für einen Testlauf')}
          </>
        )}
      </div>
      <dl className="grid gap-4 text-sm">
        {[
          {
            icon: MemoryStick,
            label: t('Memory', 'Arbeitsspeicher'),
            free: capacity.availableMemory,
            required: capacity.requiredMemory,
          },
          {
            icon: HardDrive,
            label: t('Storage', 'Speicherplatz'),
            free: capacity.availableDisk,
            required: capacity.requiredDisk,
          },
        ].map(({ icon: Icon, label, free, required }) => (
          <div key={label} className="grid gap-1">
            <dt className="flex items-center gap-2 font-medium">
              <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
              {label}
            </dt>
            <dd className="pl-6 text-muted-foreground">
              {t('{amount} needed', '{amount} nötig', { amount: formatBytes(required, locale) })}
              {free !== null &&
                ' · ' + t('{amount} free', '{amount} frei', { amount: formatBytes(free, locale) })}
            </dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-2 border-t pt-4 text-sm">
        <a
          target="_blank"
          rel="noopener noreferrer"
          href={'https://huggingface.co/' + model.repository + '/tree/' + model.revision}
          className="inline-flex w-fit max-w-full items-center gap-1 font-medium hover:underline [overflow-wrap:anywhere]"
        >
          {model.repository}
          <ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
        </a>
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {formatBytes(model.bytes, locale)} · {t('Download', 'Download')}{' '}
          <Badge variant="outline">{model.license ? licenseName(model.license) : t('Check license', 'Lizenz prüfen')}</Badge>
        </div>
        <details open={expert} className="min-w-0 text-muted-foreground">
          <summary className="cursor-pointer rounded-sm text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring">
            {t('File and version', 'Datei und Version')}
          </summary>
          <div className="mt-2 grid gap-1 text-xs [overflow-wrap:anywhere]">
            <code>{model.file}</code>
            <code>{model.revision}</code>
            <span>
              {model.runtime} ·{' '}
              {t(
                'Includes a reserve for builds and startup.',
                'Inklusive Reserve für Builds und Modellstart.',
              )}
            </span>
          </div>
        </details>
      </div>
      {capacity.fits && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t(
            'Check the license before installing. The model must answer a test request before it goes live.',
            'Prüfe vor der Installation die Lizenz. Erst eine erfolgreiche Testanfrage schaltet das Modell frei.',
          )}
        </p>
      )}
    </>
  );
}
