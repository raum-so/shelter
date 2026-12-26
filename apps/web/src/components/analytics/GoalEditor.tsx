import { useState } from 'react';
import { CheckCircle2, ChevronDown, CircleMinus, FlaskConical, Globe2 } from 'lucide-react';
import type { AnalyticsGoal } from '@/api/analytics';
import { Field, SelectField } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldError, FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Spinner } from '@/components/ui/spinner';
import { type Translate, useI18n } from '@/i18n';

export function normalizePath(path: string) {
  const trimmed = path.trim();
  return trimmed.length > 1 && !trimmed.endsWith('//') ? trimmed.replace(/\/$/, '') : trimmed;
}

export function pathError(path: string, method: AnalyticsGoal['method'], t: Translate) {
  if (path.length > 120 || !/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/.test(path)) {
    return t(
      'Use a path like /success with letters, digits, hyphens or underscores. Leave out the domain and query.',
      'Nutze einen Pfad wie /success mit Buchstaben, Ziffern, Bindestrichen oder Unterstrichen. Lass Domain und Parameter weg.',
    );
  }
  if (/^\/(?:_shelter|_next|healthz?|readyz?|metrics)(?:\/|$)/i.test(path) ||
      (method === 'GET' && /^\/api(?:\/|$)/i.test(path))) {
    return t('This path is reserved. Choose another one.', 'Dieser Pfad ist reserviert. Wähle einen anderen.');
  }
}

