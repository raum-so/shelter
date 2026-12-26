import { useExpertMode } from '@/components/ExpertMode';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/api/client';
import { Button, Field, SelectField, Skeleton } from '@/components/ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { useI18n, type Translate } from '@/i18n';
import type { AgentScope, ApiTokenSummary } from '@/types';

export function grantLabels(t: Translate): Record<AgentScope, string> {
  return {
    'agent:read': t('Read status and build logs', 'Status und Build-Logs lesen'),
    'agent:runtime': t('Read runtime logs', 'Laufzeit-Logs lesen'),
    'agent:host': t('Read server metrics', 'Servermetriken lesen'),
    'agent:deploy': t('Deploy to production', 'In Produktion deployen'),
    'agent:cancel': t('Cancel builds', 'Builds abbrechen'),
    'agent:rollback': t('Roll back releases', 'Versionen zurücksetzen'),
    'agent:preview': t('Manage previews', 'Previews verwalten'),
    'agent:environment': t('Set variables', 'Variablen setzen'),
    'agent:domains': t('Manage domains and DNS', 'Domains und DNS verwalten'),
    'agent:create': t('Create projects', 'Projekte erstellen'),
    'agent:supabase': t('Manage databases and backups', 'Datenbanken und Backups verwalten'),
    'agent:upload': t('Publish reviewed local files', 'Geprüfte lokale Dateien veröffentlichen'),
    'agent:analytics': t('Read aggregate traffic counts', 'Zusammengefasste Zugriffszahlen lesen'),
    'agent:backup-copy': t(
      'Copy backups to saved external storage',
      'Backups in den hinterlegten externen Speicher kopieren',
    ),
    'agent:restore': t('Restore databases', 'Datenbanken wiederherstellen'),
    'agent:model-read': t('View selected models', 'Ausgewählte Modelle ansehen'),
    'agent:model-provision': t('Check, install and stop models', 'Modelle prüfen, installieren und stoppen'),
    'agent:model-bind': t('Connect models to apps', 'Modelle mit Apps verbinden'),
    'agent:model-invoke': t('Run model examples', 'Modellbeispiele ausführen'),
    'agent:model-delete': t('Delete models', 'Modelle löschen'),
    'agent:delete': t('Delete projects', 'Projekte löschen'),
  };
}

const developer: AgentScope[] = ['agent:deploy', 'agent:cancel', 'agent:preview'];
const presets: Record<string, AgentScope[]> = {
  observer: [],
  developer,
  operator: [...developer, 'agent:rollback', 'agent:runtime', 'agent:host'],
  database: ['agent:supabase', 'agent:environment', 'agent:deploy'],
  models: [
    'agent:model-read',
    'agent:model-invoke',
    'agent:model-provision',
    'agent:model-bind',
    'agent:deploy',
  ],
};

function permissionGroups(t: Translate): { name: string; scopes: AgentScope[] }[] {
  return [
    {
      name: t('Projects and releases', 'Projekte und Veröffentlichungen'),
      scopes: [
        'agent:deploy',
        'agent:cancel',
        'agent:rollback',
        'agent:preview',
        'agent:create',
        'agent:upload',
        'agent:environment',
        'agent:domains',
      ],
    },
    {
      name: t('Supabase and backups', 'Supabase und Backups'),
      scopes: ['agent:supabase', 'agent:backup-copy', 'agent:restore'],
    },
    {
      name: t('AI models', 'KI-Modelle'),
      scopes: ['agent:model-read', 'agent:model-provision', 'agent:model-invoke', 'agent:model-bind'],
    },
    {
      name: t('Diagnostics and traffic', 'Diagnose und Zugriffe'),
      scopes: ['agent:runtime', 'agent:analytics', 'agent:host'],
    },
    { name: t('Deletion', 'Löschen'), scopes: ['agent:delete', 'agent:model-delete'] },
  ];
}

function toggle<T>(values: T[], key: T) {
  return values.includes(key) ? values.filter((value) => value !== key) : [...values, key];
}

