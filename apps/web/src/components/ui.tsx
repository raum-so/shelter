import { Help, WithHelp } from './Help';
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { useId } from 'react';
import { AlertTriangle, LoaderCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button as ShadcnButton } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field as FieldRoot, FieldLabel, FieldDescription } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton as ShadcnSkeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useI18n } from '@/i18n';

type ShadcnButtonProps = React.ComponentProps<typeof ShadcnButton>;
type LegacyButtonVariant = 'primary' | 'dark' | 'danger';

export function Button({
  children,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className,
  asChild,
  ...props
}: Omit<ShadcnButtonProps, 'variant' | 'size'> & {
  variant?: ShadcnButtonProps['variant'] | LegacyButtonVariant;
  size?: ShadcnButtonProps['size'] | 'md';
  loading?: boolean;
}) {
  const mappedVariant: ShadcnButtonProps['variant'] = variant === 'danger'
    ? 'destructive'
    : variant === 'primary' || variant === 'dark'
      ? 'default'
      : variant;
  const mappedSize: ShadcnButtonProps['size'] = size === 'md' ? 'default' : size;

  if (asChild) {
    return (
      <ShadcnButton
        asChild
        variant={mappedVariant}
        size={mappedSize}
        className={className}
        {...props}
      >
        {children}
      </ShadcnButton>
    );
  }

  return (
    <ShadcnButton
      variant={mappedVariant}
      size={mappedSize}
      className={className}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading && <LoaderCircle className="animate-spin" aria-hidden="true" />}
      {children}
    </ShadcnButton>
  );
}

export function Field({
  label,
  help,
  hint,
  error,
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  help?: string;
  hint?: string;
  error?: string;
}) {
  const generatedId = useId();
  const id = props.id ?? props.name ?? generatedId;
  const descriptionId = hint || error ? `${id}-description` : undefined;

  return (
    <FieldRoot className={className} data-invalid={Boolean(error) || undefined} data-disabled={props.disabled || undefined}>
      <WithHelp topic={label} text={help}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
      </WithHelp>
      <Input
        id={id}
        aria-describedby={descriptionId}
        aria-invalid={Boolean(error) || undefined}
        {...props}
      />
      {(error || hint) && (
        <FieldDescription
          className={cn(error && 'text-destructive')}
          id={descriptionId}
        >
          {error ?? hint}
        </FieldDescription>
      )}
    </FieldRoot>
  );
}

