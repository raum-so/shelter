import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ChartNoAxesCombined, Globe2, Settings2, ShieldCheck, Target, TriangleAlert } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { toast } from 'sonner';
import type { AnalyticsConfig, AnalyticsRange, DomainAnalytics } from '@/api/analytics';
import { api, ApiError } from '@/api/client';
import { ErrorState, Skeleton, StatusBadge } from '@/components/ui';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/i18n';
import type { Domain, Project } from '@/types';
import { AnalyticsDashboard } from './AnalyticsDashboard';
import { AnalyticsSettings } from './AnalyticsSettings';

function Introduction({ start }: { start: () => void }) {
  const { t } = useI18n();
  const reduced = useReducedMotion();
  return (
    <Card className="relative overflow-hidden">
      <CardHeader className="max-w-xl gap-3 md:max-w-[58%]">
        <ChartNoAxesCombined className="mb-2 size-6 text-success" aria-hidden="true" />
        <CardTitle>{t('Measure traffic and conversions', 'Seitenaufrufe und Ziele zählen')}</CardTitle>
        <CardDescription>{t(
          'See which pages people load and where traffic comes from. Count goals like /success without adding code.',
          'Zähle zum Beispiel, wie oft Besucher nach einer Bestellung die Bestätigungsseite erreichen. Du musst dafür keinen Code ändern.',
        )}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-5">
        <Button onClick={start}>{t('Set up web analytics', 'Webanalyse einrichten')}</Button>
        <p className="flex items-start gap-2 text-xs text-muted-foreground md:max-w-[55%]">
          <ShieldCheck className="size-4 shrink-0" />
          {t('Only totals on your server. No tracking cookies or visitor IDs.', 'Nur Summen auf deinem Server. Keine Tracking-Cookies oder Besucher-IDs.')}
        </p>
      </CardContent>
      <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 hidden w-[41%] overflow-hidden md:grid md:items-center">
        <div className="absolute inset-0 [background-image:radial-gradient(var(--input)_1px,transparent_1px)] [background-size:16px_16px] [mask-image:linear-gradient(to_right,transparent,black_50%)]" />
        <svg viewBox="0 0 360 200" className="relative w-full text-chart-3">
          <motion.path d="M0 166 L48 150 82 158 130 100 164 112 210 68 247 80 298 34 365 57" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinejoin="round" initial={reduced ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.65 }} />
          <circle cx="210" cy="68" r="13" fill="currentColor" opacity=".12" />
          <circle cx="210" cy="68" r="5" fill="currentColor" stroke="var(--card)" strokeWidth="2" />
        </svg>
        <span className="absolute top-1/2 left-1/2 flex items-center gap-2 rounded-lg border bg-card px-3 py-2 font-mono text-xs shadow-sm">
          <Target className="size-4 text-chart-5" />/success
        </span>
      </div>
    </Card>
  );
}

type Editor = { mode: 'setup' | 'manage' | 'goal'; generation: string; config: AnalyticsConfig };