function ResourcePicker({
  title,
  resources,
  selected,
  onChange,
}: {
  title: string;
  resources: { id: string; name: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  return (
    <FieldSet className="gap-1">
      <FieldLegend variant="label">
        {title} · {selected.length}
      </FieldLegend>
      {resources.length ? (
        <div className="max-h-36 overflow-y-auto rounded-lg border p-1">
          {resources.map(({ id, name }) => (
            <FieldLabel
              key={id}
              className="flex w-full items-center gap-3 rounded-md px-2 py-2 hover:bg-muted"
            >
              <Checkbox
                checked={selected.includes(id)}
                disabled={selected.length >= 50 && !selected.includes(id)}
                onCheckedChange={() => onChange(toggle(selected, id))}
              />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              {resources.some((row) => row.id !== id && row.name === name) && (
                <code className="text-xs font-normal text-muted-foreground">{id.slice(-8)}</code>
              )}
            </FieldLabel>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t('None available', 'Keine verfügbar')}</p>
      )}
    </FieldSet>
  );
}

export function AgentGrant({
  close,
  reveal,
  oauthRequest,
}: {
  oauthRequest?: string;
  close: () => void;
  reveal: (token: ApiTokenSummary, secret: string) => void;
}) {
  const { t } = useI18n();
  const { expert } = useExpertMode();
  const labels = grantLabels(t);
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const databases = useQuery({ queryKey: ['supabase-instances'], queryFn: api.supabaseInstances });
  const [step, setStep] = useState(oauthRequest ? 1 : 0);
  const finalStep = oauthRequest ? 1 : 2;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, [step]);
  const [manual, setManual] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('Codex');
  const [days, setDays] = useState('30');
  const [permissions, setPermissions] = useState<AgentScope[]>([]);
  const [modelIds, setModelIds] = useState<string[]>([]);
  const modelAccess = permissions.includes('agent:model-read');
  const models = useQuery({ queryKey: ['models'], queryFn: api.models, enabled: modelAccess });
  const eligible = (models.data?.models ?? []).map((model) => ({
    id: model.id,
    name: model.desired.repository,
  }));
  const [allProjects, setAllProjects] = useState(false);
  const [allInstances, setAllInstances] = useState(false);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [instanceIds, setInstanceIds] = useState<string[]>([]);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = [...(projects.data ?? []), ...(databases.data?.instances ?? []), ...eligible].filter(
    (row) => projectIds.includes(row.id) || instanceIds.includes(row.id) || modelIds.includes(row.id),
  );
  const hasAccess =
    selected.length === projectIds.length + instanceIds.length + modelIds.length &&
    Boolean(
      permissions.includes('agent:model-provision') ||
        allProjects ||
        allInstances ||
        selected.length ||
        permissions.includes('agent:create') ||
        permissions.includes('agent:host'),
    );
  const valid = [
    name.trim().length >= 2 && (manual || /^[A-F0-9]{10}$/.test(code)),
    hasAccess,
    password.length > 0 && hasAccess,
  ];
  const titles = [
    t('Connect an agent', 'Agent verbinden'),
    t('Choose access', 'Zugriff auswählen'),
    t('Review access', 'Zugriff prüfen'),
  ];
  const descriptions = [
    t(
      'Use the code from your own Codex session or MCP client. Never enter a code someone sent you.',
      'Nutze den Code aus deiner eigenen Codex-Sitzung oder deinem MCP-Client. Gib keine zugesandten Codes ein.',
    ),
    t(
      'Only selected resources are visible. New resources created by this agent are added automatically.',
      'Nur ausgewählte Ressourcen sind sichtbar. Vom Agenten neu erstellte Ressourcen kommen automatisch hinzu.',
    ),
    t(
      'Check the resources and permissions before connecting.',
      'Prüfe die Ressourcen und Rechte vor dem Verbinden.',
    ),
  ];
  const preset =
    Object.entries(presets).find(
      ([, scopes]) =>
        scopes.length === permissions.length && scopes.every((scope) => permissions.includes(scope)),
    )?.[0] ?? 'custom';

  function changePermission(scope: AgentScope) {
    const next = new Set(toggle(permissions, scope));
    if (['agent:create', 'agent:upload', 'agent:model-bind'].includes(scope) && next.has(scope))
      next.add('agent:deploy');
    if (scope.startsWith('agent:model-') && next.has(scope)) next.add('agent:model-read');
    if (!next.has('agent:model-read')) {
      setModelIds([]);
      for (const perm of next) if (perm.startsWith('agent:model-')) next.delete(perm);
    }
    if (['agent:restore', 'agent:backup-copy'].includes(scope) && next.has(scope)) next.add('agent:supabase');
    if (!next.has('agent:deploy'))
      for (const perm of ['agent:create', 'agent:upload', 'agent:model-bind'] as const) next.delete(perm);
    if (!next.has('agent:supabase')) {
      next.delete('agent:restore');
      next.delete('agent:backup-copy');
    }
    setPermissions([...next]);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid[step] || (step === finalStep && !password)) return;
    setError('');
    if (step < finalStep) {
      setStep(step + 1);
      return;
    }
    setBusy(true);
    try {
      const result = await api.grantAgent({
        access: 'agent',
        name: oauthRequest ? 'Codex' : name.trim(),
        projectIds,
        instanceIds,
        permissions,
        ...(modelIds.length ? { modelIds } : {}),
        ...(allProjects ? { allProjects: true } : {}),
        ...(allInstances ? { allInstances: true } : {}),
        expiresInDays: Number(days),
        currentPassword: password,
        ...(oauthRequest ? { oauthRequest } : manual ? {} : { deviceCode: code }),
      });
      setPassword('');
      if (result.oauthCallback) {
        window.location.assign(result.oauthCallback);
        return;
      }
      close();
      if (result.secret) reveal(result.apiToken, result.secret);
      else
        toast.success(
          t(
            'Access granted. Return to your agent to finish pairing.',
            'Zugriff erteilt. Schließe die Verbindung im Agenten ab.',
          ),
        );
      void queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    } catch (reason) {
      setBusy(false);
      setPassword('');
      const details = reason instanceof ApiError ? (reason.details as { code?: string }) : undefined;
      if (details?.code === 'INVALID_DEVICE_CODE') {
        setCode('');
        setStep(0);
        setError(
          t(
            'Invalid or expired code. Start pairing again in Codex.',
            'Code ungültig oder abgelaufen. Starte die Verbindung in Codex erneut.',
          ),
        );
      } else if (details?.code === 'INVALID_AGENT_AUTHORIZATION') {
        setError(
          t(
            'This sign-in request expired. Start a new connection in Codex.',
            'Die Anmeldung ist abgelaufen. Starte die Verbindung in Codex neu.',
          ),
        );
      } else if (details?.code === 'CURRENT_PASSWORD_INVALID') {
        setError(t('Check your administrator password.', 'Prüfe dein Admin-Passwort.'));
      } else {
        setError(
          t(
            'Could not connect the agent. Check the selected resources and token limit.',
            'Agent konnte nicht verbunden werden. Prüfe die Ressourcen und das Token-Limit.',
          ),
        );
      }
    }
  }

  return (
    <DialogContent
      className="flex flex-col overflow-clip sm:max-w-xl [@media(max-height:540px)]:overflow-y-auto"
      showCloseButton={!busy}
      onEscapeKeyDown={(event) => {
        if (busy) event.preventDefault();
      }}
      onPointerDownOutside={(event) => {
        if (busy) event.preventDefault();
      }}
    >
      <DialogHeader className="shrink-0">
        <span className="text-xs font-medium text-muted-foreground">
          {oauthRequest
            ? t('Connect Codex', 'Codex verbinden')
            : t('Step {step} of 3', 'Schritt {step} von 3', { step: step + 1 })}
        </span>
        <DialogTitle ref={title} tabIndex={-1} className="outline-none">
          {titles[step]}
        </DialogTitle>
        <DialogDescription>{descriptions[step]}</DialogDescription>
      </DialogHeader>
      <form
        key={step}
        className="flex min-h-0 min-w-0 flex-col gap-4 [@media(max-height:540px)]:shrink-0"
        onSubmit={submit}
      >
        <div className="-mx-(--dialog-spacing) grid min-h-0 gap-5 overflow-y-auto overscroll-contain px-(--dialog-spacing) py-1">
          {step === 0 && (
            <FieldGroup>
              <SelectField
                label={t('Connection method', 'Verbindungsmethode')}
                value={manual ? 'manual' : 'pair'}
                onChange={(event) => setManual(event.target.value === 'manual')}
              >
                <option value="pair">{t('Pair with code', 'Mit Code verbinden')}</option>
                <option value="manual">{t('Create scoped token', 'Eingeschränkten Token erstellen')}</option>
              </SelectField>
              {!manual && (
                <Field
                  label={t('Pairing code', 'Kopplungscode')}
                  placeholder="XXXXX XXXXX"
                  autoComplete="off"
                  value={code}
                  onChange={(event) =>
                    setCode(event.target.value.replace(/[\s-]/g, '').toUpperCase().slice(0, 10))
                  }
                  hint={t(
                    'Start shelter_connect in Codex. The code expires after 10 minutes.',
                    'Starte shelter_connect in Codex. Der Code gilt 10 Minuten.',
                  )}
                />
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label={t('Device name', 'Gerätename')}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={80}
                />
                <SelectField
                  label={t('Expires after', 'Läuft ab nach')}
                  value={days}
                  onChange={(event) => setDays(event.target.value)}
                >
                  {[1, 7, 30, 90, 180, 365].map((day) => (
                    <option key={day} value={day}>
                      {day} {day === 1 ? t('day', 'Tag') : t('days', 'Tagen')}
                    </option>
                  ))}
                </SelectField>
              </div>
            </FieldGroup>
          )}
          {step === 1 && (
            <FieldGroup>
              {projects.isLoading || databases.isLoading ? (
                <Skeleton className="h-24" />
              ) : (
                <>
                  {projects.isError || databases.isError ? (
                    <Alert variant="destructive">
                      <AlertDescription>
                        {t(
                          'Some resources could not be loaded.',
                          'Einige Ressourcen konnten nicht geladen werden.',
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            void projects.refetch();
                            void databases.refetch();
                          }}
                        >
                          {t('Retry', 'Erneut versuchen')}
                        </Button>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <FieldLabel className="flex items-center gap-2">
                    <Checkbox
                      checked={allProjects}
                      onCheckedChange={(value) => {
                        setAllProjects(value === true);
                        setProjectIds([]);
                      }}
                    />
                    {t('All current and future projects', 'Alle aktuellen und zukünftigen Projekte')}
                  </FieldLabel>
                  {!allProjects && (
                    <ResourcePicker
                      title={t('Projects', 'Projekte')}
                      resources={projects.data ?? []}
                      selected={projectIds}
                      onChange={setProjectIds}
                    />
                  )}
                  <FieldLabel className="flex items-center gap-2">
                    <Checkbox
                      checked={allInstances}
                      onCheckedChange={(value) => {
                        setAllInstances(value === true);
                        setInstanceIds([]);
                      }}
                    />
                    {t('All current and future databases', 'Alle aktuellen und zukünftigen Datenbanken')}
                  </FieldLabel>
                  {!allInstances && Boolean(databases.data?.instances.length) && (
                    <ResourcePicker
                      title={t('Databases', 'Datenbanken')}
                      resources={databases.data!.instances}
                      selected={instanceIds}
                      onChange={setInstanceIds}
                    />
                  )}
                </>
              )}
              <SelectField
                label={t('Permissions', 'Berechtigungen')}
                value={preset}
                onChange={(event) => {
                  setModelIds([]);
                  setPermissions(presets[event.target.value] ?? []);
                }}
                hint={
                  preset === 'developer'
                    ? t(
                        'Read status and build logs, deploy to production, cancel builds and manage previews.',
                        'Status und Build-Logs lesen, in Produktion deployen, Builds abbrechen und Previews verwalten.',
                      )
                    : preset === 'database'
                      ? t(
                          'Manage selected databases, set app variables and deploy to production. External copies and restores require extra permissions.',
                          'Ausgewählte Datenbanken verwalten, App-Variablen setzen und in Produktion veröffentlichen. Externe Kopien und Wiederherstellungen brauchen eigene Rechte.',
                        )
                      : preset === 'models'
                        ? t(
                            'Check, install and stop models, run examples, connect apps and deploy to production.',
                            'Modelle prüfen, installieren und stoppen, Beispiele testen, Apps verbinden und in Produktion veröffentlichen.',
                          )
                        : preset === 'operator'
                          ? t(
                              'Developer access plus rollbacks, runtime logs and server metrics.',
                              'Entwicklungsrechte plus Rollbacks, Laufzeit-Logs und Servermetriken.',
                            )
                          : t(
                              'All profiles include status and build logs for the selected projects.',
                              'Alle Profile enthalten Status und Build-Logs der ausgewählten Projekte.',
                            )
                }
              >
                <option value="observer">{t('Observer · read only', 'Beobachter · nur lesen')}</option>
                <option value="developer">{t('Developer', 'Entwicklung')}</option>
                <option value="operator">{t('Operator', 'Betrieb')}</option>
                <option value="database">{t('Connect Supabase', 'Supabase verbinden')}</option>
                <option value="models">{t('Host AI models', 'KI-Modelle hosten')}</option>
                <option value="custom" disabled>
                  {t('Custom', 'Individuell')}
                </option>
              </SelectField>
              <details open={expert}>
                <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
                  {t('Customize permissions', 'Berechtigungen anpassen')}
                </summary>
                <div className="mt-4 grid gap-4">
                  {permissionGroups(t).map((group) => (
                    <FieldSet key={group.name} className="gap-1">
                      <FieldLegend variant="label">{group.name}</FieldLegend>
                      <div className="grid gap-1 sm:grid-cols-2">
                        {group.scopes.map((key) => (
                          <FieldLabel
                            key={key}
                            className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm font-normal hover:bg-muted"
                          >
                            <Checkbox
                              checked={permissions.includes(key)}
                              onCheckedChange={() => changePermission(key)}
                            />
                            <span className="min-w-0 flex-1">{labels[key]}</span>
                          </FieldLabel>
                        ))}
                      </div>
                    </FieldSet>
                  ))}
                </div>
              </details>
              {modelAccess &&
                (models.isLoading ? (
                  <Skeleton className="h-14" />
                ) : models.isError ? (
                  <Button type="button" variant="outline" onClick={() => void models.refetch()}>
                    {t('Retry loading models', 'Modelle erneut laden')}
                  </Button>
                ) : (
                  <ResourcePicker
                    title={t('Models', 'Modelle')}
                    resources={eligible}
                    selected={modelIds}
                    onChange={setModelIds}
                  />
                ))}
            </FieldGroup>
          )}
          {step === 2 && (
            <FieldGroup>
              <dl className="grid gap-3 rounded-lg border p-4 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">{t('Agent', 'Agent')}</dt>
                  <dd className="break-all font-medium">
                    {oauthRequest ? 'Codex' : name} · {days}{' '}
                    {days === '1' ? t('day', 'Tag') : t('days', 'Tage')}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('Resources', 'Ressourcen')}</dt>
                  <dd className="break-words">
                    {[
                      ...(allProjects
                        ? [t('All current and future projects', 'Alle aktuellen und zukünftigen Projekte')]
                        : []),
                      ...(allInstances
                        ? [
                            t(
                              'All current and future databases',
                              'Alle aktuellen und zukünftigen Datenbanken',
                            ),
                          ]
                        : []),
                      ...selected.map((row) =>
                        selected.some((other) => other.id !== row.id && other.name === row.name)
                          ? `${row.name} (${row.id.slice(-8)})`
                          : row.name,
                      ),
                    ].join(', ') || t('No existing resources', 'Keine bestehenden Ressourcen')}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('Permissions', 'Berechtigungen')}</dt>
                  <dd>
                    <ul className="mt-1 grid gap-1">
                      {[
                        labels['agent:read'],
                        ...permissionGroups(t).flatMap((group) =>
                          group.scopes.filter((key) => permissions.includes(key)).map((key) => labels[key]),
                        ),
                      ].map((label) => (
                        <li key={label}>{label}</li>
                      ))}
                    </ul>
                  </dd>
                </div>
              </dl>
            </FieldGroup>
          )}
          {step === finalStep && (
            <FieldGroup>
              <Alert>
                <ShieldCheck />
                <AlertDescription>
                  {oauthRequest
                    ? t(
                        'Codex will receive the selected access. Approve only a connection you started.',
                        'Codex erhält den ausgewählten Zugriff. Erteile nur einer von dir gestarteten Verbindung Zugriff.',
                      )
                    : t(
                        'Anyone with this token can use these permissions directly through the API. Only connect a device you control.',
                        'Wer diesen Token besitzt, kann diese Rechte direkt über die API nutzen. Verbinde nur eigene Geräte.',
                      )}
                </AlertDescription>
              </Alert>
              <Field
                type="password"
                autoComplete="current-password"
                label={t('Current administrator password', 'Aktuelles Admin-Passwort')}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={busy}
              />
            </FieldGroup>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter className="shrink-0 flex-row flex-wrap justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (step <= (oauthRequest ? 1 : 0)) close();
              else {
                setStep(step - 1);
                setError('');
                setPassword('');
              }
            }}
          >
            {step > (oauthRequest ? 1 : 0) ? t('Back', 'Zurück') : t('Cancel', 'Abbrechen')}
          </Button>
          <Button type="submit" disabled={!valid[step] || (step === finalStep && !password)} loading={busy}>
            {step < finalStep
              ? t('Continue', 'Weiter')
              : manual
                ? t('Create token', 'Token erstellen')
                : t('Grant access', 'Zugriff erteilen')}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
