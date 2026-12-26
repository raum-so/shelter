import { WithHelp } from '@/components/Help';
import { useId, useState } from 'react';
import { Cpu, MemoryStick } from 'lucide-react';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group';
import { Slider } from '@/components/ui/slider';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatMemoryLimit, memoryLimitBytes } from '@/utils/resource-limits';
import { useI18n } from '@/i18n';

interface ResourceControlProps {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  error?: string;
  hint?: string;
  maximum?: number;
  budget?: number;
}

const memorySteps = [64, 128, 256, 512, 768, 1024, 1536, 2048, 3072, 4096, 6144, 8192, 16384, 32768, 65536];
const cpuSteps = [0.1, 0.25, 0.5, 1, 2, 4, 6, 8, 16, 32, 64];

function ResourceLimitControl({ kind, id: suppliedId, label, value, onChange, disabled, error, hint, maximum, budget }: ResourceControlProps & { kind: 'memory' | 'cpu' }) {
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const { t, locale } = useI18n();
  const bytes = memoryLimitBytes(value);
  const [unit, setUnit] = useState<'m' | 'g'>(bytes !== null && bytes < 1024 ** 3 ? 'm' : 'g');
  const [entry, setEntry] = useState<string | null>(null);
  const memory = kind === 'memory';
  const numeric = memory ? bytes === null ? NaN : bytes / 1024 ** 2 : value.trim() ? Number(value) : NaN;
  const minimum = memory ? 64 : 0.1;
  const ceiling = Math.max(minimum, budget ?? maximum ?? (memory ? 65536 : 64));
  const steps = [...new Set([minimum, ...(memory ? memorySteps : cpuSteps).filter((step) => step <= ceiling), ceiling])].sort((a, b) => a - b);
  const closest = steps.reduce((best, candidate, index) => (
    Number.isFinite(numeric) && Math.abs(candidate - numeric) < Math.abs(steps[best]! - numeric) ? index : best
  ), 0);
  const amount = memory ? bytes === null ? '' : String(bytes / (unit === 'g' ? 1024 ** 3 : 1024 ** 2)) : value;
  const formatted = Number.isFinite(numeric) ? memory ? formatMemoryLimit(value, locale) : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(value))} vCPU` : '—';
  const Icon = memory ? MemoryStick : Cpu;
  const presets = memory ? ['512m', '1g', '2g', '4g', '6g'] : ['0.5', '1', '2', '4'];
  const preset = presets.find((candidate) => memory ? memoryLimitBytes(candidate) === bytes : Number(candidate) === numeric) ?? '';

  function select(next: string) {
    setEntry(null);
    if (memory) setUnit((memoryLimitBytes(next) ?? 0) < 1024 ** 3 ? 'm' : 'g');
    onChange(next);
  }

  return <Field className="min-w-0 rounded-xl border bg-background/50 p-4" data-invalid={Boolean(error)} data-disabled={disabled}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <WithHelp topic={label} text={memory
        ? t('The maximum memory this app may use while running. Leave room for other apps and the server.', 'So viel Arbeitsspeicher darf die laufende App höchstens nutzen. Lass Platz für andere Apps und den Server.')
        : t('This limits the processing power of your running app. One vCPU is the capacity of one virtual processor core.', 'Hier begrenzt du die Rechenleistung der laufenden App. Eine vCPU entspricht der Leistung eines virtuellen Prozessorkerns.')}>
      <FieldLabel id={`${id}-label`}><Icon className="size-4 text-muted-foreground" aria-hidden="true" />{label}</FieldLabel>
      </WithHelp>
      <output className="font-mono text-lg font-semibold tabular-nums" aria-live="off">{formatted}</output>
    </div>
    <Slider value={[closest]} min={0} max={steps.length - 1} step={1} disabled={disabled || (budget !== undefined && budget < minimum)}
      aria-labelledby={`${id}-label`} aria-valuetext={formatted} aria-describedby={`${id}-description`} aria-invalid={Boolean(error)}
      onValueChange={([index]) => {
        const next = steps[index ?? 0]!;
        select(memory ? next >= 1024 ? `${next / 1024}g` : `${next}m` : String(next));
      }} />
    <div className="flex justify-between text-xs text-muted-foreground" aria-hidden="true">
      <span>{memory ? '64 MB' : `${new Intl.NumberFormat(locale).format(0.1)} vCPU`}</span><span>{memory ? formatMemoryLimit(`${ceiling}m`, locale) : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(ceiling)} vCPU`}</span>
    </div>
    <ToggleGroup type="single" variant="outline" size="sm" value={preset} disabled={disabled}
      onValueChange={(next) => { if (next) select(next); }} aria-label={t('Presets for {resource}', 'Vorgaben für {resource}', { resource: label })} className="flex-wrap justify-start">
      {presets.map((next) => <ToggleGroupItem value={next} key={next} disabled={disabled || (memory ? (memoryLimitBytes(next) ?? 0) / 1024 ** 2 : Number(next)) > ceiling}>
        {memory ? formatMemoryLimit(next, locale) : `${new Intl.NumberFormat(locale).format(Number(next))} vCPU`}
      </ToggleGroupItem>)}
    </ToggleGroup>
    <div className="flex flex-wrap items-center gap-3 pt-1">
      <label htmlFor={`${id}-exact`} className="text-xs text-muted-foreground">{t('Exact limit', 'Genaues Limit')}</label>
      <InputGroup className="h-9 w-32">
        <InputGroupInput id={`${id}-exact`} type="number" inputMode="decimal" disabled={disabled} aria-invalid={Boolean(error)}
          aria-label={t('Exact value for {resource} ({unit})', 'Genauer Wert für {resource} ({unit})', { resource: label, unit: memory ? unit === 'g' ? 'GB' : 'MB' : 'vCPU' })}
          min={memory ? unit === 'g' ? 0.0625 : 64 : 0.1} max={memory ? unit === 'g' ? (maximum ?? 65536) / 1024 : maximum ?? 65536 : maximum ?? 64} step="any"
          value={entry ?? amount} aria-describedby={`${id}-description`}
          onChange={(event) => { setEntry(event.target.value); onChange(event.target.value ? `${event.target.value}${memory ? unit : ''}` : ''); }}
          onBlur={() => setEntry(null)} />
        <InputGroupAddon align="inline-end"><InputGroupText>{memory ? unit === 'g' ? 'GB' : 'MB' : 'vCPU'}</InputGroupText></InputGroupAddon>
      </InputGroup>
      {memory && <ToggleGroup type="single" value={unit} variant="outline" size="sm" disabled={disabled}
        aria-label={t('Memory unit', 'Arbeitsspeicher-Einheit')} onValueChange={(next) => {
          if (next === 'm' || next === 'g') { setUnit(next); setEntry(null); }
        }}>
        <ToggleGroupItem value="m">MB</ToggleGroupItem><ToggleGroupItem value="g">GB</ToggleGroupItem>
      </ToggleGroup>}
    </div>
    {budget !== undefined && numeric > budget && <p role="status" className="text-sm text-muted-foreground">{t('Above the current project budget. Other app limits and server load may compete for resources.', 'Über dem aktuellen Projekt-Spielraum. Andere App-Limits und die Serverlast können um Ressourcen konkurrieren.')}</p>}
    {error ? <FieldError id={`${id}-description`}>{error}</FieldError>
      : <FieldDescription id={`${id}-description`}>{hint ?? (memory
        ? t('RAM available to the running app. Changes take effect with the next deployment.', 'RAM für die laufende App. Änderungen gelten ab dem nächsten Deployment.')
        : t('CPU time available to the running app. Fractional values are supported.', 'CPU-Leistung für die laufende App. Auch Bruchteile sind möglich.'))}</FieldDescription>}
  </Field>;
}

export function MemoryLimitControl(props: ResourceControlProps) { return <ResourceLimitControl {...props} kind="memory" />; }
export function CpuLimitControl(props: ResourceControlProps) { return <ResourceLimitControl {...props} kind="cpu" />; }
