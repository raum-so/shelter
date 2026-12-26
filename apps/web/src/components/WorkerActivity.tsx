import { useExpertMode } from '@/components/ExpertMode';
import { phaseLabel } from './services/ModelList';
import { databasePhase } from './services/SupabaseActivity';
import { Clock, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useI18n, type Translate } from '@/i18n';
import type { DeploymentProgress, WorkerActivity as Summary } from '@/types';
import { formatDuration, formatRelative } from '@/utils/format';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui';
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';

function waitReason(reason: DeploymentProgress['reason'], t: Translate) {
  if (reason === 'memory') return t('Waiting for free memory', 'Wartet auf freien Arbeitsspeicher');
  if (reason === 'disk') return t('Waiting for storage space', 'Wartet auf freien Speicherplatz');
  if (reason === 'docker') return t('Waiting for Docker', 'Wartet auf Docker');
  return t('Waiting for current measurements', 'Wartet auf aktuelle Messwerte');
}
function progressLabel(state: DeploymentProgress['state'], t: Translate) {
  switch (state) {
    case 'stalled':
      return t('No recent progress', 'Kein aktueller Fortschritt');
    case 'offline':
      return t('Build service unavailable', 'Build-Dienst nicht erreichbar');
    case 'waiting':
      return t('In the queue', 'In der Warteschlange');
    case 'capacity':
      return t('Waiting for capacity', 'Wartet auf Kapazität');
    case 'finished':
      return t('Finished', 'Abgeschlossen');
    default:
      return t('In progress', 'In Arbeit');
  }
}
export function QueueNotice({ progress, refresh }: { progress: DeploymentProgress; refresh: () => void }) {
  const { t, locale } = useI18n();
  if (progress.state === 'finished' || progress.state === 'working') return null;
  const waiting = progress.state === 'waiting';
  return (
    <Alert role="status">
      {waiting ? <Clock /> : <TriangleAlert />}
      <AlertTitle>
        {progress.state === 'capacity' ? waitReason(progress.reason, t) : progressLabel(progress.state, t)}
      </AlertTitle>
      <AlertDescription>
        {waiting
          ? t(
              'In the queue for {duration}. Shelter will start automatically.',
              'Seit {duration} in der Warteschlange. Shelter startet automatisch.',
              { duration: formatDuration(Math.floor(progress.waitMs / 1000)) },
            )
          : progress.state === 'capacity'
            ? t(
                'Shelter checks again automatically. The live app stays in place.',
                'Shelter prüft die Kapazität automatisch erneut. Die Live-Version bleibt unverändert.',
              )
            : t(
                'Last progress {time}. Check the build service before submitting a second deployment.',
                'Letzter Fortschritt {time}. Prüfe den Build-Dienst, bevor du ein weiteres Deployment startest.',
                { time: formatRelative(progress.lastProgressAt, locale) },
              )}
        {!waiting && (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <Link to="/server">{t('Check server', 'Server prüfen')}</Link>
            </Button>
            <Button size="sm" variant="ghost" onClick={refresh}>
              {t('Refresh', 'Aktualisieren')}
            </Button>
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}

type Work = Summary['operations'][number];
function taskLabel(job: Work, t: Translate) {
  if (job.state === 'offline') return job.attempt ? t('Interrupted', 'Unterbrochen') : t('In the queue', 'In der Warteschlange');
  if (job.state === 'capacity') return waitReason(job.reason, t);
  if (job.kind === 'model' && ['waiting', 'working'].includes(job.state)) return phaseLabel(job.phase, t);
  if (job.state !== 'working') return progressLabel(job.state, t);
  if (job.kind === 'backup' || job.kind === 'database') return databasePhase(job.phase, t);
  if (job.kind === 'deletion') return t('Removing project', 'Projekt wird entfernt');
  const stages: Record<string, string> = {
    preparing: t('Preparing app', 'App wird vorbereitet'),
    building: t('Building app', 'App wird gebaut'),
    checking: t('Checking availability', 'Erreichbarkeit wird geprüft'),
    switching: t('Activating version', 'Version wird aktiviert'),
  };
  return stages[job.phase] ?? progressLabel(job.state, t);
}
function TaskName({ job, label }: { job: Work; label: string }) {
  const resource = job.resource;
  if (!resource) return <span className="font-medium">{label}</span>;
  const id = encodeURIComponent(resource.id);
  const target =
    job.kind === 'deployment'
      ? `/projects/${id}/deployments/${encodeURIComponent(job.id)}`
      : job.kind === 'model'
        ? `/services/models/${id}`
        : job.kind === 'database' || job.kind === 'backup'
          ? `/services/${id}`
          : null;
  return (
    <div className="grid min-w-0 justify-items-start gap-0.5">
      {target ? (
        <Link
          to={target}
          className="max-w-full truncate rounded-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          title={resource.name}
        >
          {resource.name}
        </Link>
      ) : (
        <span title={resource.name} className="max-w-full truncate font-medium">
          {resource.name}
        </span>
      )}
      <span className="text-xs text-muted-foreground">{label}</span>
    </div>
  );
}

export function WorkerActivity({ summary }: { summary: Summary }) {
  const { expert } = useExpertMode();
  const { t, locale } = useI18n();
  const labels: Record<string, string> = {
    deployment: t('Deployment', 'Deployment'),
    model: t('AI model', 'KI-Modell'),
    database: t('Database', 'Datenbank'),
    deletion: t('Project deletion', 'Projektlöschung'),
    backup: t('Backup', 'Backup'),
  };
  const rows = [
    [t('Longest wait', 'Längste Wartezeit'), formatDuration(Math.floor(summary.maximumWaitMs / 1000))],
    [t('Failed health checks', 'Fehlgeschlagene Startprüfungen'), summary.failedChecks],
    [t('Observed app restarts', 'Erfasste App-Neustarts'), summary.restarts],
    [t('Low disk space events', 'Engpässe beim Speicherplatz'), summary.diskPressure],
  ];
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="gap-y-1 border-b py-5 sm:px-6">
        <CardTitle>
          <h2>{t('Server tasks', 'Serveraufgaben')}</h2>
        </CardTitle>
        <CardDescription>
          {summary.connected
            ? t('{active} in progress · {waiting} waiting', '{active} in Arbeit · {waiting} wartend', {
                active: summary.working,
                waiting: summary.waiting,
              })
            : t('The build service is unavailable.', 'Der Build-Dienst ist nicht erreichbar.')}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 p-5 sm:p-6">
        {summary.operations.length > 0 && (
          <ul className="divide-y">
            {summary.operations.map((job) => (
              <li
                className="grid items-center gap-2 py-3 text-sm first:pt-0 last:pb-0 sm:grid-cols-3"
                key={job.id}
              >
                <TaskName job={job} label={labels[job.kind] ?? t('Operation', 'Vorgang')} />
                <span className="[overflow-wrap:anywhere]">{taskLabel(job, t)}</span>
                <span className="text-muted-foreground sm:text-right">
                  {job.state === 'waiting' || job.state === 'capacity' || (job.state === 'offline' && !job.attempt)
                    ? t('Queued {time}', 'Eingereiht {time}', { time: formatRelative(job.queuedAt, locale) })
                    : t('Progress {time}', 'Fortschritt {time}', {
                        time: formatRelative(job.lastProgressAt, locale),
                      })}
                </span>
              </li>
            ))}
          </ul>
        )}
        <details open={expert}>
          <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
            {t('Last 24 hours and backup status', 'Letzte 24 Stunden und Backup-Status')}
          </summary>
          <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-4">
            {rows.map(([name, value]) => (
              <div key={name}>
                <dt className="text-xs text-muted-foreground">{name}</dt>
                <dd className="mt-1 font-medium tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t pt-4 text-sm text-muted-foreground">
            {summary.oldestBackup && (
              <span>
                {t('Longest time since backup', 'Längste Zeit seit einem Backup')} ·{' '}
                {formatRelative(summary.oldestBackup, locale)}
              </span>
            )}
            <span>
              {t('Databases without a backup', 'Datenbanken ohne Backup')} · {summary.missingBackups}
            </span>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
