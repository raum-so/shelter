import { TechnicalDetails } from '@/components/ExpertMode';
import { Help } from '@/components/Help';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Braces,
  Check,
  Clock3,
  Copy,
  ExternalLink,
  KeyRound,
  Plus,
  ShieldCheck,
  TerminalSquare,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/api/client';
import { NavigationGuard } from '@/components/NavigationGuard';
import { AgentConnections } from '@/components/settings/AgentConnections';
import { SettingsHeader } from '@/components/settings/SettingsHeader';
import { Button, ErrorState, Field, SelectField, Skeleton } from '@/components/ui';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty';
import { Separator } from '@/components/ui/separator';
import { useI18n } from '@/i18n';
import { copyText } from '@/lib/clipboard';
import type { ApiTokenSummary } from '@/types';
import { formatDate, formatRelative } from '@/utils/format';

interface TokenForm {
  name: string;
  access: 'read' | 'write' | 'domains';
  projectId: string;
  expiresInDays: string;
  currentPassword: string;
}

const emptyForm: TokenForm = {
  name: '',
  access: 'write',
  projectId: '',
  expiresInDays: '90',
  currentPassword: '',
};

function accessLabel(token: ApiTokenSummary, t: ReturnType<typeof useI18n>['t']) {
  if (token.scopes.includes('domains:write') && token.projectId) return t('Project domains', 'Projekt-Domains');
  return token.scopes.length === 1
    ? t('Read only', 'Nur lesen')
    : t('Deploy & manage', 'Deployen & verwalten');
}

