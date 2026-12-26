import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, ChevronDown, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import { Button, ErrorState, PageIntro, Skeleton } from '../components/ui';
import { Card, CardHeader, CardTitle } from '../components/ui/card';
import { Badge } from '../components/ui/badge';
import { Progress } from '../components/ui/progress';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../components/ui/dropdown-menu';
import { cn } from '../lib/utils';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { setupProgress } from '../utils/setup';
import { SettingsPage } from './SettingsPage';
import { NewProjectPage } from './NewProjectPage';

export function SetupPage() {
  const { t } = useI18n();
  const { step } = useParams();
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: api.overview,
    refetchInterval: 10_000,
  });
  const cloudflare = useQuery({
    queryKey: ['cloudflare-settings'],
    queryFn: api.cloudflare,
    refetchInterval: 10_000,
  });
  const github = useQuery({
    queryKey: ['github-settings'],
    queryFn: api.github,
  });
  const refresh = () => {
    void overview.refetch();
    void cloudflare.refetch();
    void github.refetch();
  };
  const loading = overview.isFetching || cloudflare.isFetching || github.isFetching;
  const isDetail = step && ['cloudflare', 'protection', 'github', 'project'].includes(step);
  if (!isDetail && (overview.isPending || cloudflare.isPending))
    return (
      <Skeleton
        className="h-72"
        aria-label={t('Loading setup', 'Einrichtung wird geladen')}
      />
    );
  if (!isDetail && (!overview.data || !cloudflare.data))
    return (
      <ErrorState
        title={t(
          'Setup status unavailable',
          'Einrichtungsstatus nicht verfügbar',
        )}
        message={t(
          'Check your connection and load the current status again.',
          'Prüfe deine Verbindung und lade den aktuellen Status erneut.',
        )}
        action={
          <Button onClick={refresh}>
            {t('Try again', 'Erneut versuchen')}
          </Button>
        }
      />
    );
  const githubConnected = Boolean(github.data?.connected && github.data.installations.some(
    (installation) => !installation.suspendedAt,
  ));
  const state = overview.data && cloudflare.data ? setupProgress(
    overview.data,
    cloudflare.data,
    githubConnected,
  ) : null;
  const steps = [
    {
      id: 'server',
      title: t('Server and worker', 'Server und Worker'),
      done: state?.server,
      to: '/server',
      description: t(
        'The API is reachable. The worker must be online before deployments can run.',
        'Die API ist erreichbar. Der Worker muss für Deployments online sein.',
      ),
    },
    {
      id: 'cloudflare',
      title: t(
        'Connect Cloudflare & choose a domain',
        'Cloudflare verbinden & Domain wählen',
      ),
      done: state?.connection,
      to: '/setup/cloudflare',
      description: t(
        'Choose your panel domain. Shelter creates the tunnel and DNS record.',
        'Wähle die Panel-Domain. Shelter erstellt den Tunnel und den DNS-Eintrag.',
      ),
    },
    {
      id: 'protection',
      title: t('Protect your panel', 'Panel schützen'),
      done: state?.protection,
      to: '/setup/protection',
      description: t(
        'Configure Cloudflare Access for the exact panel hostname and confirm your review. Shelter does not inspect the policy automatically.',
        'Richte Cloudflare Access für den genauen Panel-Hostnamen ein und bestätige deine Prüfung. Shelter prüft die Richtlinie nicht automatisch.',
      ),
    },
    {
      id: 'github',
      title: t('Connect GitHub', 'GitHub verbinden'),
      done: githubConnected,
      to: '/setup/github',
      description: github.isError
        ? t('GitHub status is unavailable. You can still upload files or use a public Git URL.', 'Der GitHub-Status ist nicht verfügbar. Du kannst weiterhin Dateien hochladen oder eine öffentliche Git-URL nutzen.')
        : t('Grant access to selected repositories. You can also upload files or enter a public Git URL.', 'Gib ausgewählte Repositories frei. Du kannst auch Dateien hochladen oder eine öffentliche Git-URL angeben.'),
    },
    {
      id: 'project',
      title: t('Deploy your first project', 'Erstes Projekt deployen'),
      done: state?.deployed,
      to: '/setup/project',
      description: t(
        'Select your source. Shelter analyzes it and suggests build settings.',
        'Wähle deine Quelle. Shelter analysiert sie und schlägt Build-Einstellungen vor.',
      ),
    },
  ];
  const currentIndex = steps.findIndex((item) => item.id === step);
  const required = steps.filter((item) => item.id !== 'github');
  const next = required.find((item) => !item.done);
  const completed = required.filter((item) => item.done).length;
  const progressTitle = t(
    '{completed} of {total} required steps complete',
    '{completed} von {total} erforderlichen Schritten erledigt',
    { completed, total: required.length },
  );

  if (!isDetail) return (
    <div className="flex min-w-0 max-w-4xl flex-col gap-6">
      <PageIntro
        title={t('Setup guide', 'Einrichtung')}
        description={t('Set up your server and publish your first project. Your progress follows your current settings.', 'Richte deinen Server ein und veröffentliche das erste Projekt. Dein Fortschritt ergibt sich aus den aktuellen Einstellungen.')}
        actions={
          <Button variant="outline" loading={loading} onClick={refresh}>
            {!loading && <RefreshCw data-icon="inline-start" />}
            {t('Refresh status', 'Status aktualisieren')}
          </Button>
        }
      />
      {state?.complete && (
        <Alert role="status">
          <Check aria-hidden="true" />
          <AlertTitle>{t('Your Shelter is ready', 'Dein Shelter ist bereit')}</AlertTitle>
          <AlertDescription>
            {t('A project is running and you have confirmed the panel protection.', 'Ein Projekt läuft und du hast den Panel-Schutz bestätigt.')}{' '}
            <Link className="font-medium underline underline-offset-4" to="/dashboard">{t('Open dashboard', 'Dashboard öffnen')}</Link>
          </AlertDescription>
        </Alert>
      )}
      <Card className="gap-0 pb-0">
        <CardHeader className="gap-3 border-b">
          <CardTitle><h2>{progressTitle}</h2></CardTitle>
          <Progress value={100 * completed / required.length} aria-label={progressTitle} />
        </CardHeader>
        <ol className="divide-y">
          {steps.map((item, index) => (
            <li
              key={item.id}
              className={cn(
                'grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-3 px-(--card-spacing) py-5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-4',
                next === item && 'bg-muted/25',
              )}
            >
              <span className={cn(
                'grid size-7 place-items-center rounded-full border text-xs font-medium tabular-nums',
                item.done ? 'border-success/20 bg-success/10 text-success' : next === item ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground',
              )}>
                {item.done ? <><Check className="size-4" aria-hidden="true" /><span className="sr-only">{t('Complete', 'Abgeschlossen')}</span></> : index + 1}
              </span>
              <div className="min-w-0">
                <div className="flex min-h-7 flex-wrap items-center gap-2">
                  <h3 id={`setup-step-${item.id}`} className="font-semibold tracking-tight">{item.title}</h3>
                  {item.id === 'github' && <Badge variant="outline">{t('Optional', 'Optional')}</Badge>}
                  {next === item && <Badge variant="secondary">{t('Next step', 'Nächster Schritt')}</Badge>}
                </div>
                <p className="mt-1 max-w-prose text-sm leading-relaxed text-muted-foreground">{item.description}</p>
              </div>
              <Button asChild size="sm" variant={next === item ? 'default' : item.done ? 'ghost' : 'outline'} className="col-start-2 justify-self-start sm:col-start-3 sm:self-center">
                <Link to={item.to} aria-describedby={`setup-step-${item.id}`}>
                  <span>{item.done ? t('Review', 'Prüfen') : next === item ? t('Continue', 'Fortfahren') : t('Open', 'Öffnen')}</span>
                  <ArrowRight data-icon="inline-end" />
                </Link>
              </Button>
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <nav className="flex flex-wrap items-center justify-between gap-2" aria-label={t('Setup progress', 'Einrichtungsfortschritt')}>
        <Button asChild variant="ghost" size="sm">
          <Link to="/setup"><ArrowLeft data-icon="inline-start" />{t('Setup guide', 'Einrichtung')}</Link>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              {t('Step {step} of {total}', 'Schritt {step} von {total}', { step: currentIndex + 1, total: steps.length })}
              <ChevronDown data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
            {steps.map((item, index) => (
              <DropdownMenuItem key={item.id} asChild>
                <Link to={item.to} aria-current={index === currentIndex ? 'step' : undefined} className="aria-[current=step]:bg-muted">
                  <span className="tabular-nums text-muted-foreground">{index + 1}</span>
                  {item.title}
                  {item.done && <Check className="ml-auto" aria-label={t('Complete', 'Abgeschlossen')} />}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </nav>
      {(step === 'cloudflare' || step === 'protection') && (
        <>
          <SettingsPage key={step} section="cloudflare" protectionOnly={step === 'protection'} />
          <Button asChild className="self-end">
            <Link
              to={step === 'cloudflare' ? '/setup/protection' : '/setup/github'}
            >
              {t('Continue setup', 'Einrichtung fortsetzen')}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </>
      )}
      {step === 'github' && (
        <>
          <SettingsPage key="github" section="github" />
          <Button asChild className="self-end">
            <Link to="/setup/project">
              {githubConnected
                ? t('Choose first project', 'Erstes Projekt wählen')
                : t('Continue without GitHub', 'Ohne GitHub fortfahren')}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        </>
      )}
      {step === 'project' && <NewProjectPage />}
    </div>
  );
}
