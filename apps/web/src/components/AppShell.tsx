import { ExpertModeProvider } from './ExpertMode';
import { BrandFooter } from './BrandFooter';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  ListChecks,
  Search,
  FolderKanban,
  Gauge,
  House,
  Menu,
  Plus,
  Server,
  Settings2,
} from 'lucide-react';
import { Fragment, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { api } from '../api/client';
import type { Session } from '../types';
import { WorkspaceSearch, focusWorkspaceContent } from './WorkspaceSearch';
import { Brand } from './Brand';
import { WorkspaceIcon } from './WorkspaceIcon';
import { ProjectMark } from './ProjectMark';
import { ProjectPins, pinnedProjects } from './ProjectPin';
import { LanguageToggle } from './LanguageToggle';
import { ThemeToggle } from './ThemeToggle';
import { Button, Skeleton } from './ui';
import { Badge } from './ui/badge';
import { settingsDestinations } from './settings/sections';
import { AccountMenu } from './AccountMenu';
import { Separator } from './ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from './ui/sheet';
import { cn } from '@/lib/utils';
import { BRAND_NAME } from '@/lib/brand';
import { useI18n } from '@/i18n';

function RouteFallback() {
  const { t } = useI18n();
  return (
    <div className="grid gap-6" aria-label={t('Loading page', 'Seite wird geladen')} role="status">
      <div className="flex flex-col gap-3 border-b pb-7">
        <Skeleton className="h-5 w-28" />
        <Skeleton className="h-11 w-full max-w-md" />
        <Skeleton className="h-5 w-full max-w-xl" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Skeleton className="h-44" />
        <Skeleton className="h-44" />
        <Skeleton className="h-44" />
      </div>
    </div>
  );
}

export function AppShell({ session }: { session: Session }) {
  const { t } = useI18n();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const mobileNavFirstRef = useRef<HTMLAnchorElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const navigation = useMemo(() => [
    { to: '/dashboard', label: t('Home', 'Startseite'), icon: House, symbol: 'home', end: true },
    { to: '/projects', label: t('Projects', 'Projekte'), icon: FolderKanban, symbol: 'projects', end: false },
    { to: '/services', label: t('Services', 'Dienste'), icon: Server, symbol: 'services', end: false,
      keywords: 'Supabase Postgres Datenbank Database Studio', detail: t('Databases & AI', 'Datenbanken & KI') },
    { to: '/server', label: t('Server', 'Server'), icon: Gauge, symbol: 'server', end: true },
    { to: '/setup', label: t('Setup guide', 'Einrichtung'), icon: ListChecks, symbol: 'setup', end: false },
    { to: '/settings', label: t('Settings', 'Einstellungen'), icon: Settings2, symbol: 'settings', end: false, keywords: 'Expertenmodus Expert mode Anfänger Einfache Ansicht' },
  ] as const, [t]);
  const settings = settingsDestinations(t);
  const searchLabel = t('Quick search', 'Schnellsuche');
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : t('Ctrl K', 'Strg K');
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: api.overview,
    staleTime: 20_000,
    refetchInterval: 30_000,
  });
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const page = navigation.find(item => item.to === path);
  function routeTitle() {
    if (path === '/') return t('Dashboard', 'Dashboard');
    if (path === '/server') return t('Server details', 'Serverdetails');
    if (page) return page.label;
    const section = settings.find(item => item.to === path);
    if (section) return section.label;
    if (path === '/services/models/new') return t('New AI model', 'Neues KI-Modell');
    if (/^\/services\/models\/[^/]+\/update$/.test(path)) return t('Update AI model', 'KI-Modell aktualisieren');
    if (/^\/services\/models\/[^/]+$/.test(path)) return t('AI model', 'KI-Modell');
    if (/^\/services\/[^/]+$/.test(path)) return t('Supabase service', 'Supabase-Dienst');
    if (/^\/studio\/[^/]+\/launch$/.test(path)) return 'Supabase Studio';
    if (path === '/projects/new') return t('New project', 'Neues Projekt');
    if (/^\/projects\/[^/]+(?:\/upload|\/deployments\/[^/]+)?$/.test(path)) return null;
    if (/^\/setup\/[^/]+$/.test(path)) return t('Setup guide', 'Einrichtung');
    return t('Page not found', 'Seite nicht gefunden');
  }
  const title = routeTitle();
  useEffect(() => {
    if (title) document.title = `${title} · ${BRAND_NAME}`;
  }, [title]);

  useEffect(() => {
    setMenuOpen(false);
    setSearchOpen(false);
    window.scrollTo({ top: 0, behavior: 'instant' });
    const frame = window.requestAnimationFrame(() => {
      if (!document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        focusWorkspaceContent();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [location.pathname]);

  const workerOnline = overview.data?.system?.workerOnline;
  const pinned = pinnedProjects(overview.data);
  const nodeStatus = overview.isLoading
    ? { label: t('Checking status', 'Status wird geprüft'), detail: t('Server details', 'Serverdetails'), dot: 'bg-warning' }
    : overview.isError || workerOnline == null
      ? { label: t('Status unknown', 'Status unbekannt'), detail: t('Check server', 'Server prüfen'), dot: 'bg-muted-foreground' }
      : workerOnline
        ? { label: t('Ready to publish', 'Bereit zum Veröffentlichen'), detail: t('Server details', 'Serverdetails'), dot: 'bg-success' }
        : { label: t('Builds paused', 'Veröffentlichung pausiert'), detail: t('Action required', 'Eingriff erforderlich'), dot: 'bg-destructive' };

  const renderSidebarContent = (mobile = false) => (
    <div className="workspace-sidebar flex h-full min-h-full flex-col overflow-y-auto text-sidebar-foreground">
      <div className="flex h-20 shrink-0 items-center pr-12 pl-6">
        <Brand inverse />
      </div>

      {!mobile && (
        <div className="shrink-0 px-4 pt-1 pb-3">
          <Button variant="outline" aria-haspopup="dialog" aria-keyshortcuts="Meta+k Control+k" title={searchLabel}
            className="w-full justify-start gap-2 border-border bg-background px-2.5 text-[13px] font-normal text-muted-foreground shadow-none"
            onClick={() => setSearchOpen(true)}>
            <Search data-icon="inline-start" aria-hidden="true" />
            {t('Search…', 'Suchen…')}
            <kbd aria-hidden="true" className="ml-auto rounded border bg-muted/50 px-1.5 font-mono text-[11px] leading-5">{shortcut}</kbd>
          </Button>
        </div>
      )}

      <nav className="grid shrink-0 grid-cols-1 gap-0.5 px-4 py-1" aria-label={t('Main navigation', 'Hauptnavigation')}>
        {navigation.map(({ to, label: itemLabel, symbol, end }) => (
          <Fragment key={to}>
            {to === '/setup' && <span className="workspace-section-label mt-5">{t('Administration', 'Verwaltung')}</span>}
            <div className="relative min-w-0">
              <NavLink
                to={to}
                end={end}
                ref={mobile && to === '/dashboard' ? mobileNavFirstRef : undefined}
                onClick={() => mobile && setMenuOpen(false)}
                className={cn('workspace-nav-link', to === '/projects' && 'pr-10')}
              >
                <WorkspaceIcon name={symbol} className="size-[1.35rem]" />
                <span className="min-w-0 flex-1 truncate">{itemLabel}</span>
                {to === '/projects' && overview.data && (
                  <Badge variant="secondary" className="rounded-md bg-foreground/5 text-[11px] text-inherit tabular-nums">{overview.data.stats?.projects ?? overview.data.projects?.length ?? 0}</Badge>
                )}
              </NavLink>
              {to === '/projects' && <Button asChild size="icon-sm" variant="ghost" className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:bg-sidebar-accent">
                <NavLink to="/projects/new" aria-label={t('New project', 'Neues Projekt')} title={t('New project', 'Neues Projekt')} onClick={() => mobile && setMenuOpen(false)}>
                  <Plus aria-hidden="true" />
                </NavLink>
              </Button>}
            </div>
          </Fragment>
        ))}
        {pinned.length > 0 && <>
          <span className="workspace-section-label mt-5">{t('Pinned', 'Angeheftet')}</span>
          {pinned.slice(0, 5).map(project => (
            <NavLink key={project.id} to={`/projects/${encodeURIComponent(project.id)}`}
              aria-label={t('Pinned project {name}', 'Angeheftetes Projekt {name}', { name: project.name })}
              title={project.name} className="workspace-nav-link" onClick={() => mobile && setMenuOpen(false)}>
              <ProjectMark id={project.id} className="size-[1.35rem] rounded-md" />
              <span className="truncate">{project.name}</span>
            </NavLink>
          ))}
          {pinned.length > 5 && <NavLink to="/projects?filter=pinned" className="workspace-nav-link text-sm" onClick={() => mobile && setMenuOpen(false)}>
            {t('All pinned projects', 'Alle angehefteten Projekte')} <ArrowUpRight aria-hidden="true" className="size-4" />
          </NavLink>}
        </>}
      </nav>

      <div className="mt-auto shrink-0 px-4 pt-6 pb-4">
        <NavLink to="/server" onClick={() => mobile && setMenuOpen(false)} className="workspace-node mb-4 flex min-h-14 items-center gap-3 px-3 py-2.5 text-xs outline-none transition-colors hover:border-input focus-visible:ring-2 focus-visible:ring-sidebar-ring" title={t('Open server metrics', 'Servermetriken öffnen')}>
          <span className={cn('ml-1 size-2 shrink-0 rounded-full ring-4', nodeStatus.dot, workerOnline && !overview.isError ? 'ring-success/10' : 'ring-muted')} aria-hidden="true" />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="font-medium">{nodeStatus.label}</span>
            <span className="text-muted-foreground">{nodeStatus.detail}</span>
          </span>
          <ArrowUpRight className="size-4 text-muted-foreground" aria-hidden="true" />
        </NavLink>
        <Separator className="mb-3 bg-sidebar-border" />
        <div className="flex items-center gap-1 px-0.5 py-1">
          <AccountMenu user={session.user} onNavigate={() => mobile && setMenuOpen(false)} />
        </div>
        <div className="mt-2 flex items-center justify-between px-1">
            <span className="text-xs text-muted-foreground">{t('Preferences', 'Darstellung')}</span>
            <div className="flex items-center gap-1">
              <LanguageToggle side="top" variant="ghost" className="size-8 text-muted-foreground" />
              <ThemeToggle side="top" variant="ghost" className="size-8 text-muted-foreground" />
            </div>
          </div>
      </div>
    </div>
  );

  return (
    <div className="workspace-shell min-h-svh">
      <a
        className="fixed top-3 left-3 z-[100] -translate-y-20 rounded-lg bg-foreground px-4 py-2 text-sm font-semibold text-background shadow-lg transition-transform focus:translate-y-0"
        href="#main-content"
      >
        {t('Skip to content', 'Zum Inhalt springen')}
      </a>

      <aside className="fixed inset-y-0 left-0 z-40 hidden w-60 border-r border-sidebar-border lg:block">
        {renderSidebarContent()}
      </aside>

      <header className="top-0 z-40 flex h-15 items-center justify-between border-b border-border/60 bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:hidden">
        <Brand />
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon" aria-label={searchLabel} aria-haspopup="dialog" onClick={() => setSearchOpen(true)}><Search aria-hidden="true" /></Button>
          <ThemeToggle variant="ghost" />
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label={t('Open navigation', 'Navigation öffnen')}>
                <Menu aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent
              side="left"
              className="w-[min(88vw,17rem)] gap-0 overflow-hidden border-sidebar-border bg-sidebar p-0 [&_[data-slot=sheet-close]]:z-10 [&_[data-slot=sheet-close]]:text-muted-foreground [&_[data-slot=sheet-close]]:hover:bg-sidebar-accent [&_[data-slot=sheet-close]]:hover:text-sidebar-accent-foreground"
              showCloseButton
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                window.requestAnimationFrame(() => mobileNavFirstRef.current?.focus());
              }}
            >
              <SheetHeader className="sr-only">
                <SheetTitle>Navigation</SheetTitle>
                <SheetDescription>{t(`${BRAND_NAME} main navigation`, `${BRAND_NAME} Hauptnavigation`)}</SheetDescription>
              </SheetHeader>
              {renderSidebarContent(true)}
            </SheetContent>
          </Sheet>
        </div>
      </header>

      <WorkspaceSearch open={searchOpen} onOpenChange={setSearchOpen} projects={overview.data?.projects ?? []}
        pages={[
          ...navigation,
          { to: '/projects/new', label: t('New project', 'Neues Projekt'), icon: Plus, symbol: 'launch' },
          { to: '/services/models/new', label: t('Add AI model', 'KI-Modell hinzufügen'), icon: Server, symbol: 'model',
            detail: 'Hugging Face', keywords: 'HuggingFace Laya GGUF', searchOnly: true },
          { to: '/settings/api#codex', label: 'Codex & MCP', icon: Settings2, symbol: 'model',
            detail: t('Install plugin', 'Plugin installieren'), keywords: 'KI-Agenten AI agents', searchOnly: true },
        ]} settings={settings} />
      <main
        id="main-content"
        tabIndex={-1}
        className="workspace-main min-h-[calc(100svh-3.75rem)] px-5 pt-6 outline-none sm:px-8 sm:pt-8 lg:ml-60 lg:min-h-svh lg:px-10 lg:py-11 xl:px-16 xl:py-14"
      >
        <div className="workspace-panel mx-auto w-full max-w-[72rem]">
          <Suspense fallback={<RouteFallback />}>
            <ProjectPins.Provider value={overview.data?.pinnedProjectIds}>
              <ExpertModeProvider key={session.user?.id} userId={session.user?.id}>
                <Outlet context={session} />
              </ExpertModeProvider>
            </ProjectPins.Provider>
          </Suspense>
          <BrandFooter />
        </div>
      </main>
      <nav className="workspace-dock lg:hidden" aria-label={t('Quick navigation', 'Schnellnavigation')}>
        {navigation.slice(0, 4).map(({ icon: Icon, label: pageLabel, to, end }, index) => {
          const label = index === 0 ? t('Home', 'Start') : pageLabel;
          return <Fragment key={to}>
            {index === 2 && <Button asChild size="icon-lg" className="mx-auto w-13 rounded-2xl">
              <NavLink to="/projects/new" aria-label={t('Create new project', 'Neues Projekt anlegen')}>
                <Plus className="size-6" aria-hidden="true" />
              </NavLink>
            </Button>}
            <NavLink to={to} end={end} className="dock-link" aria-label={t('Show {label}', '{label} anzeigen', { label })}>
              <Icon className="size-[1.3rem]" strokeWidth={1.7} aria-hidden="true" />
              {label}
            </NavLink>
          </Fragment>;
        })}
      </nav>
    </div>
  );
}
