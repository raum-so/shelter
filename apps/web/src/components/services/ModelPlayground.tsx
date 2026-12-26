import { useState, useEffect, useRef } from 'react';
import { CircleCheck, Play } from 'lucide-react';
import { api } from '@/api/client';
import type { ManagedModel, ModelDecision } from '@/api/model-types';
import { useI18n } from '@/i18n';
import { Button, Field, SelectField } from '@/components/ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardTitle, CardHeader } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { FieldLabel } from '@/components/ui/field';
import { formatDate } from '@/utils/format';
import { modelError } from './ModelList';

export function ModelPlayground({
  model,
  busy,
  send,
  available = true,
  onChecked,
}: {
  model: ManagedModel;
  busy: boolean;
  available?: boolean;
  onChecked?: () => void;
  send: (decision: ModelDecision) => void;
}) {
  const { t, locale } = useI18n();
  const [sample, setSample] = useState<'first' | 'second' | 'custom'>(
    model.example?.sample === 2 ? 'second' : 'first',
  );
  const [message, setMessage] = useState('');
  const [labels, setLabels] = useState(t('Billing, Delivery', 'Rechnung, Lieferung'));
  const [response, setResponse] = useState<{ value: string; latency: number } | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const classify = model.desired.task === 'classify';
  const custom = sample === 'custom';
  const offline = !!model.active && model.state === 'ready' && !available;
  const matching = !custom && model.example?.sample === (sample === 'first' ? 1 : 2);
  const text = custom
    ? message
    : classify
      ? sample === 'first'
        ? t('I need a copy of my invoice.', 'Ich brauche eine Kopie meiner Rechnung.')
        : t('Where is my package?', 'Wo ist mein Paket?')
      : sample === 'first'
        ? t('The capital of France is', 'Die Hauptstadt von Frankreich ist')
        : t('Counting in order: one, two, three,', 'Zähle weiter: eins, zwei, drei,');
  const categories = labels.split(',').map((s) => s.trim());
  const invalid =
    classify &&
    (categories.length < 2 ||
      categories.length > 8 ||
      categories.some((label) => !label || label.length > 32) ||
      new Set(categories).size !== categories.length);
  const reset = () => {
    setResponse(null);
    setError('');
  };
  async function run() {
    if (!model.active || invalid || pending || busy || offline || !text.trim()) return;
    if (model.state === 'degraded' && sample !== 'custom') {
      send({ action: { kind: 'model-test', sample, modelId: model.id }, revision: model.revision });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    reset();
    setPending(true);
    try {
      const answer = await api.predictModel(
        {
          modelId: model.id,
          revision: model.revision,
          input: classify ? { text, labels: categories } : { text, maxTokens: 32 },
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setResponse({
          latency: answer.latency,
          value: 'text' in answer.output ? answer.output.text : answer.output.label,
        });
        onChecked?.();
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(modelError(cause, t));
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{t('Try the model', 'Modell testen')}</h2>
        </CardTitle>
        <CardDescription>
          {t(
            'Use an example or your own text. Shelter does not save the text or the response.',
            'Nutze ein Beispiel oder eigenen Text. Shelter speichert weder Text noch Antwort.',
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        <SelectField
          label={t('Example', 'Beispiel')}
          disabled={busy || pending}
          value={sample}
          onChange={(e) => {
            reset();
            setSample(e.target.value as typeof sample);
            setMessage('');
            setLabels(t('Billing, Delivery', 'Rechnung, Lieferung'));
          }}
        >
          <option value="first">
            {classify
              ? t('Invoice request', 'Rechnungsanfrage')
              : t('Complete a sentence', 'Satz vervollständigen')}
          </option>
          <option value="second">
            {classify
              ? t('Delivery question', 'Frage zur Lieferung')
              : t('Continue counting', 'Weiterzählen')}
          </option>
          <option value="custom" disabled={model.state !== 'ready'}>
            {t('My own text', 'Eigener Text')}
          </option>
        </SelectField>
        {custom ? (
          <div className="grid gap-3">
            <FieldLabel htmlFor="model-text">{t('Text', 'Text')}</FieldLabel>
            <Textarea
              id="model-text"
              disabled={pending || busy}
              value={message}
              maxLength={1500}
              autoComplete="off"
              spellCheck={false}
              placeholder={t(
                'Enter a short text without private information',
                'Kurzen Text ohne vertrauliche Informationen eingeben',
              )}
              onChange={(e) => {
                setMessage(e.target.value);
                reset();
              }}
            />
            {classify && (
              <Field
                label={t('Categories', 'Kategorien')}
                disabled={pending || busy}
                value={labels}
                autoComplete="off"
                hint={t(
                  'Separate 2 to 8 distinct categories with commas, up to 32 characters each.',
                  'Trenne 2 bis 8 unterschiedliche Kategorien mit Kommas, jeweils bis zu 32 Zeichen.',
                )}
                onChange={(e) => {
                  setLabels(e.target.value);
                  reset();
                }}
              />
            )}
          </div>
        ) : (
          <p className="rounded-lg border bg-muted/30 p-4 text-sm leading-relaxed">
            {text}
            {!classify && ' …'}
          </p>
        )}
        <Button
          className="w-fit"
          variant="outline"
          disabled={!model.active || busy || offline || invalid || !text.trim() || pending}
          loading={pending || (model.job?.kind === 'model-test' && busy)}
          onClick={() => void run()}
        >
          <Play data-icon="inline-start" />
          {t('Run test', 'Test starten')}
        </Button>
        {offline && (
          <p role="status" className="text-sm text-muted-foreground">
            {t(
              'Tests are temporarily unavailable. This page will refresh automatically.',
              'Tests sind gerade nicht verfügbar. Die Ansicht aktualisiert sich automatisch.',
            )}
          </p>
        )}
        {error && !offline && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div aria-live="polite" className="grid min-w-0 gap-2 empty:hidden">
          {response ? (
            <div className="grid min-w-0 gap-2 border-t pt-4">
              <h3 className="flex items-center gap-2 font-medium">
                <CircleCheck className="size-4 text-success" aria-hidden="true" />
                {t('Response', 'Antwort')} · {response.latency} ms
              </h3>
              <p dir="auto" className="whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">
                {response.value}
              </p>
            </div>
          ) : (
            matching &&
            !pending &&
            !error &&
            model.example && (
              <p className="flex flex-wrap items-center gap-1.5 border-t pt-4 text-xs text-muted-foreground">
                <CircleCheck className="size-3.5 text-success" aria-hidden="true" />
                {t('Last server test', 'Letzter Servertest')} · {model.example.latency} ms ·{' '}
                {model.testedAt && formatDate(model.testedAt, locale)}
              </p>
            )
          )}
        </div>
      </CardContent>
    </Card>
  );
}
