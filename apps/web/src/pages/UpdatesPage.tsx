import { useExpertMode } from '@/components/ExpertMode';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Check, Download, ExternalLink, RefreshCw, ShieldCheck, AlertTriangle } from 'lucide-react';
import { api, ApiError } from '@/api/client';
import { SettingsHeader } from '@/components/settings/SettingsHeader';
import { ErrorState, Skeleton } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/i18n';
import type { ControlPlaneUpdateState } from '@/types';
import { formatDate } from '@/utils/format';

const pendingKey = 'shelter.pending-update';
function rememberedUpdate(): string | null {
  try { return sessionStorage.getItem(pendingKey); } catch { return null; }
}

export function UpdatesPage() {
  const { t, locale } = useI18n();
  const { expert } = useExpertMode();
  const client = useQueryClient();
  const [target, setTarget] = useState<{ tag: string; version: string; fromVersion: string } | null>(null);
  const [password, setPassword] = useState('');
  const [backup, setBackup] = useState(false);
  const [pendingId, setPendingId] = useState(rememberedUpdate);
  const query = useQuery({ queryKey: ['control-plane-updates'], queryFn: api.controlPlaneUpdates, refetchInterval: 4_000, retry: false });
  const check = useMutation({ mutationFn: api.checkControlPlaneUpdates, onSuccess: (state) => client.setQueryData(['control-plane-updates'], state) });
  const start = useMutation({ gcTime: 0, mutationFn: api.startControlPlaneUpdate, onSuccess: (state) => {
    client.setQueryData(['control-plane-updates'], state);
    closeConfirmation();
    if (state.job) {
      setPendingId(state.job.id);
      try { sessionStorage.setItem(pendingKey, state.job.id); } catch { /* Polling still works without browser storage. */ }
    }
  } });
  const state = query.data;
  const busy = state?.job && !['succeeded', 'failed'].includes(state.job.phase);

  useEffect(() => {
    if (!pendingId || state?.job?.id !== pendingId || !['succeeded', 'failed'].includes(state.job.phase)) return;
    if (state.job.phase === 'succeeded' && `v${state.currentVersion}` !== state.job.tag) return;
    try { sessionStorage.removeItem(pendingKey); } catch { /* Storage is optional. */ }
    setPendingId(null);
    if (state.job.phase === 'succeeded') window.location.reload();
  }, [pendingId, state]);

  function errorCopy(error: unknown): string {
    const code = error instanceof ApiError && error.details && typeof error.details === 'object' && 'code' in error.details ? String(error.details.code) : '';
    switch (code) {
      case 'CURRENT_PASSWORD_INVALID': return t('Your current password is incorrect.', 'Dein aktuelles Passwort ist nicht korrekt.');
      case 'UPDATER_UNAVAILABLE': return t('The VPS updater is unavailable. Enable it on the server or use the SSH update command.', 'Der VPS-Updater ist nicht verfügbar. Aktiviere ihn auf dem Server oder nutze den SSH-Update-Befehl.');
      case 'UPDATE_PROJECTS_BUSY': return t('Wait for deployments and project deletions to finish, then try again.', 'Warte, bis Deployments und Projektlöschungen abgeschlossen sind, und versuche es erneut.');
      case 'UPDATE_WORKER_OFFLINE': return t('The build service must be online before an update can start.', 'Der Build-Dienst muss online sein, bevor ein Update starten kann.');
      case 'UPDATE_RELEASE_CHANGED': return t('The release information changed. Check for updates again.', 'Die Release-Informationen haben sich geändert. Prüfe erneut auf Updates.');
      case 'UPDATE_STATE_INVALID': return t('The update status is unavailable. Check the updater on the VPS.', 'Der Update-Status ist nicht verfügbar. Prüfe den Updater auf dem VPS.');
      case 'UPDATE_BUSY': return t('An update is already in progress.', 'Ein Update läuft bereits.');
      default: return t('The request failed. Check the connection and try again.', 'Die Anfrage ist fehlgeschlagen. Prüfe die Verbindung und versuche es erneut.');
    }
  }

  // Polling can change both versions while the confirmation is open.
  const available = Boolean(state?.updateAvailable && state.release && state.updaterReady
    && state.workerOnline && !busy && !query.isError && !check.isPending);
  const stale = target && (!available || target.tag !== state?.release?.tag || target.fromVersion !== state?.currentVersion);

  function closeConfirmation() {
    setTarget(null);
    setPassword('');
    setBackup(false);
    start.reset();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!target || stale || !backup || !password || start.isPending) return;
    start.mutate({ tag: target.tag, fromVersion: target.fromVersion, currentPassword: password, backupConfirmed: true });
  }

  return <div className="flex min-w-0 flex-col gap-6">
    <SettingsHeader section="updates" />
    {query.isPending && <Skeleton className="h-64" />}
    {query.isError && !state && <ErrorState title={t('Updates could not be loaded', 'Updates konnten nicht geladen werden')} message={errorCopy(query.error)} action={<Button variant="outline" onClick={() => void query.refetch()}>{t('Try again', 'Erneut versuchen')}</Button>} />}
    {state && <>
      {query.isError && <Alert role="status"><RefreshCw /><AlertTitle>{busy ? t('Reconnecting to Shelter', 'Verbindung zu Shelter wird wiederhergestellt') : t('Connection interrupted', 'Verbindung unterbrochen')}</AlertTitle><AlertDescription>{busy ? t('The panel briefly disconnects during an update. This page reconnects automatically.', 'Während eines Updates wird die Verbindung kurz unterbrochen. Diese Seite verbindet sich automatisch wieder.') : errorCopy(query.error)}</AlertDescription></Alert>}
      {state.job && <UpdateProgress state={state} />}
      <div className="grid min-w-0 max-w-6xl items-start gap-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(18rem,1fr)]">
      <div className="flex min-w-0 flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t('Shelter version', 'Shelter-Version')}</CardTitle>
          <CardDescription>
            {state.checkedAt
              ? t('Last checked {date}', 'Zuletzt geprüft am {date}', { date: formatDate(state.checkedAt, locale) })
              : t('Check for a newer stable release.', 'Prüfe, ob ein neueres stabiles Release verfügbar ist.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <dl className="grid grid-cols-2 divide-x rounded-lg border bg-muted/20 py-4">
            <div className="min-w-0 px-3 sm:px-5">
              <dt className="text-xs text-muted-foreground">{t('Installed', 'Installiert')}</dt>
              <dd className="mt-1 text-xl font-semibold tracking-tight wrap-anywhere tabular-nums sm:text-2xl">{state.currentVersion}</dd>
            </div>
            <div className="min-w-0 px-3 sm:px-5">
              <dt className="text-xs text-muted-foreground">{t('Latest version', 'Neueste Version')}</dt>
              <dd className="mt-1 text-xl font-semibold tracking-tight wrap-anywhere tabular-nums sm:text-2xl">
                {state.release?.version ?? <span className="text-sm font-medium">{t('Not checked yet', 'Noch nicht geprüft')}</span>}
              </dd>
            </div>
          </dl>
          {state.release && !state.updateAvailable && <Badge variant="secondary"><Check data-icon="inline-start" />{t('No newer stable release', 'Kein neueres stabiles Release')}</Badge>}
          {state.updateAvailable && !state.workerOnline && !busy && (
            <Alert role="status">
              <AlertTriangle />
              <AlertTitle>{t('Build service offline', 'Build-Dienst offline')}</AlertTitle>
              <AlertDescription>{t('The build service must be online before an update can start.', 'Der Build-Dienst muss online sein, bevor ein Update starten kann.')}</AlertDescription>
            </Alert>
          )}
          {check.isError && <Alert variant="destructive" role="alert"><AlertTriangle /><AlertTitle>{t('Update check failed', 'Update-Prüfung fehlgeschlagen')}</AlertTitle><AlertDescription>{errorCopy(check.error)}</AlertDescription></Alert>}
        </CardContent>
        <CardFooter className="justify-start">
          <Button className="w-full sm:w-auto" variant="outline" onClick={() => check.mutate()} disabled={check.isPending || Boolean(busy)}>
            {check.isPending ? <Spinner data-icon="inline-start" /> : <RefreshCw data-icon="inline-start" />}
            {t('Check for updates', 'Auf Updates prüfen')}
          </Button>
          {state.updateAvailable && state.release && (
            <Button className="h-auto min-h-9 w-full whitespace-normal sm:w-auto" disabled={!available} onClick={() => {
              if (!state.release || !available) return;
              setTarget({ tag: state.release.tag, version: state.release.version, fromVersion: state.currentVersion });
            }}>
              <Download data-icon="inline-start" />
              {t('Update to {version}', 'Auf {version} aktualisieren', { version: state.release.version })}
            </Button>
          )}
        </CardFooter>
      </Card>
      {!state.updaterReady && !busy && <Card>
        <CardHeader><CardTitle>{t('Enable updates from this panel', 'Updates aus dem Panel aktivieren')}</CardTitle><CardDescription>{t('A server administrator needs to turn on panel updates once. Until then, you can update directly on the server.', 'Wer den Server verwaltet, muss Updates über dieses Panel einmalig freischalten. Bis dahin sind Updates direkt auf dem Server möglich.')}</CardDescription></CardHeader>
        <CardContent className="flex flex-col gap-4">
          {!state.releaseInstallation && <p className="text-sm text-muted-foreground">{t('Install a verified Shelter release before enabling panel updates.', 'Installiere zuerst eine geprüfte Version von Shelter, bevor du Updates im Panel aktivierst.')}</p>}
          <details open={expert} className="rounded-xl border">
            <summary className="cursor-pointer rounded-xl bg-muted/40 px-4 py-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
              {t('Commands for administrators', 'Befehle für Administratoren')}
            </summary>
            <div className="flex min-w-0 flex-col gap-3 p-4">
              {state.releaseInstallation && <p className="text-sm text-muted-foreground">{t('The updater needs GitHub CLI authentication as root and an active systemd timer.', 'Der Updater benötigt eine GitHub-CLI-Anmeldung als root und einen aktiven systemd-Timer.')}</p>}
              <p className="text-sm">{t('On the server after installing a verified release', 'Auf dem Server nach der Installation einer verifizierten Version')}</p>
              <pre className="rounded-lg bg-terminal p-3 font-mono text-xs leading-6 whitespace-pre-wrap wrap-anywhere text-terminal-foreground">
                <code>cd /opt/shelter{'\n'}./ops/enable-panel-updates.sh</code>
              </pre>
              {state.release && <>
                <p className="text-sm">{t('Deploy from your local Shelter checkout', 'Aus deinem lokalen Shelter-Checkout veröffentlichen')}</p>
                <pre className="rounded-lg bg-terminal p-3 font-mono text-xs leading-6 whitespace-pre-wrap wrap-anywhere text-terminal-foreground">
                  <code>./ops/deploy-release.sh --tag {state.release.tag}</code>
                </pre>
              </>}
            </div>
          </details>
        </CardContent>
      </Card>}
      </div>
      {state.release && <Card>
        <CardHeader>
          <CardTitle>{t('Release notes', 'Release-Informationen')}</CardTitle>
          <CardDescription>{state.release.tag} · {formatDate(state.release.publishedAt, locale)}</CardDescription>
        </CardHeader>
        <CardContent>
          <p tabIndex={0} className="max-h-96 overflow-y-auto rounded-sm text-sm leading-6 whitespace-pre-wrap wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring">{state.release.notes || t('No release notes provided.', 'Keine Release-Informationen vorhanden.')}</p>
        </CardContent>
        <CardFooter className="justify-start">
          <Button asChild variant="outline" className="h-auto min-h-9 whitespace-normal">
            <a href={`https://github.com/raum-so/shelter/releases/tag/${encodeURIComponent(state.release.tag)}`} target="_blank" rel="noopener noreferrer">
              <ExternalLink data-icon="inline-start" />{t('Open release on GitHub', 'Release auf GitHub öffnen')}
            </a>
          </Button>
        </CardFooter>
      </Card>}
      </div>
      <Dialog open={Boolean(target)} onOpenChange={(value) => { if (!value && !start.isPending) closeConfirmation(); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t('Update Shelter to {version}', 'Shelter auf {version} aktualisieren', { version: target?.version ?? '' })}</DialogTitle><DialogDescription>{t('The installer saves a database snapshot and checks the new version. The panel briefly disconnects. Your project containers keep running during the snapshot.', 'Der Installer sichert die Datenbank und prüft die neue Version. Das Panel wird kurz getrennt. Deine Projektcontainer laufen während der Sicherung weiter.')}</DialogDescription></DialogHeader>
          <form onSubmit={submit} className="flex flex-col gap-6">
            {stale && !start.isPending && (
              <Alert role="alert">
                <AlertTriangle />
                <AlertTitle>{t('Update no longer available', 'Update nicht mehr verfügbar')}</AlertTitle>
                <AlertDescription>{t('Close this dialog and check the current release and server status again.', 'Schließe diesen Dialog und prüfe Release und Serverstatus erneut.')}</AlertDescription>
              </Alert>
            )}
            <FieldGroup>
              <Field orientation="horizontal"><Checkbox id="update-backup" checked={backup} onCheckedChange={(value) => setBackup(value === true)} disabled={start.isPending || Boolean(stale)} /><FieldLabel htmlFor="update-backup">{t('I have a current, complete backup.', 'Ich habe ein aktuelles, vollständiges Backup.')}</FieldLabel></Field>
              <Field><FieldLabel htmlFor="update-password">{t('Current password', 'Aktuelles Passwort')}</FieldLabel><Input id="update-password" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} disabled={start.isPending || Boolean(stale)} /></Field>
            </FieldGroup>
            {start.isError && <Alert variant="destructive" role="alert"><AlertTriangle /><AlertTitle>{t('Update could not start', 'Update konnte nicht starten')}</AlertTitle><AlertDescription>{errorCopy(start.error)}</AlertDescription></Alert>}
            <DialogFooter><Button type="button" variant="outline" onClick={closeConfirmation} disabled={start.isPending}>{t('Cancel', 'Abbrechen')}</Button><Button type="submit" disabled={!backup || !password || start.isPending || Boolean(stale)}>{start.isPending ? <Spinner data-icon="inline-start" /> : <ShieldCheck data-icon="inline-start" />}{t('Start update', 'Update starten')}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>}
  </div>;
}

function UpdateProgress({ state }: { state: ControlPlaneUpdateState }) {
  const { t } = useI18n();
  const job = state.job!;
  const phases = {
    queued: t('Update queued', 'Update vorgemerkt'),
    verifying: t('Downloading and verifying release', 'Release wird geladen und geprüft'),
    installing: t('Installing and checking Shelter', 'Shelter wird installiert und geprüft'),
    succeeded: t('Update completed', 'Update abgeschlossen'),
    failed: t('Update failed', 'Update fehlgeschlagen'),
  };
  return <Alert variant={job.phase === 'failed' ? 'destructive' : 'default'} role="status" aria-live="polite">
    {job.phase === 'succeeded' ? <Check /> : job.phase === 'failed' ? <AlertTriangle /> : <Spinner />}
    <AlertTitle>{phases[job.phase]} · {job.tag}</AlertTitle>
    <AlertDescription>{job.phase === 'failed'
      ? t('Check the updater and run doctor over SSH before retrying. Use rollback only when doctor reports a ready rollback package.', 'Prüfe den Updater und führe doctor über SSH aus, bevor du es erneut versuchst. Nutze rollback nur, wenn doctor ein bereites Rollback-Paket meldet.')
      : job.phase === 'succeeded'
        ? t('The release was installed and the server health checks passed.', 'Das Release wurde installiert und die Server-Prüfungen waren erfolgreich.')
        : t('You can leave this page and return to check progress. Shelter reconnects after the update.', 'Du kannst diese Seite verlassen und später den Fortschritt prüfen. Shelter verbindet sich nach dem Update wieder.')}</AlertDescription>
  </Alert>;
}
