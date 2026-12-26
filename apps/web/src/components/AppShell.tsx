import { BrandFooter } from './BrandFooter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  ListChecks,
  ChevronUp,
  Search,
  FolderKanban,
  Gauge,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Server,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import { Fragment, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from '../api/client';
import type { Session } from '../types';
import { userInitials, userLabel } from '../utils/format';
import { WorkspaceSearch } from './WorkspaceSearch';
import { Brand } from './Brand';
import { LanguageToggle } from './LanguageToggle';
import { ThemeToggle } from './ThemeToggle';
import { Button, Skeleton } from './ui';
import { Badge } from './ui/badge';
import { Avatar, AvatarFallback } from './ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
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
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [menuOpen, setMenuOpen] = useState(false);
  const mobileNavFirstRef = useRef<HTMLAnchorElement>(null);
  const label = userLabel(session.user);
  const [searchOpen, setSearchOpen] = useState(false);
  const navigation = useMemo(() => [
    { to: '/dashboard', label: t('Dashboard', 'Dashboard'), icon: LayoutDashboard, end: true },
    { to: '/projects', label: t('Projects', 'Projekte'), icon: FolderKanban, end: false },
    { to: '/services', label: t('Services', 'Dienste'), icon: Server, end: false },
    { to: '/server', label: t('Server', 'Server'), icon: Gauge, end: true },
    { to: '/setup', label: t('Setup guide', 'Einrichtung'), icon: ListChecks, end: false },
    { to: '/settings', label: t('Settings', 'Einstellungen'), icon: Settings2, end: false },
  ], [t]);
  const settings: Record<string, string> = {
    '/settings/branding': t('Branding', 'Branding'),
    '/settings/cloudflare': t('Cloudflare & routing', 'Cloudflare & Routing'),
    '/settings/github': 'GitHub',
    '/settings/smtp': t('Email & SMTP', 'E-Mail & SMTP'),
    '/settings/api': 'API & CLI',
    '/settings/security': t('Security', 'Sicherheit'),
    '/settings/builds': t('Builds', 'Builds'),
    '/settings/updates': t('Updates', 'Updates'),
  };
  const searchLabel = t('Quick search', 'Schnellsuche');
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : t('Ctrl K', 'Strg K');
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: api.overview,
    staleTime: 20_000,
    refetchInterval: 30_000,
  });
  const logout = useMutation({
    mutationFn: api.logout,
    onSuccess: () => {
      queryClient.setQueryData<Session>(['session'], { user: null, csrfToken: null });
      queryClient.clear();
      navigate('/login', { replace: true });
    },
    onError: (error) => toast.error(t('Sign out failed', 'Abmelden fehlgeschlagen'), {
      description: error instanceof Error ? error.message : t('Please try again.', 'Bitte versuche es erneut.'),
    }),
  });

  const path = location.pathname.replace(/\/+$/, '') || '/';
  const page = navigation.find(item => item.to === path);
  function routeTitle() {
    if (path === '/') return t('Dashboard', 'Dashboard');
    if (path === '/server') return t('Server metrics', 'Servermetriken');
    if (page) return page.label;
    if (settings[path]) return settings[path];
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
        document.getElementById('main-content')?.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [location.pathname]);

  const workerOnline = overview.data?.system?.workerOnline;
  const nodeStatus = overview.isLoading
    ? { label: t('Checking status', 'Status wird geprüft'), detail: t('Server metrics', 'Servermetriken'), dot: 'bg-warning' }
    : overview.isError || workerOnline == null
      ? { label: t('Status unknown', 'Status unbekannt'), detail: t('Check server', 'Server prüfen'), dot: 'bg-muted-foreground' }
      : workerOnline
        ? { label: t('Worker online', 'Worker online'), detail: t('Server metrics', 'Servermetriken'), dot: 'bg-success' }
        : { label: t('Worker offline', 'Worker offline'), detail: t('Action required', 'Eingriff erforderlich'), dot: 'bg-destructive' };

  const renderSidebarContent = (mobile = false) => (
    <div className="workspace-sidebar flex h-full min-h-full flex-col overflow-y-auto text-sidebar-foreground">
      <div className="flex h-[4.5rem] shrink-0 items-center pr-12 pl-5">
        <Brand inverse />
      </div>

      {!mobile && (
        <div className="shrink-0 px-4 pt-1 pb-4">
          <Button variant="outline" aria-haspopup="dialog" aria-keyshortcuts="Meta+k Control+k" title={searchLabel}
            className="w-full justify-start gap-2 px-2.5 text-[13px] font-normal text-muted-foreground"
            onClick={() => setSearchOpen(true)}>
            <Search data-icon="inline-start" aria-hidden="true" />
            {t('Search…', 'Suchen…')}
            <kbd aria-hidden="true" className="ml-auto rounded border bg-muted/50 px-1.5 font-mono text-[11px] leading-5">{shortcut}</kbd>
          </Button>
        </div>
      )}

      <nav className="grid shrink-0 grid-cols-1 gap-1 px-4 py-2" aria-label={t('Main navigation', 'Hauptnavigation')}>
        {navigation.map(({ to, label: itemLabel, icon: Icon, end }) => (
          <Fragment key={to}>
            {(to === '/dashboard' || to === '/setup') && (
              <span className={cn('workspace-section-label', to === '/setup' && 'mt-6')}>
                {to === '/dashboard' ? t('Workspace', 'Arbeitsbereich') : t('Administration', 'Verwaltung')}
              </span>
            )}
            <div className="relative min-w-0">
              <NavLink
                to={to}
                end={end}
                ref={mobile && to === '/dashboard' ? mobileNavFirstRef : undefined}
                onClick={() => mobile && setMenuOpen(false)}
                className={cn('workspace-nav-link', to === '/projects' && 'pr-10')}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{itemLabel}</span>
                {to === '/projects' && overview.data && (
                  <Badge variant="secondary" className="font-mono text-[11px] tabular-nums">{overview.data.stats?.projects ?? overview.data.projects?.length ?? 0}</Badge>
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
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="h-auto min-w-0 flex-1 justify-start gap-2 px-1.5 py-1 text-left hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                title={t('Open administrator menu', 'Administratormenü öffnen')}
              >
                <Avatar aria-hidden="true" className="size-8 border border-sidebar-border">
                  <AvatarFallback className="bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground">
                    {userInitials(label)}
                  </AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1">
                  <strong className="block truncate text-xs font-medium">{label}</strong>
                  <span className="block truncate text-xs font-normal text-muted-foreground">{t('Administrator', 'Administrator')}</span>
                </span>
                <ChevronUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-56">
              <DropdownMenuLabel className="grid gap-0.5">
                <span className="truncate text-foreground">{label}</span>
                <span className="font-normal">{t('Administrator', 'Administrator')}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <NavLink to="/settings/security" onClick={() => mobile && setMenuOpen(false)}>
                  <ShieldCheck aria-hidden="true" /> {t('Security', 'Sicherheit')}
                </NavLink>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                disabled={logout.isPending}
                onSelect={() => logout.mutate()}
              >
                <LogOut aria-hidden="true" /> {logout.isPending ? t('Signing out …', 'Wird abgemeldet …') : t('Sign out', 'Abmelden')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {!mobile && (
          <div className="mt-2 flex items-center justify-between px-1">
            <span className="text-xs text-muted-foreground">{t('Preferences', 'Darstellung')}</span>
            <div className="flex items-center gap-1">
              <LanguageToggle side="top" variant="ghost" className="size-8 text-muted-foreground" />
              <ThemeToggle side="top" variant="ghost" className="size-8 text-muted-foreground" />
            </div>
          </div>
        )}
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

      <header className="sticky top-0 z-40 flex h-14 items-center justify-between border-b bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 lg:hidden">
        <Brand />
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon" aria-label={searchLabel} aria-haspopup="dialog" onClick={() => setSearchOpen(true)}><Search aria-hidden="true" /></Button>
          <LanguageToggle variant="ghost" />
          <ThemeToggle variant="ghost" />
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="outline" size="icon" aria-label={t('Open navigation', 'Navigation öffnen')}>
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
        pages={[...navigation, { to: '/projects/new', label: t('New project', 'Neues Projekt'), icon: Plus }]} settings={settings} />
      <main
        id="main-content"
        tabIndex={-1}
        className="min-h-[calc(100svh-3.5rem)] px-4 py-6 outline-none sm:px-6 sm:py-8 lg:ml-60 lg:min-h-svh lg:px-10 lg:py-10"
      >
        <div className="workspace-panel mx-auto w-full max-w-[80rem]">
          <Suspense fallback={<RouteFallback />}>
            <Outlet />
          </Suspense>
          <BrandFooter />
        </div>
      </main>
    </div>
  );
}