function RuleTest({ path, method, status }: Pick<AnalyticsGoal, 'path' | 'method' | 'status'>) {
  const { t } = useI18n();
  const [sample, setSample] = useState<string>();
  const [code, setCode] = useState<string>();
  const example = sample ?? (path === '/' ? '/' : path + '/');
  const response = code ?? String(status);
  const matches = normalizePath(example.split(/[?#]/, 1)[0] ?? '') === path && response === String(status);
  return (
    <Collapsible className="rounded-lg border bg-muted/25">
      <CollapsibleTrigger asChild>
        <Button type="button" className="group w-full" variant="ghost">
          <FlaskConical aria-hidden="true" data-icon="inline-start" />
          {t('Test rule', 'Regel testen')}
          <ChevronDown aria-hidden="true" className="ml-auto transition-transform group-data-[state=open]:rotate-180" />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="px-3 pt-1 pb-3 motion-safe:data-open:animate-in motion-safe:data-open:fade-in">
        <FieldGroup className="gap-2">
          <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-3">
            <Field label={t('Example {method} path', 'Beispielpfad für {method}', { method })} value={example}
              onChange={event => setSample(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
            <Field label={t('Status', 'Status')} inputMode="numeric" maxLength={3}
              value={response} onChange={event => setCode(event.target.value)} />
          </div>
          <div role="status" className="flex items-center gap-1.5 text-sm font-medium">
            {matches ? <CheckCircle2 className="size-4 text-success" aria-hidden="true" /> : <CircleMinus className="size-4" aria-hidden="true" />}
            {matches ? t('Counts as a goal hit', 'Zählt als Zieltreffer') : t('Does not count', 'Zählt nicht')}
          </div>
          <p className="text-xs text-muted-foreground">{t('Local preview. No request is sent.', 'Lokale Vorschau. Es wird keine Anfrage gesendet.')}</p>
        </FieldGroup>
      </CollapsibleContent>
    </Collapsible>
  );
}

interface GoalEditorProps {
  hostname: string;
  goals: AnalyticsGoal[];
  index: number;
  pending: boolean;
  error: string;
  direct: boolean;
  onCancel: () => void;
  onApply: (goal: AnalyticsGoal) => void;
}

export function GoalEditor({ hostname, goals, index, pending, error, direct, onCancel, onApply }: GoalEditorProps) {
  const { t } = useI18n();
  const existing = goals[index];
  const [name, setName] = useState(existing?.name ?? '');
  const [rawPath, setPath] = useState(existing?.path ?? '');
  const [method, setMethod] = useState(existing?.method ?? 'GET');
  const [postStatus, setPostStatus] = useState(existing?.method === 'POST' ? existing.status : 201);
  const path = normalizePath(rawPath);
  const status = method === 'POST' ? postStatus : 200;
  const others = goals.filter((_, position) => position !== index);
  const invalidName = /[\p{Cc}\p{Cf}]/u.test(name.trim())
    ? t('Remove hidden characters from the name.', 'Entferne unsichtbare Zeichen aus dem Namen.')
    : others.some(goal => goal.name.toLowerCase() === name.trim().toLowerCase())
      ? t('Choose a unique goal name.', 'Dieser Zielname ist bereits vergeben.') : undefined;
  const invalidPath = pathError(path, method, t) ?? (others.some(goal => goal.method === method && goal.path === path)
    ? t('A goal already uses this method and path.', 'Es gibt bereits ein Ziel mit dieser Methode und diesem Pfad.')
    : undefined);
  const valid = name.trim() && !invalidName && !invalidPath && others.length < 12;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{existing ? t('Edit goal', 'Ziel bearbeiten') : t('Add goal', 'Ziel hinzufügen')}</DialogTitle>
        <DialogDescription className="flex min-w-0 items-center gap-1.5">
          <Globe2 className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="font-mono text-xs [overflow-wrap:anywhere]">{hostname}</span>
        </DialogDescription>
      </DialogHeader>
      <form id="analytics-goal" onSubmit={event => {
        event.preventDefault();
        if (valid && !pending) onApply({ name: name.trim(), path, method, status });
      }}>
        <FieldGroup>
          <Field label={t('Goal name', 'Zielname')} autoFocus autoComplete="off" maxLength={60}
            placeholder={t('Thank you page', 'Danke-Seite')} value={name}
            onChange={event => setName(event.target.value)} disabled={pending}
            error={invalidName} />
          <FieldSet className="gap-1">
            <FieldLegend variant="label">{t('Count when', 'Auslöser')}</FieldLegend>
            <RadioGroup className="min-[360px]:grid-cols-2" value={method} disabled={pending}
              onValueChange={value => setMethod(value === 'POST' ? 'POST' : 'GET')}>
              <Label className="rounded-lg border p-3 transition-colors has-data-checked:border-primary/40 has-data-checked:bg-muted/70">
                <RadioGroupItem value="GET" /> {t('Page load', 'Seitenaufruf')}
              </Label>
              <Label className="rounded-lg border p-3 transition-colors has-data-checked:border-primary/40 has-data-checked:bg-muted/70">
                <RadioGroupItem value="POST" /> {t('POST request', 'POST-Anfrage')}
              </Label>
            </RadioGroup>
          </FieldSet>
          <div className="flex min-w-0 flex-wrap gap-3">
            <Field className="min-w-0 flex-[1_1_10rem]" label={t('Exact path', 'Exakter Pfad')} maxLength={120}
              placeholder={method === 'GET' ? '/success' : '/api/signup'} value={rawPath}
              autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={pending}
              onChange={event => setPath(event.target.value)} error={rawPath ? invalidPath : undefined} />
            {method === 'POST' && (
              <SelectField className="w-auto flex-[1_1_6rem]" label={t('HTTP status', 'HTTP-Status')}
                value={postStatus} onChange={event => setPostStatus(Number(event.target.value))} disabled={pending}>
                {[200, 201, 202, 204].map(value => <option key={value} value={value}>{value}</option>)}
              </SelectField>
            )}
          </div>
          <p className="-mt-3 text-xs leading-relaxed text-muted-foreground">
            {method === 'GET'
              ? t('Each document load with status 200 counts, including reloads. Query strings are ignored. If the page only changes in the browser, choose a POST request instead.',
                'Jeder Dokumentabruf mit Status 200 zählt, auch beim Neuladen. URL-Parameter werden ignoriert. Wechselt die Ansicht nur im Browser, wähle eine passende POST-Anfrage.')
              : t('Use a response code your app returns only on success. Retries can count again.', 'Wähle einen Statuscode, den deine App nur bei Erfolg sendet. Wiederholungen können erneut zählen.')}
          </p>
        </FieldGroup>
      </form>
      {!invalidPath && <RuleTest key={method} path={path} method={method} status={status} />}
      <FieldError>{error}</FieldError>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>{t('Cancel', 'Abbrechen')}</Button>
        <Button type="submit" form="analytics-goal" disabled={!valid || pending}>
          {pending && <Spinner data-icon="inline-start" />}
          {direct ? t('Save goal', 'Ziel speichern') : t('Apply goal', 'Ziel übernehmen')}
        </Button>
      </DialogFooter>
    </>
  );
}