function DomainPanel({ projectId, domain, selector }: {
  projectId: string; domain: Domain; selector: React.ReactNode;
}) {
  const { t, locale } = useI18n();
  const [range, setRange] = useState<AnalyticsRange>('7d');
  const [editor, setEditor] = useState<Editor | null>(null);
  const queryClient = useQueryClient();
  const prefix = ['analytics', projectId, domain.id];
  const query = useQuery({
    queryKey: [...prefix, range, domain.passwordProtectionEnabled, domain.redirectToDomainId],
    queryFn: async ({ signal }) => ({ ...await api.projectAnalytics(projectId, domain.id, range, signal), range }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    retry: 1,
    gcTime: 0,
  });
  const data = query.data;
  const report = data?.report;
  const redirected = Boolean(domain.redirectToDomainId);
  const readOnly = redirected || Boolean(domain.passwordProtectionEnabled);
  const active = !readOnly && data?.config.enabled;
  const last = report?.lastSampleAt;
  const stale = Boolean(active && data && report && data.now - (last ?? report.changedAt ?? data.now) > 90_000);
  const open = (mode: Editor['mode'], current: DomainAnalytics) =>
    setEditor({ mode, config: current.config, generation: current.generation });

  async function save(next?: AnalyticsConfig) {
    if (!editor) return;
    try {
      if (next) await api.saveAnalytics(projectId, domain.id, editor.generation, next);
      else await api.clearAnalytics(projectId, domain.id, editor.generation);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        void queryClient.invalidateQueries({ queryKey: prefix });
        throw new Error(t('The domain or settings changed. Close this dialog and try again.',
          'Domain oder Einstellungen haben sich geändert. Schließe den Dialog und versuche es erneut.'));
      }
      throw new Error(next
        ? t('Could not save your settings. Check your rules and try again.', 'Speichern fehlgeschlagen. Prüfe die Regeln und versuche es erneut.')
        : t('Could not clear the statistics. Please try again.', 'Die Statistik ließ sich nicht löschen. Versuche es erneut.'));
    }
    await queryClient.invalidateQueries({ queryKey: prefix });
    setEditor(null);
    toast.success(next ? t('Analytics settings saved', 'Webanalyse gespeichert') : t('Analytics data cleared', 'Statistik gelöscht'));
  }

  return (
    <section aria-busy={query.isPlaceholderData} className="grid min-w-0 gap-5 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {selector}
          {report && !query.isError && <StatusBadge status={!active ? 'stopped' : stale ? 'warning' : last ? 'live' : 'pending'}
            label={!active ? t('Paused', 'Pausiert') : stale ? t('Delayed', 'Verzögert') : last ? t('Active', 'Aktiv') : t('Starting', 'Startet')} />}
        </div>
        {report && data && <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Tabs value={range} onValueChange={value => setRange(value as AnalyticsRange)}>
            <TabsList aria-label={t('Period', 'Zeitraum')}>
              <TabsTrigger value="24h">{t('24h', '24 Std.')}</TabsTrigger>
              <TabsTrigger value="7d">{t('7 days', '7 Tage')}</TabsTrigger>
              <TabsTrigger value="30d">{t('30 days', '30 Tage')}</TabsTrigger>
            </TabsList>
          </Tabs>
          <Button size="icon" variant="outline" aria-label={t('Analytics settings', 'Webanalyse verwalten')}
            title={t('Analytics settings', 'Webanalyse verwalten')} onClick={() => open('manage', data)}>
            <Settings2 />
          </Button>
        </div>}
      </div>
      {query.isError && <ErrorState title={t('Analytics unavailable', 'Webanalyse nicht verfügbar')}
        message={t('Check the domain and your connection.', 'Prüfe die Domain und deine Verbindung.')}
        action={<Button variant="outline" onClick={() => void query.refetch()}>{t('Try again', 'Erneut versuchen')}</Button>} />}
      {query.isPending && <div className="grid gap-5" role="status" aria-label={t('Loading analytics', 'Webanalyse wird geladen')}>
        <Skeleton className="h-80" /><Skeleton className="h-40" />
      </div>}
      {data && !query.isError && (
        !report && readOnly ? <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><ShieldCheck /></EmptyMedia>
            <EmptyTitle>{redirected ? t('Redirect enabled', 'Weiterleitung aktiv') : t('Password protection is active', 'Passwortschutz ist aktiv')}</EmptyTitle>
            <EmptyDescription>{redirected ? t('Choose the primary domain to measure requests arriving there.',
              'Wähle die Hauptdomain, um dort ankommende Abrufe zu messen.') : t('Shelter excludes password-protected domains from web analytics.',
              'Shelter schließt passwortgeschützte Domains von der Webanalyse aus.')}</EmptyDescription>
          </EmptyHeader>
        </Empty> : !report ? <Introduction start={() => open('setup', data)} /> : <>
          {stale && <Alert>
            <TriangleAlert className="text-warning" />
            <AlertTitle>{t('No recent measurements', 'Aktuelle Messwerte fehlen')}</AlertTitle>
            <AlertDescription>{t('Check the build service and the installed routing configuration. Missing intervals are left blank.',
              'Prüfe den Build-Dienst und die installierte Routing-Konfiguration. Fehlende Zeiträume bleiben leer.')}</AlertDescription>
          </Alert>}
          {redirected && <Alert><Globe2 /><AlertDescription>{t('Forwarding pauses analytics here. Open the primary domain for new measurements.',
            'Die Weiterleitung pausiert hier die Webanalyse. Neue Abrufe kannst du auf der Hauptdomain messen.')}</AlertDescription></Alert>}
          <AnalyticsDashboard projectId={projectId} report={report} discovery={data.config.discovery} paused={!active} readOnly={readOnly} range={data.range}
            onAdd={() => open('goal', data)} onSettings={() => open('manage', data)} />
          {last && <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Activity className="size-3.5" />{t('Last measurement', 'Letzte Messung')} · {new Date(last).toLocaleString(locale)}
          </p>}
        </>
      )}
      {editor && <AnalyticsSettings mode={editor.mode} config={editor.config} hostname={domain.hostname} readOnly={readOnly}
        onClose={() => setEditor(null)} onSave={save} onReset={() => save()} />}
    </section>
  );
}

export function ProjectAnalyticsTab({ project, onOpenDomains }: { project: Project; onOpenDomains: () => void }) {
  const { t } = useI18n();
  const [domainId, setDomainId] = useState('');
  const domains = project.domains?.filter(d => d.status === 'active') ?? [];
  const domain = domains.find(d => d.id === domainId) ?? domains.find(d => !d.passwordProtectionEnabled && !d.redirectToDomainId) ?? domains[0];
  if (!domain || !project.activeDeploymentId || project.deletionStatus) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Globe2 /></EmptyMedia>
          <EmptyTitle>{t('Web analytics needs a public website', 'Für die Webanalyse brauchst du eine öffentliche Website')}</EmptyTitle>
          <EmptyDescription>{t('Deploy your site and connect an active domain without password protection.',
            'Deploye deine Website und verbinde eine aktive Domain ohne Passwortschutz.')}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent><Button variant="outline" onClick={onOpenDomains}>{t('Manage domains', 'Domains verwalten')}</Button></EmptyContent>
      </Empty>
    );
  }
  return <DomainPanel key={JSON.stringify([domain.id, domain.passwordProtectionEnabled, domain.redirectToDomainId])} projectId={project.id} domain={domain} selector={
    domains.length === 1
      ? <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold tracking-tight"><Globe2 className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate" title={domain.hostname}>{domain.hostname}</span></h2>
      : <NativeSelect className="max-w-full" value={domain.id} aria-label={t('Domain', 'Domain')} onChange={event => setDomainId(event.target.value)}>
          {domains.map(site => <NativeSelectOption value={site.id} key={site.id}>{site.hostname}</NativeSelectOption>)}
        </NativeSelect>
  } />;
}
