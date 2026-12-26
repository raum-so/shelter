import { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CornerDownRight, LoaderCircle, LockKeyhole, Route, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/api/client';
import type { Domain, DomainForwarding } from '@/types';
import { useI18n } from '@/i18n';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from './ui/field';
import { NativeSelect, NativeSelectOption } from './ui/native-select';

interface Props {
  projectId: string;
  domains: Domain[];
  disabled?: boolean;
}

function readSelection(domains: Domain[]): DomainForwarding {
  return {
    primaryDomainId: domains.find(domain => domain.isPrimary)?.id ?? null,
    redirectDomainIds: domains.filter(domain => domain.redirectToDomainId).map(domain => domain.id).sort(),
  };
}

function ForwardingEditor({ projectId, domains, onClose }: Omit<Props, 'disabled'> & { onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const queryClient = useQueryClient();
  const [expected] = useState(() => readSelection(domains));
  const [primaryId, setPrimaryId] = useState(expected.primaryDomainId ?? '');
  const [sources, setSources] = useState(() => new Set(expected.redirectDomainIds));
  const active = domains.filter(domain => domain.status === 'active');
  const target = domains.find(domain => domain.id === primaryId);
  const candidates = domains.filter(domain => domain.id !== primaryId &&
    (domain.status === 'active' || sources.has(domain.id)));
  const selected = primaryId ? candidates.filter(domain => sources.has(domain.id) && domain.status === 'active') : [];
  const next = { primaryDomainId: primaryId || null, redirectDomainIds: selected.map(domain => domain.id).sort() };
  const changed = JSON.stringify(expected) !== JSON.stringify(next);
  const missing = primaryId && (target?.status !== 'active' || selected.length !== sources.size);
  const mutation = useMutation({
    mutationFn: () => api.saveDomainForwarding(projectId, expected, next),
    onSuccess: async () => {
      await Promise.all([['project', projectId], ['project-domains', projectId], ['projects'], ['overview'], ['analytics', projectId]]
        .map(queryKey => queryClient.invalidateQueries({ queryKey })));
      toast.success(primaryId ? t('Primary domain saved', 'Hauptdomain gespeichert') : t('Primary domain removed', 'Hauptdomain aufgehoben'));
      onClose();
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ['project-domains', projectId] });
    },
  });
  const busy = mutation.isPending;
  function chooseDestination(value: string) {
    mutation.reset();
    // Start with managed domains. A customer hostname must be selected explicitly.
    const managed = active.filter(domain => domain.connection !== 'external');
    const nextSources = new Set<string>();
    if (value === expected.primaryDomainId) {
      for (const source of expected.redirectDomainIds) nextSources.add(source);
    } else if (managed.some(domain => domain.id === value)) {
      for (const domain of managed) {
        if (!expected.primaryDomainId || domain.isPrimary || expected.redirectDomainIds.includes(domain.id)) {
          nextSources.add(domain.id);
        }
      }
    }
    nextSources.delete(value);
    setSources(nextSources);
    setPrimaryId(value);
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent className="grid-cols-[minmax(0,1fr)]" showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{t('Primary domain', 'Hauptdomain')}</DialogTitle>
        <DialogDescription>{t('Choose the address Shelter opens for this project and which domains should redirect to it.',
          'Wähle die Adresse, die Shelter für das Projekt öffnet, und welche Domains dorthin weiterleiten.')}</DialogDescription>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor={id}>{t('Destination', 'Ziel')}</FieldLabel>
        <NativeSelect className="w-full min-w-0" id={id} value={primaryId} disabled={busy}
          onChange={event => chooseDestination(event.target.value)}>
          <NativeSelectOption value="">{t('No primary domain', 'Keine Hauptdomain')}</NativeSelectOption>
          {primaryId && target?.status !== 'active' && <NativeSelectOption disabled value={primaryId}>
            {target?.hostname ?? t('Unavailable', 'Nicht verfügbar')}
          </NativeSelectOption>}
          {active.map(domain => <NativeSelectOption key={domain.id} value={domain.id}>{domain.hostname}</NativeSelectOption>)}
        </NativeSelect>
        {!primaryId && <FieldDescription>{expected.primaryDomainId
          ? t('Each address serves the project independently. All redirects configured here will be removed.',
            'Jede Adresse zeigt das Projekt eigenständig an. Alle hier eingerichteten Weiterleitungen entfallen.')
          : t('Each domain currently opens the project directly.', 'Aktuell öffnet jede Domain das Projekt direkt.')}</FieldDescription>}
      </Field>
      {target && candidates.length > 0 && <fieldset className="grid min-w-0 gap-2 motion-safe:animate-in motion-safe:fade-in">
        <legend className="mb-2 text-sm font-medium">{t('Redirect from', 'Weiterleiten von')}</legend>
        <div className="max-h-48 divide-y overflow-y-auto rounded-lg border">
          {candidates.map(domain => <label key={domain.id} className="flex cursor-pointer items-center gap-3 p-3 transition-colors hover:bg-muted/60">
            <Checkbox disabled={busy} checked={sources.has(domain.id)} onCheckedChange={checked => {
              mutation.reset();
              const updated = new Set(sources);
              if (checked) updated.add(domain.id);
              else updated.delete(domain.id);
              setSources(updated);
            }} />
            <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{domain.hostname}
              {domain.connection === 'external' && <span className="block text-xs text-muted-foreground">{t('Customer domain', 'Kundendomain')}</span>}
              {domain.status !== 'active' && <span className="block text-xs text-warning">{t('Inactive', 'Inaktiv')}</span>}
            </span>
            {domain.passwordProtectionEnabled && <LockKeyhole className="size-4 text-muted-foreground" aria-label={t('Password protected', 'Passwortgeschützt')} />}
          </label>)}
        </div>
        <FieldDescription>{t('Unchecked and newly connected domains stay independent.', 'Nicht ausgewählte und neu verbundene Domains bleiben eigenständig.')}</FieldDescription>
      </fieldset>}
      {target && selected[0] && <div className="grid min-w-0 gap-2">
        <div className="grid min-w-0 gap-1.5 rounded-lg bg-muted/60 p-3 font-mono text-xs [overflow-wrap:anywhere]">
          <span className="text-muted-foreground">{selected[0].hostname}/success?ref=mail</span>
          <span className="flex items-start gap-1.5"><CornerDownRight className="size-3.5 shrink-0" />
            <span>https://{target.hostname}/success?ref=mail</span>
          </span>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{t(
          'Temporary redirects keep the path and query. Forms and API clients may resend data to the destination. Analytics on redirected domains pauses.',
          'Die temporäre Weiterleitung erhält Pfad und Parameter. Formulare und API-Clients können Daten erneut an das Ziel senden. Die Webanalyse der weitergeleiteten Domains pausiert.',
        )}</p>
      </div>}
      {missing && <FieldError>{t('An address is no longer active. Deselect it or choose another destination.',
        'Eine Adresse ist nicht mehr aktiv. Wähle sie ab oder lege ein anderes Ziel fest.')}</FieldError>}
      {mutation.isError && <FieldError>{mutation.error instanceof ApiError && mutation.error.status === 409
        ? t('These domains changed. Close this dialog and review the current addresses.', 'Die Domains haben sich geändert. Schließe den Dialog und prüfe die aktuellen Adressen.')
        : t('Could not save the redirects. Please try again.', 'Die Weiterleitungen konnten nicht gespeichert werden. Versuche es erneut.')}</FieldError>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>{t('Cancel', 'Abbrechen')}</Button>
        <Button type="button" onClick={() => mutation.mutate()} disabled={busy || !changed || Boolean(missing)}>
          {busy && <LoaderCircle data-icon="inline-start" className="animate-spin" />}
          {primaryId || !expected.primaryDomainId ? t('Save changes', 'Speichern') : t('Remove primary domain', 'Hauptdomain aufheben')}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function DomainForwardingSettings({ projectId, domains, disabled }: Props) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const primary = domains.find(domain => domain.isPrimary);
  const count = domains.filter(domain => domain.redirectToDomainId).length;
  const unavailable = primary && primary.status !== 'active';
  if (!primary && !domains.some(domain => domain.status === 'active')) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4 text-card-foreground sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-lg border bg-background">
          {unavailable ? <TriangleAlert className="size-4 text-warning" /> : <Route className="size-4 text-muted-foreground" />}
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{t('Primary domain', 'Hauptdomain')}</h3>
          <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {unavailable ? t('Destination unavailable. Redirects are offline.', 'Ziel nicht erreichbar. Weiterleitungen sind offline.')
              : primary ? <>{primary.hostname} · {count === 1 ? t('1 redirect', '1 Weiterleitung')
                : t('{count} redirects', '{count} Weiterleitungen', { count })}</>
              : t('Each domain opens this project directly.', 'Jede Domain öffnet dieses Projekt direkt.')}
          </p>
        </div>
      </div>
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        {primary ? t('Edit redirects', 'Weiterleitungen ändern') : t('Choose primary domain', 'Hauptdomain wählen')}
        <ArrowRight data-icon="inline-end" />
      </Button>
      {open && !disabled && <ForwardingEditor projectId={projectId} domains={domains} onClose={() => setOpen(false)} />}
    </div>
  );
}
