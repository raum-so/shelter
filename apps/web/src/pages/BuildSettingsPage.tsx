import { WithHelp } from '@/components/Help';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '@/api/client';
import { SettingsHeader } from '@/components/settings/SettingsHeader';
import { Button, ErrorState, Field, Skeleton } from '@/components/ui';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Field as FormField, FieldLabel, FieldDescription } from '@/components/ui/field';
import { formatMemoryLimit } from '@/utils/resource-limits';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n';

const queryKey = ['build-resources'];

export function BuildSettingsPage() {
  const { t, locale } = useI18n();
  const client = useQueryClient();
  const [draft, setDraft] = useState<string>();
  const [password, setPassword] = useState('');
  const query = useQuery({ queryKey, queryFn: api.buildResources, refetchInterval: 3_000 });
  const save = useMutation({ mutationFn: api.saveBuildResources, onSuccess: (state) => {
    client.setQueryData(queryKey, state);
    setDraft(undefined);
    setPassword('');
  } });
  const state = query.data;
  const choice = draft ?? state?.memoryLimit ?? 'default';
  const dirty = choice !== (state?.memoryLimit ?? 'default');
  const blocked = query.isError || !state?.workerOnline || state.busy || save.isPending;

  function errorCopy(error: unknown): string {
    const code = error instanceof ApiError && error.details && typeof error.details === 'object' && 'code' in error.details
      ? String(error.details.code) : '';
    switch (code) {
      case 'CURRENT_PASSWORD_INVALID': return t('Your current password is incorrect.', 'Dein aktuelles Passwort ist nicht korrekt.');
      case 'BUILD_MEMORY_EXCEEDS_BUDGET': return t('This choice exceeds the server’s build memory budget. Reload and choose an available limit.', 'Diese Auswahl überschreitet das Build-Limit des Servers. Lade neu und wähle ein verfügbares Limit.');
      case 'BUILD_PROJECTS_BUSY': return t('Wait for deployments and project deletions to finish.', 'Warte, bis Deployments und Projektlöschungen abgeschlossen sind.');
      case 'BUILD_WORKER_OFFLINE': return t('The build service must be online to change build memory.', 'Der Build-Dienst muss online sein, um den Speicher beim Veröffentlichen zu ändern.');
      case 'UPDATE_BUSY': return t('A Shelter update is in progress. Try again after it finishes.', 'Ein Shelter-Update läuft. Versuche es danach erneut.');
      default: return t('The request failed. Check the connection and try again.', 'Die Anfrage ist fehlgeschlagen. Prüfe die Verbindung und versuche es erneut.');
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!blocked && dirty && password) save.mutate({ memoryLimit: choice === 'default' ? null : choice, currentPassword: password });
  }

  return <div className="grid gap-6">
    <SettingsHeader section="builds" />
    {query.isPending && <Skeleton className="h-64" />}
    {query.isError && <ErrorState title={t('Build settings could not be loaded', 'Build-Einstellungen konnten nicht geladen werden')}
      message={errorCopy(query.error)} action={<Button variant="outline" onClick={() => void query.refetch()}>{t('Try again', 'Erneut versuchen')}</Button>} />}
    {state && <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>{t('Build memory', 'Speicher beim Veröffentlichen')}</CardTitle>
        <CardDescription>{t('Shared by all project builds. Running apps have their own memory limits in project settings.', 'Gilt für alle Projekte. Wie viel Speicher eine laufende App nutzen darf, stellst du im jeweiligen Projekt ein.')}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <dl className="grid gap-4 sm:grid-cols-2">
          <div><dt className="text-sm text-muted-foreground">{t('Configured limit', 'Gewähltes Limit')}</dt><dd className="mt-1 font-medium">{formatMemoryLimit(state.effectiveMemory, locale)}</dd></div>
          <div><dt className="text-sm text-muted-foreground">{t('Build service', 'Build-Dienst')}</dt><dd className="mt-1"><Badge variant="outline">
            {!state.workerOnline ? t('Offline', 'Offline') : state.pending ? t('Applying …', 'Wird angewendet …') : t('Applied', 'Angewendet')}
          </Badge>{state.appliedMemory && <span className="ml-2 text-sm text-muted-foreground">{formatMemoryLimit(state.appliedMemory, locale)}</span>}</dd></div>
        </dl>
        <form className="grid gap-4" onSubmit={submit}>
          <FormField className="rounded-xl border p-4">
            <div className="flex items-center justify-between gap-4">
              <WithHelp topic={t('Server default', 'Servervorgabe')} text={t('Keep this on to use the server’s suggested limit. Turn it off to choose a different limit for publishing.', 'Lass den Schalter an, um die Vorgabe des Servers zu nutzen. Schalte ihn aus, wenn du selbst ein Limit wählen möchtest.')}>
                <FieldLabel htmlFor="build-memory-default">{t('Use server default', 'Vorgabe des Servers verwenden')}</FieldLabel>
              </WithHelp>
              <Switch id="build-memory-default" checked={choice === 'default'} disabled={blocked || state.availableOptions.length === 0}
                onCheckedChange={(checked) => { setDraft(checked ? 'default' : state.availableOptions.at(-1)); save.reset(); }} />
            </div>
            <FieldDescription>{t('Server budget: {limit}. Changes apply before the next build.', 'Server-Limit: {limit}. Die Änderung gilt ab der nächsten Veröffentlichung.', { limit: formatMemoryLimit(state.maximumMemory, locale) })}</FieldDescription>
          </FormField>
          {choice !== 'default' && state.availableOptions.length > 0 && <FormField className="rounded-xl border p-4">
            <div className="flex items-center justify-between gap-4">
              <FieldLabel id="build-memory-label">{t('Memory limit', 'Arbeitsspeicher-Limit')}</FieldLabel>
              <output className="font-mono text-lg font-semibold">{formatMemoryLimit(choice, locale)}</output>
            </div>
            <Slider min={0} max={Math.max(1, state.availableOptions.length - 1)} step={1}
              value={[Math.max(0, state.availableOptions.indexOf(choice))]} disabled={blocked || state.availableOptions.length === 1}
              aria-labelledby="build-memory-label" aria-valuetext={formatMemoryLimit(choice, locale)}
              onValueChange={([index]) => { const value = state.availableOptions[index ?? 0]; if (value) { setDraft(value); save.reset(); } }} />
            <div className="flex justify-between text-xs text-muted-foreground" aria-hidden="true">
              <span>{formatMemoryLimit(state.availableOptions[0]!, locale)}</span>
              <span>{formatMemoryLimit(state.availableOptions.at(-1)!, locale)}</span>
            </div>
          </FormField>}
          {state.availableOptions.length === 0 && <p className="text-sm text-muted-foreground">{t('The server budget is below 1 GB. Only the server default is available.', 'Das Server-Limit liegt unter 1 GB. Du kannst nur die Vorgabe des Servers verwenden.')}</p>}
          <Field label={t('Current administrator password', 'Aktuelles Admin-Passwort')} name="currentPassword" type="password" autoComplete="current-password"
            value={password} disabled={blocked} onChange={(event) => setPassword(event.target.value)} />
          {state.busy && <p role="status" className="text-sm text-muted-foreground">{t('Wait for deployments and project deletions to finish before changing this limit.', 'Warte, bis alle Projekte fertig veröffentlicht oder gelöscht sind. Dann kannst du das Limit ändern.')}</p>}
          {!state.workerOnline && <p role="status" className="text-sm text-muted-foreground">{t('The build service must be online to apply changes.', 'Der Build-Dienst muss online sein, um Änderungen anzuwenden.')}</p>}
          {save.isError && <p role="alert" className="text-sm text-destructive">{errorCopy(save.error)}</p>}
          {save.isSuccess && <p role="status" className="text-sm">{state.pending
            ? t('Saved. Waiting for the build service to apply the limit.', 'Gespeichert. Der Build-Dienst wendet das Limit an.')
            : t('Saved and applied.', 'Gespeichert und angewendet.')}</p>}
          {dirty && <p role="status" className="text-sm text-muted-foreground">{t('Unsaved changes', 'Ungespeicherte Änderungen')}</p>}
          <Button type="submit" className="justify-self-start" loading={save.isPending} disabled={blocked || !dirty || !password}>
            {t('Save memory limit', 'Speicherlimit speichern')}
          </Button>
        </form>
      </CardContent>
    </Card>}
  </div>;
}
