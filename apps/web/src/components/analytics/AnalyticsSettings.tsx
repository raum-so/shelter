import { Globe2, Pencil, Plus, Target, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { AnalyticsConfig, AnalyticsGoal } from '@/api/analytics';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from '@/components/ui/field';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n';
import { GoalEditor } from './GoalEditor';

interface AnalyticsSettingsProps {
  mode: 'setup' | 'manage' | 'goal';
  readOnly?: boolean;
  hostname: string;
  config: AnalyticsConfig;
  onClose: () => void;
  onSave: (config: AnalyticsConfig) => Promise<void>;
  onReset: () => Promise<void>;
}

function ResetStatistics({ hostname, onReset, disabled }: Pick<AnalyticsSettingsProps, 'hostname' | 'onReset'> & { disabled: boolean }) {
  const { t } = useI18n();
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState('');
  async function reset() {
    setError('');
    setResetting(true);
    try {
      await onReset();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Could not clear statistics.', 'Statistik konnte nicht gelöscht werden.'));
      setResetting(false);
    }
  }

  return (
    <AlertDialog onOpenChange={() => setError('')}>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="destructive" className="sm:mr-auto" disabled={disabled}>
          <Trash2 aria-hidden="true" data-icon="inline-start" />{t('Clear data', 'Daten löschen')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent onEscapeKeyDown={event => { if (resetting) event.preventDefault(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('Clear analytics data?', 'Statistik löschen?')}</AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {t('This permanently clears all page and goal counts for {hostname}. Your rules and settings stay in place.',
              'Alle Seitenabrufe und Zieltreffer für {hostname} werden dauerhaft gelöscht. Deine Regeln und Einstellungen bleiben erhalten.', { hostname })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <FieldError>{error}</FieldError>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={resetting}>{t('Cancel', 'Abbrechen')}</AlertDialogCancel>
          <Button type="button" variant="destructive" disabled={resetting} onClick={reset}>
            {resetting && <Spinner data-icon="inline-start" />}
            {t('Clear statistics', 'Statistik löschen')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function AnalyticsSettings({ readOnly = false, ...props }: AnalyticsSettingsProps) {
  const { t } = useI18n();
  if (!readOnly) return <EditableSettings {...props} />;
  const { hostname, config, onClose, onReset } = props;
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('Analytics paused', 'Webanalyse pausiert')}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {t('Analytics is paused on {hostname}. You can review your rules or clear past statistics.',
              'Die Webanalyse für {hostname} pausiert. Du kannst deine Regeln ansehen oder bisherige Statistiken löschen.', { hostname })}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid gap-3 text-sm [overflow-wrap:anywhere]">
          <div>
            <dt className="font-medium">{t('Page discovery', 'Seitenerkennung')}</dt>
            <dd className="mt-1 text-muted-foreground">{config.discovery ? t('Automatic', 'Automatisch') : t('Off', 'Aus')}</dd>
            {config.pages.length > 0 && <dd className="mt-1 font-mono text-xs text-muted-foreground">{config.pages.join(' · ')}</dd>}
          </div>
          <div>
            <dt className="font-medium">{t('Goals', 'Ziele')}</dt>
            <dd className="mt-1 grid gap-2">
              {config.goals.length ? config.goals.map(goal => (
                <div key={goal.name}>
                  {goal.name}
                  <div className="font-mono text-xs text-muted-foreground">{goal.method} {goal.path} → {goal.status}</div>
                </div>
              )) : '–'}
            </dd>
          </div>
        </dl>
        <DialogFooter>
          <ResetStatistics disabled={false} hostname={hostname} onReset={onReset} />
          <Button type="button" variant="outline" autoFocus onClick={onClose}>{t('Close', 'Schließen')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditableSettings({ mode, hostname, config, onClose, onSave, onReset }: AnalyticsSettingsProps) {
  const { t } = useI18n();
  const setup = mode === 'setup';
  const [enabled, setEnabled] = useState(setup || config.enabled);
  const [discovery, setDiscovery] = useState(setup || Boolean(config.discovery));
  const [goals, setGoals] = useState(config.goals);
  const [goalIndex, setGoalIndex] = useState<number | null>(mode === 'goal' ? goals.length : null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const dirty = enabled !== config.enabled || discovery !== Boolean(config.discovery)
    || JSON.stringify(goals) !== JSON.stringify(config.goals);
  const removesGoalData = config.goals.some(previous => !goals.some(goal =>
    goal.method === previous.method && goal.path === previous.path && goal.status === previous.status,
  ));
  const cannotSave = pending || !dirty;

  function dismiss() {
    if (pending) return;
    if (goalIndex !== null && mode !== 'goal') setGoalIndex(null);
    else onClose();
  }

  async function save(nextGoals: AnalyticsGoal[]) {
    if (pending) return;
    setError('');
    setPending(true);
    try {
      await onSave({ ...config, enabled, goals: nextGoals, discovery });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('Could not save settings.', 'Einstellungen konnten nicht gespeichert werden.'));
      setPending(false);
    }
  }

  function applyGoal(goal: AnalyticsGoal) {
    if (goalIndex === null) return;
    const next = [...goals];
    next[goalIndex] = goal;
    if (mode === 'goal') {
      void save(next);
      return;
    }
    setGoals(next);
    setGoalIndex(null);
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
      <DialogContent showCloseButton={!pending} className="grid-cols-[minmax(0,1fr)]">
        {goalIndex !== null ? (
          <GoalEditor hostname={hostname} goals={goals} index={goalIndex} direct={mode === 'goal'}
            pending={pending} error={error} onApply={applyGoal} onCancel={dismiss} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{setup ? t('Set up web analytics', 'Webanalyse einrichten') : t('Analytics settings', 'Webanalyse verwalten')}</DialogTitle>
              <DialogDescription className="flex items-center gap-1.5">
                <Globe2 className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="font-mono text-xs [overflow-wrap:anywhere]">{hostname}</span>
              </DialogDescription>
            </DialogHeader>
            <FieldGroup>
              {setup ? (
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {t('Count page requests and goal hits on this server. You can start without adding a script or deploying again.',
                    'Zähle Seitenabrufe und Zieltreffer auf diesem Server. Du kannst ohne Skript und ohne neues Deployment starten.')}
                </p>
              ) : (
                <Field orientation="horizontal" data-disabled={pending || undefined}>
                  <FieldContent>
                    <FieldLabel htmlFor="analytics-enabled">{t('Collect statistics', 'Statistik erfassen')}</FieldLabel>
                    <FieldDescription>{t('Pausing keeps your history.', 'Beim Pausieren bleiben bisherige Daten erhalten.')}</FieldDescription>
                  </FieldContent>
                  <Switch id="analytics-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={pending} />
                </Field>
              )}
              <Field orientation="horizontal" data-disabled={pending || undefined}>
                <FieldContent>
                  <FieldLabel htmlFor="analytics-discovery">{t('Discover pages and sources', 'Seiten und Quellen erkennen')}</FieldLabel>
                  <FieldDescription>
                    {t('Automatically group document requests by path, referring domain and UTM tags. Keep personal data out of URLs and campaign names.',
                      'Shelter gruppiert Seitenabrufe automatisch nach Pfad, verweisender Domain und UTM-Werten. Vermeide persönliche Daten in URLs und Kampagnennamen.')}
                  </FieldDescription>
                </FieldContent>
                <Switch id="analytics-discovery" checked={discovery} onCheckedChange={setDiscovery} disabled={pending} />
              </Field>
              <Separator />
              <Field>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <FieldTitle>{t('Goals', 'Ziele')} <span className="text-xs text-muted-foreground tabular-nums">{goals.length} / 12</span></FieldTitle>
                  <Button type="button" size="sm" variant="outline" disabled={pending || goals.length >= 12}
                    onClick={() => { setError(''); setGoalIndex(goals.length); }}>
                    <Plus aria-hidden="true" data-icon="inline-start" />{t('Add goal', 'Ziel hinzufügen')}
                  </Button>
                </div>
                {!goals.length ? (
                  <FieldDescription>
                    {t('For example, count requests to /success or signups that return HTTP 201.',
                      'Zähle zum Beispiel Aufrufe von /success oder Anmeldungen mit HTTP-Status 201.')}
                  </FieldDescription>
                ) : (
                  <ul className="divide-y">
                    {goals.map((goal, index) => (
                      <li key={goal.name} className="flex min-w-0 items-center gap-2 py-2 motion-safe:animate-in motion-safe:fade-in">
                        <Target aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          <span className="font-medium">{goal.name}</span>
                          <div className="font-mono text-xs text-muted-foreground">{goal.method} {goal.path} → {goal.status}</div>
                        </div>
                        <Button type="button" disabled={pending} variant="ghost" size="icon"
                          aria-label={t('Edit {name}', '{name} bearbeiten', { name: goal.name })}
                          onClick={() => { setError(''); setGoalIndex(index); }}>
                          <Pencil aria-hidden="true" />
                        </Button>
                        <Button type="button" disabled={pending} variant="ghost" size="icon"
                          aria-label={t('Remove {name}', '{name} entfernen', { name: goal.name })}
                          onClick={() => setGoals(goals.filter((_, position) => position !== index))}>
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </Field>
            </FieldGroup>
            <FieldError>{error}</FieldError>
            <DialogFooter className="sm:flex-wrap">
              {!setup && <ResetStatistics disabled={pending || dirty} hostname={hostname} onReset={onReset} />}
              <Button type="button" variant="outline" disabled={pending} onClick={onClose}>{t('Cancel', 'Abbrechen')}</Button>
              {removesGoalData ? (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button type="button" disabled={cannotSave}>
                      {pending && <Spinner data-icon="inline-start" />}
                      {t('Save changes', 'Speichern')}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('Remove past goal hits?', 'Bisherige Zieltreffer löschen?')}</AlertDialogTitle>
                      <AlertDialogDescription>
                        {t('Removing a goal or changing its method, path or status permanently deletes the counts for the old rule.',
                          'Wenn du ein Ziel entfernst oder Methode, Pfad oder Status änderst, werden die Treffer der alten Regel dauerhaft gelöscht.')}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t('Cancel', 'Abbrechen')}</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" onClick={() => save(goals)}>
                        {t('Save and delete hits', 'Speichern und Treffer löschen')}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : (
                <Button type="button" disabled={cannotSave} onClick={() => save(goals)}>
                  {pending && <Spinner data-icon="inline-start" />}
                  {setup ? t('Enable analytics', 'Webanalyse aktivieren') : t('Save changes', 'Speichern')}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