export function SelectField({
  label,
  help,
  hint,
  error,
  className,
  children,
  ...props
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & {
  label: string;
  help?: string;
  hint?: string;
  error?: string;
}) {
  const generatedId = useId();
  const id = props.id ?? props.name ?? generatedId;
  const descriptionId = hint || error ? `${id}-description` : undefined;

  return (
    <FieldRoot className={className} data-invalid={Boolean(error) || undefined} data-disabled={props.disabled || undefined}>
      <WithHelp topic={label} text={help}>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
      </WithHelp>
      <NativeSelect
        id={id}
        className="w-full"
        aria-describedby={descriptionId}
        aria-invalid={Boolean(error) || undefined}
        {...props}
      >
        {children}
      </NativeSelect>
      {(error || hint) && (
        <FieldDescription
          className={cn(error && 'text-destructive')}
          id={descriptionId}
        >
          {error ?? hint}
        </FieldDescription>
      )}
    </FieldRoot>
  );
}

const successStates = new Set(['live', 'success', 'running', 'active', 'connected', 'ready']);
const progressStates = new Set(['deploying', 'preparing', 'building', 'checking', 'switching', 'queued', 'pending', 'provisioning']);
const failedStates = new Set(['failed', 'error', 'cancelled', 'offline', 'deletion_failed']);

export function StatusBadge({ status, label, className, plain }: { status?: string; label?: string; className?: string; plain?: boolean }) {
  const { t } = useI18n();
  const statusLabels: Record<string, string> = {
    live: 'Live',
    success: t('Successful', 'Erfolgreich'),
    running: t('Running', 'Läuft'),
    active: t('Active', 'Aktiv'),
    connected: t('Connected', 'Verbunden'),
    ready: t('Ready', 'Bereit'),
    deploying: t('Deploying', 'Wird veröffentlicht'),
    preparing: t('Preparing', 'Wird vorbereitet'),
    building: t('Building', 'Build läuft'),
    checking: t('Health check', 'Wird geprüft'),
    switching: t('Activating', 'Wird aktiviert'),
    queued: t('Queued', 'In Warteschlange'),
    pending: t('Pending', 'Ausstehend'),
    provisioning: t('Provisioning', 'Wird eingerichtet'),
    failed: t('Failed', 'Fehlgeschlagen'),
    error: t('Error', 'Fehler'),
    cancelled: t('Cancelled', 'Abgebrochen'),
    offline: 'Offline',
    stopped: t('Stopped', 'Gestoppt'),
    draft: t('Draft', 'Entwurf'),
    deletion_failed: t('Deletion failed', 'Löschung fehlgeschlagen'),
    unknown: t('Unknown', 'Unbekannt'),
  };
  const normalized = (status ?? 'unknown').toLowerCase();
  const text = label ?? statusLabels[normalized] ?? status;
  if (plain) return <span className={className}>{text}</span>;
  const tone = failedStates.has(normalized)
    ? 'border-destructive/15 bg-destructive/8 text-destructive'
    : successStates.has(normalized)
      ? 'border-success/15 bg-success/8 text-success'
      : progressStates.has(normalized)
        ? 'border-info/15 bg-info/8 text-info'
        : 'border-border bg-muted/60 text-muted-foreground';
  const dotTone = successStates.has(normalized)
    ? 'bg-success'
    : progressStates.has(normalized)
      ? 'bg-info'
      : failedStates.has(normalized)
        ? 'bg-destructive'
        : 'bg-current';

  return (
    <Badge variant="outline" className={cn('status-label h-auto min-h-6 max-w-full gap-1.5 px-2 font-medium whitespace-normal [overflow-wrap:anywhere] shadow-none', tone, className)}>
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          dotTone,
          progressStates.has(normalized) && 'status-pulse',
        )}
        aria-hidden="true"
      />
      {text}
    </Badge>
  );
}

export function PageIntro({
  eyebrow,
  mark,
  title,
  besideTitle,
  help,
  description,
  actions,
}: {
  eyebrow?: ReactNode;
  mark?: ReactNode;
  besideTitle?: ReactNode;
  help?: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-intro flex min-w-0 flex-col gap-4 md:flex-row md:items-start md:justify-between md:gap-6">
      <div className="min-w-0 max-w-3xl">
        {eyebrow && <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">{eyebrow}</div>}
        <div className={cn('grid min-w-0 items-center gap-x-3 gap-y-2 sm:gap-x-4 sm:gap-y-1.5', mark && 'grid-cols-[auto_minmax(0,1fr)]')}>
          {mark}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <div className="flex min-w-0 max-w-full items-center gap-1 sm:gap-2">
              <h1 className="page-title">{title}</h1>
              {help && typeof title === 'string' && <Help topic={title} text={help} />}
            </div>
            {besideTitle}
          </div>
          {description && <p className={cn('col-span-full min-w-0 max-w-2xl text-sm leading-relaxed text-muted-foreground [overflow-wrap:anywhere]', mark && 'sm:col-start-2')}>{description}</p>}
        </div>
      </div>
      {actions && <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-2 md:max-w-[50%] md:justify-end md:pt-1">{actions}</div>}
    </header>
  );
}

export function ErrorState({
  title,
  message,
  action,
}: {
  title?: string;
  message?: string;
  action?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Alert variant="destructive" className="mx-auto max-w-2xl items-start p-4">
      <AlertTriangle aria-hidden="true" />
      <AlertTitle>{title ?? t('Something went wrong', 'Etwas ist schiefgelaufen')}</AlertTitle>
      {message && <AlertDescription>{message}</AlertDescription>}
      {action && <div className="col-span-full mt-3 sm:col-start-2">{action}</div>}
    </Alert>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <ShadcnSkeleton className={cn('min-h-8', className)} aria-hidden="true" />;
}

export function VisuallyHidden({ children }: { children: ReactNode }) {
  return <span className="sr-only">{children}</span>;
}
