import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Copy, Download, Link2, Plug, TerminalSquare } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/api/client';
import { copyText } from '@/lib/clipboard';
import { Button, Skeleton } from '@/components/ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { useI18n } from '@/i18n';
import type { AgentScope, ApiTokenSummary } from '@/types';
import { formatRelative } from '@/utils/format';
import { AgentGrant, grantLabels } from './AgentGrant';

const installCommands = 'codex plugin marketplace add .\ncodex plugin add shelter@shelter-tools';

interface Props {
  reveal: (token: ApiTokenSummary, secret: string) => void;
  revoke: (id: string) => void;
  revoking: boolean;
}

export function AgentConnections({ reveal, revoke, revoking }: Props) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(params.get('agent') === 'pair');
  const tokens = useQuery({ queryKey: ['api-tokens'], queryFn: api.apiTokens, staleTime: 15_000 });
  const agents = tokens.data?.filter(token => token.scopes.includes('agent:read')) ?? [];
  const labels = grantLabels(t);
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.projects, enabled: agents.some(row => row.projectIds?.length) });
  const databases = useQuery({
    queryKey: ['supabase-instances'], queryFn: api.supabaseInstances, enabled: agents.some(row => row.instanceIds?.length),
  });
  const resources = new Map([...(projects.data ?? []), ...(databases.data?.instances ?? [])].map(row => [row.id, row.name]));
  const copyInstall = async () => {
    try {
      await copyText(installCommands);
      toast.success(t('Commands copied', 'Befehle kopiert'));
    } catch {
      toast.error(t('Could not copy commands', 'Befehle konnten nicht kopiert werden'));
    }
  };
  const close = () => {
    setOpen(false);
    if (params.has('agent')) {
      const next = new URLSearchParams(params);
      next.delete('agent');
      setParams(next, { replace: true });
    }
  };

  return <Card>
    <CardHeader>
      <CardTitle>{t('AI agents', 'KI-Agenten')}</CardTitle>
      <CardDescription>
        {t('Connect Codex or another MCP client to selected projects and databases.',
          'Verbinde Codex oder einen anderen MCP-Client mit ausgewählten Projekten und Datenbanken.')}
      </CardDescription>
      <CardAction className="mt-3 sm:mt-0">
        <Dialog open={open} onOpenChange={value => value ? setOpen(true) : close()}>
          <DialogTrigger asChild>
            <Button><Link2 data-icon="inline-start" />{t('Connect agent', 'Agent verbinden')}</Button>
          </DialogTrigger>
          {open && <AgentGrant close={close} reveal={reveal} />}
        </Dialog>
      </CardAction>
    </CardHeader>
    <CardContent className="grid gap-4">
      <details className="group/install rounded-lg border">
        <summary className="flex cursor-pointer items-center gap-2 rounded-lg bg-muted/40 px-4 py-3 font-medium focus-visible:ring-2 focus-visible:ring-ring">
          <TerminalSquare className="size-4" aria-hidden="true" />
          {t('Install the Codex plugin', 'Codex-Plugin installieren')}
          <span aria-hidden="true" className="ms-auto font-mono group-open/install:hidden">+</span>
          <span aria-hidden="true" className="ms-auto hidden font-mono group-open/install:block">−</span>
        </summary>
        <div className="grid min-w-0 grid-cols-1 gap-3 p-4 text-sm">
          <p>{t('Use Node.js 24 or newer. Unzip the marketplace and run these commands inside the extracted folder.',
            'Verwende Node.js ab Version 24. Entpacke den Marketplace und führe diese Befehle im entpackten Ordner aus.')}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild>
              <a href="/api/settings/agents/plugin" download="shelter-codex.zip"><Download data-icon="inline-start" />{t('Download plugin', 'Plugin herunterladen')}</a>
            </Button>
            <Button variant="ghost" size="sm" onClick={copyInstall}>
              <Copy data-icon="inline-start" />{t('Copy commands', 'Befehle kopieren')}
            </Button>
          </div>
          <pre className="overflow-x-auto rounded-lg bg-terminal p-3 font-mono text-xs leading-6 text-terminal-foreground">
            <code>{installCommands}</code>
          </pre>
          <p>{t('Ask Codex to connect Shelter in a new chat. Use an existing agent token in the hidden desktop prompt or enter the pairing code here.',
            'Bitte Codex in einem neuen Chat, Shelter zu verbinden. Nutze einen vorhandenen Agenten-Token im verdeckten Eingabefeld auf deinem Desktop oder gib den Kopplungscode hier ein.')}</p>
          <a className="justify-self-start text-sm underline underline-offset-4" href="https://github.com/raum-so/shelter/blob/dev/docs/CODEX.md"
            target="_blank" rel="noreferrer">{t('MCP setup and permissions', 'MCP-Einrichtung und Berechtigungen')}</a>
        </div>
      </details>
      {tokens.isLoading ? <Skeleton className="h-14" /> : tokens.isError ? <Alert variant="destructive">
        <AlertDescription>{t('Agents unavailable.', 'Agenten nicht verfügbar.')}
          <Button variant="outline" onClick={() => tokens.refetch()}>{t('Retry', 'Erneut versuchen')}</Button>
        </AlertDescription>
      </Alert> : agents.length === 0 ? <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Plug className="size-4" aria-hidden="true" />{t('No agents connected', 'Keine Agenten verbunden')}
      </div> : <ul className="divide-y">
        {agents.map(token => <li key={token.id} className="flex flex-wrap items-start gap-3 py-4 first:pt-0 last:pb-0">
          <div className="grid min-w-0 flex-1 gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="truncate font-medium">{token.name}</strong>
              <Badge variant="secondary">{token.projectIds?.length === 1
                ? t('1 project', '1 Projekt') : t('{n} projects', '{n} Projekte', { n: token.projectIds?.length ?? 0 })}</Badge>
              {Boolean(token.instanceIds?.length) && <Badge variant="outline">{token.instanceIds?.length === 1
                ? t('1 database', '1 Datenbank') : t('{n} databases', '{n} Datenbanken', { n: token.instanceIds!.length })}</Badge>}
            </div>
            <span className="text-xs text-muted-foreground">
              {token.lastUsedAt ? t('Used {time}', '{time} verwendet', { time: formatRelative(token.lastUsedAt) }) : t('Never used', 'Noch nie verwendet')}
              {' · '}{t('Expires {time}', 'Läuft {time} ab', { time: formatRelative(token.expiresAt) })}
            </span>
            <details className="mt-1 text-xs">
              <summary className="cursor-pointer rounded-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">{t('View access', 'Zugriff anzeigen')}</summary>
              <p className="my-2 leading-5">{token.scopes.map(scope => labels[scope as AgentScope] ?? scope).join(' · ')}</p>
              <ul className="grid gap-1">
                {[...token.projectIds ?? [], ...token.instanceIds ?? []].map(id => (
                  <li key={id} className="break-words">{resources.get(id) ?? id} <code className="text-muted-foreground">{resources.has(id) && id.slice(-8)}</code></li>
                ))}
              </ul>
              <p className="mt-2 text-muted-foreground">{t('Agent ID', 'Agenten-ID')} <code>{token.id.slice(-8)}</code></p>
            </details>
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="outline" size="sm" disabled={revoking}>{t('Revoke', 'Widerrufen')}</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t('Revoke agent access?', 'Agentenzugriff widerrufen?')}</AlertDialogTitle>
                <AlertDialogDescription>{t('“{name}” will lose access immediately. Already queued jobs keep running.',
                  '„{name}“ verliert sofort den Zugriff. Bereits gestartete Aufträge laufen weiter.', { name: token.name })}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t('Cancel', 'Abbrechen')}</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => revoke(token.id)}>{t('Revoke access', 'Zugriff widerrufen')}</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </li>)}
      </ul>}
    </CardContent>
  </Card>;
}