export function ApiSettingsPage() {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState<TokenForm>(emptyForm);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ secret: string; token: ApiTokenSummary } | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  const tokens = useQuery({
    queryKey: ['api-tokens'],
    queryFn: api.apiTokens,
    staleTime: 15_000,
  });

  const personal = tokens.data?.filter(token => !token.scopes.includes('agent:read')) ?? [];
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects });
  const domainProjects = projects.data?.filter((project) => project.status !== 'deleting' && project.status !== 'deletion_failed');
  const invalidProject = form.access === 'domains' && (
    projects.isError || !domainProjects?.some((project) => project.id === form.projectId)
  );
  const canCreate = !creating && form.name.trim().length >= 2 && Boolean(form.currentPassword) && !invalidProject;
  const revokeToken = useMutation({
    mutationFn: api.revokeApiToken,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
      toast.success(t('Access token revoked', 'Zugriffstoken widerrufen'));
    },
    onError: (error) => toast.error(t('Token could not be revoked', 'Token konnte nicht widerrufen werden'), {
      description: error instanceof Error ? error.message : t('Please try again.', 'Bitte versuche es erneut.'),
    }),
  });

  useEffect(() => {
    if (!revealed && !creating) return;
    const preventUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventUnload);
    return () => window.removeEventListener('beforeunload', preventUnload);
  }, [revealed, creating]);

  const serverUrl = typeof window === 'undefined' ? 'https://shelter.example.com' : window.location.origin;
  const loginCommand = `shelter login --server ${serverUrl}`;

  const closeCreateDialog = () => {
    if (creating) return;
    setCreateOpen(false);
    setForm(emptyForm);
    setCreateError(null);
  };

  const createToken = async (event: FormEvent) => {
    event.preventDefault();
    if (!canCreate) return;
    setCreating(true);
    setCreateError(null);
    try {
      const result = await api.createApiToken({
        name: form.name.trim(),
        access: form.access,
        ...(form.access === 'domains' ? { projectId: form.projectId } : {}),
        expiresInDays: Number(form.expiresInDays),
        currentPassword: form.currentPassword,
      });
      setRevealed({ secret: result.secret, token: result.apiToken });
      setCopyState('idle');
      setCreateOpen(false);
      setForm(emptyForm);
      await queryClient.invalidateQueries({ queryKey: ['api-tokens'] });
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : t('The token could not be created.', 'Der Token konnte nicht erstellt werden.'));
    } finally {
      setCreating(false);
    }
  };

  const copySecret = async () => {
    if (!revealed) return;
    try {
      await copyText(revealed.secret);
      setCopyState('copied');
    } catch {
      setCopyState('error');
    }
  };

  const copyLoginCommand = async () => {
    try {
      await copyText(loginCommand);
      toast.success(t('Command copied', 'Befehl kopiert'));
    } catch {
      toast.error(t('Could not copy command', 'Befehl konnte nicht kopiert werden'));
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <NavigationGuard
        when={Boolean(revealed) || creating}
        locked
        title={t('Save your token first', 'Speichere zuerst deinen Token')}
        description={t(
          'This secret cannot be shown again. Copy it before leaving this page.',
          'Dieses Secret kann nicht erneut angezeigt werden. Kopiere es, bevor du diese Seite verlässt.',
        )}
        stayLabel={t('Return to token', 'Zurück zum Token')}
      />

      <SettingsHeader section="api" />

      <div className="grid max-w-6xl items-start gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="grid min-w-0 gap-6">
        <AgentConnections
          revoke={id => revokeToken.mutate(id)}
          revoking={revokeToken.isPending}
          reveal={(token, secret) => { setCopyState('idle'); setRevealed({ token, secret }); }}
        />
        <Card>
          <CardHeader className="gap-3 border-b">
            <div>
              <div className="flex items-center gap-1">
                <CardTitle>{t('Personal access tokens', 'Persönliche Zugriffstoken')}</CardTitle>
                <Help topic={t('Access tokens', 'Zugriffstoken')} text={t('A token works like a password for a program. Choose only the permissions it needs. Revoke it here if it is lost.', 'Ein Token ist wie ein Passwort für ein Programm. Gib nur die benötigten Rechte frei. Geht der Schlüssel verloren, widerrufe ihn hier.')} />
              </div>
              <CardDescription className="mt-1">
                {t(
                  'Give programs access for a limited time. The secret key is only shown once.',
                  'Gib Programmen für eine begrenzte Zeit Zugriff. Der geheime Schlüssel wird nur einmal angezeigt.',
                )}
              </CardDescription>
            </div>
            <CardAction>
              <Dialog open={createOpen} onOpenChange={(open) => open ? setCreateOpen(true) : closeCreateDialog()}>
                <DialogTrigger asChild>
                  <Button><Plus aria-hidden="true" /> {t('Create token', 'Token erstellen')}</Button>
                </DialogTrigger>
                <DialogContent className="sm:max-w-lg">
                  <form className="grid gap-5" onSubmit={createToken}>
                    <DialogHeader>
                      <DialogTitle>{t('Create access token', 'Zugriffstoken erstellen')}</DialogTitle>
                      <DialogDescription>
                        {t(
                          'Choose the minimum access your automation needs. You will confirm this action with your administrator password.',
                          'Wähle nur den Zugriff, den deine Automation benötigt. Bestätige die Aktion mit deinem Admin-Passwort.',
                        )}
                      </DialogDescription>
                    </DialogHeader>
                    <fieldset disabled={creating} className="grid min-w-0 gap-4">
                      <Field
                        label={t('Token name', 'Token-Name')}
                        name="tokenName"
                        value={form.name}
                        minLength={2}
                        required
                        maxLength={80}
                        autoFocus
                        placeholder={t('Production deploys', 'Produktions-Deployments')}
                        onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                        hint={t('Describe where this token will be used.', 'Beschreibe, wo dieser Token eingesetzt wird.')}
                        error={form.name && form.name.trim().length < 2 ? t('Use at least two characters.', 'Verwende mindestens zwei Zeichen.') : undefined}
                      />
                      <div className="grid gap-4 sm:grid-cols-2">
                        <SelectField
                          label={t('Access', 'Zugriff')}
                          value={form.access}
                          onChange={(event) => setForm((current) => ({ ...current, access: event.target.value as TokenForm['access'] }))}
                        >
                          <option value="read">{t('Read only', 'Nur lesen')}</option>
                          <option value="write">{t('Deploy & manage', 'Deployen & verwalten')}</option>
                          <option value="domains">{t('Project domains only', 'Nur Projekt-Domains')}</option>
                        </SelectField>
                        <SelectField
                          label={t('Expires after', 'Läuft ab nach')}
                          value={form.expiresInDays}
                          onChange={(event) => setForm((current) => ({ ...current, expiresInDays: event.target.value }))}
                        >
                          <option value="30">30 {t('days', 'Tagen')}</option>
                          <option value="90">90 {t('days', 'Tagen')}</option>
                          <option value="180">180 {t('days', 'Tagen')}</option>
                          <option value="365">365 {t('days', 'Tagen')}</option>
                        </SelectField>
                      </div>
                      {form.access === 'domains' && (
                        projects.isError ? (
                          <ErrorState
                            title={t('Projects unavailable', 'Projekte nicht verfügbar')}
                            action={<Button type="button" onClick={() => projects.refetch()}>{t('Retry', 'Erneut versuchen')}</Button>}
                          />
                        ) : (
                          <SelectField
                            label={t('Project', 'Projekt')}
                            value={form.projectId}
                            required
                            disabled={!domainProjects?.length}
                            onChange={event => setForm(current => ({ ...current, projectId: event.target.value }))}
                          >
                            <option value="">{projects.isPending ? t('Loading projects …', 'Projekte werden geladen …') : domainProjects?.length ? t('Choose a project', 'Projekt auswählen') : t('No available projects', 'Keine verfügbaren Projekte')}</option>
                            {domainProjects?.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                          </SelectField>
                        )
                      )}
                      <Field
                        label={t('Current administrator password', 'Aktuelles Admin-Passwort')}
                        name="currentPassword"
                        type="password"
                        autoComplete="current-password"
                        required
                        maxLength={1024}
                        value={form.currentPassword}
                        onChange={(event) => setForm((current) => ({ ...current, currentPassword: event.target.value }))}
                      />
                      {createError && (
                        <p role="alert" className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                          {createError}
                        </p>
                      )}
                    </fieldset>
                    <DialogFooter>
                      <Button type="button" variant="outline" onClick={closeCreateDialog} disabled={creating}>
                        {t('Cancel', 'Abbrechen')}
                      </Button>
                      <Button type="submit" loading={creating} disabled={!canCreate}>
                        {creating ? t('Creating …', 'Wird erstellt …') : t('Create token', 'Token erstellen')}
                      </Button>
                    </DialogFooter>
                  </form>
                </DialogContent>
              </Dialog>
            </CardAction>
          </CardHeader>

          {tokens.isLoading ? (
            <CardContent className="grid gap-3" role="status" aria-label={t('Loading access tokens', 'Zugriffstoken werden geladen')}>
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </CardContent>
          ) : tokens.isError ? (
            <CardContent>
              <ErrorState
                title={t('Access tokens unavailable', 'Zugriffstoken nicht verfügbar')}
                message={tokens.error instanceof Error ? tokens.error.message : undefined}
                action={<Button onClick={() => tokens.refetch()}>{t('Try again', 'Erneut versuchen')}</Button>}
              />
            </CardContent>
          ) : personal.length === 0 ? (
            <CardContent>
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon"><KeyRound /></EmptyMedia>
                  <EmptyTitle>{t('No access tokens yet', 'Noch keine Zugriffstoken')}</EmptyTitle>
                  <EmptyDescription>{t('Create one when you are ready to connect the CLI or an automation.', 'Erstelle einen Token, sobald du die CLI oder eine Automation verbinden möchtest.')}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            </CardContent>
          ) : (
            <div className="divide-y">
              {personal.map((token) => (
                <div key={token.id} className="grid gap-4 px-(--card-spacing) py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="truncate font-medium">{token.name}</strong>
                      <Badge variant="secondary">{accessLabel(token, t)}</Badge>
                      {token.projectId && <span className="truncate text-xs text-muted-foreground">{projects.data?.find((project) => project.id === token.projectId)?.name ?? token.projectId}</span>}
                    </div>
                    <code className="mt-1.5 block truncate font-mono text-xs text-muted-foreground">{token.displayHint}</code>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5" title={formatDate(token.expiresAt, locale)}>
                        <Clock3 className="size-3" aria-hidden="true" />
                        {Date.parse(token.expiresAt) <= Date.now()
                          ? t('Expired {time}', '{time} abgelaufen', { time: formatRelative(token.expiresAt, locale) })
                          : t('Expires {time}', 'Läuft {time} ab', { time: formatRelative(token.expiresAt, locale) })}
                      </span>
                      <span>
                        {token.lastUsedAt
                          ? t('Used {time}', '{time} verwendet', { time: formatRelative(token.lastUsedAt, locale) })
                          : t('Never used', 'Noch nie verwendet')}
                      </span>
                    </div>
                  </div>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="outline" size="sm" loading={revokeToken.isPending && revokeToken.variables === token.id} disabled={revokeToken.isPending} className="justify-self-start text-destructive hover:text-destructive sm:justify-self-end">
                        <Trash2 aria-hidden="true" /> {t('Revoke', 'Widerrufen')}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogMedia className="bg-destructive/10 text-destructive"><Trash2 /></AlertDialogMedia>
                        <AlertDialogTitle>{t('Revoke this token?', 'Diesen Token widerrufen?')}</AlertDialogTitle>
                        <AlertDialogDescription>
                          {t(
                            '“{name}” will stop working immediately. This cannot be undone.',
                            '„{name}“ funktioniert danach sofort nicht mehr. Dies kann nicht rückgängig gemacht werden.',
                            { name: token.name },
                          )}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t('Cancel', 'Abbrechen')}</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" onClick={() => revokeToken.mutate(token.id)}>
                          {t('Revoke token', 'Token widerrufen')}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              ))}
            </div>
          )}
        </Card>
        </div>

        <div className="grid min-w-0 gap-4">
          <TechnicalDetails title={t('Use the terminal and API', 'Terminal und API nutzen')}>
          <Card className="overflow-hidden">
            <CardHeader className="border-b">
              <div className="flex items-center gap-3">
                <span className="grid size-9 place-items-center rounded-lg border bg-background shadow-sm">
                  <TerminalSquare className="size-4" aria-hidden="true" />
                </span>
                <div>
                  <CardTitle>{t('Shelter CLI', 'Shelter CLI')}</CardTitle>
                  <CardDescription>{t('Connect this installation', 'Diese Installation verbinden')}</CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent className="grid gap-4">
              <div className="overflow-hidden rounded-lg border bg-terminal text-terminal-foreground">
                <div className="flex items-center justify-between border-b border-white/10 px-3 py-2 text-[11px] text-terminal-foreground/65">
                  <span className="inline-flex items-center gap-1.5"><Braces className="size-3" /> shell</span>
                  <button type="button" className="rounded p-1 transition-colors hover:bg-white/10 hover:text-white" onClick={copyLoginCommand} aria-label={t('Copy command', 'Befehl kopieren')}>
                    <Copy className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
                <pre className="p-3 font-mono text-xs leading-6 whitespace-pre-wrap wrap-anywhere"><code>{loginCommand}</code></pre>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">
                {t('The CLI asks for the token securely and keeps it out of your shell history.', 'Die CLI fragt den Token sicher ab und hält ihn aus deinem Shell-Verlauf heraus.')}
              </p>
              <Separator />
              <Button asChild variant="outline" className="justify-between">
                <a href="/api/openapi.json" target="_blank" rel="noreferrer">
                  {t('Open API specification', 'API-Spezifikation öffnen')} <ExternalLink aria-hidden="true" />
                </a>
              </Button>
            </CardContent>
          </Card>
          </TechnicalDetails>

          <Card size="sm">
            <CardContent className="flex items-start gap-3">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <p className="text-xs leading-5 text-muted-foreground">
                <strong className="font-medium text-foreground">{t('Safe by default.', 'Standardmäßig sicher.')}</strong>{' '}
                {t('Tokens expire automatically, can be revoked at any time, and are revoked when the administrator password changes.', 'Token laufen automatisch ab, können jederzeit widerrufen werden und werden bei einer Änderung des Admin-Passworts ungültig.')}
              </p>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={Boolean(revealed)} onOpenChange={() => undefined}>
        <DialogContent
          showCloseButton={false}
          className="sm:max-w-xl"
          onEscapeKeyDown={(event) => event.preventDefault()}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <div className="mb-1 grid size-10 place-items-center rounded-lg border bg-muted/30">
              <KeyRound className="size-4" aria-hidden="true" />
            </div>
            <DialogTitle>{t('Your new access token', 'Dein neuer Zugriffstoken')}</DialogTitle>
            <DialogDescription>
              {t(
                'Copy this token now. For your security, Shelter will never show it again.',
                'Kopiere diesen Token jetzt. Zu deiner Sicherheit zeigt Shelter ihn nie wieder an.',
              )}
            </DialogDescription>
          </DialogHeader>
          {revealed && (
            <div className="grid gap-3">
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="flex items-start gap-2">
                  <code className="min-w-0 flex-1 break-all font-mono text-xs leading-6 selection:bg-primary selection:text-primary-foreground">
                    {revealed.secret}
                  </code>
                  <Button type="button" variant="outline" size="icon-sm" onClick={copySecret} aria-label={t('Copy token', 'Token kopieren')}>
                    {copyState === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                  </Button>
                </div>
              </div>
              <p className={copyState === 'error' ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'} aria-live="polite">
                {copyState === 'copied'
                  ? t('Copied to clipboard.', 'In die Zwischenablage kopiert.')
                  : copyState === 'error'
                    ? t('Copy failed. Select the token and copy it manually.', 'Kopieren fehlgeschlagen. Markiere den Token und kopiere ihn manuell.')
                    : t('Store it in a password manager or your CI secret store.', 'Speichere ihn in einem Passwortmanager oder dem Secret Store deiner CI.')}
              </p>
            </div>
          )}
          <DialogFooter>
            <Button type="button" onClick={() => { setRevealed(null); setCopyState('idle'); }}>
              <Check aria-hidden="true" /> {t('I’ve saved the token', 'Token gespeichert')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
